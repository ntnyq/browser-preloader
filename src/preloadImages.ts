import { toArray } from '@ntnyq/utils'
import type { Arrayable } from '@ntnyq/utils'
import type {
  PreloadImageFailure,
  PreloadImagesOptions,
  PreloadImagesSettledResult,
} from './types'

function createAbortError(url: string): Error {
  const error = new Error(`Image load aborted: ${url}`)

  error.name = 'AbortError'

  return error
}

function createImage(options: PreloadImagesOptions) {
  const {
    crossOrigin = false,
    crossOriginAttribute = 'anonymous',
    decoding,
    fetchPriority,
    referrerPolicy,
  } = options
  const image = new Image()

  if (crossOrigin) {
    image.crossOrigin = crossOriginAttribute
  }

  if (decoding !== undefined) {
    image.decoding = decoding
  }

  if (fetchPriority !== undefined) {
    image.fetchPriority = fetchPriority
  }

  if (referrerPolicy !== undefined) {
    image.referrerPolicy = referrerPolicy
  }

  return image
}

function loadImage(
  url: string,
  options: PreloadImagesOptions,
  updateProgress: () => void,
) {
  const { signal, onError, timeout = 0 } = options

  return new Promise<HTMLImageElement>((resolve, reject) => {
    if (signal?.aborted === true) {
      const error = createAbortError(url)

      reject(error)
      onError?.(error, url)

      return
    }

    const image = createImage(options)
    let timer: ReturnType<typeof setTimeout> | undefined
    let isSettled = false

    function cleanup() {
      isSettled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abortImage)
      image.removeEventListener('load', handleLoad)
      image.removeEventListener('error', handleError)
    }

    function rejectImage(error: Error) {
      if (isSettled) {
        return
      }

      cleanup()
      // Stop the request before freeing its slot.
      image.src = ''
      reject(error)
      onError?.(error, url)
    }

    function abortImage() {
      rejectImage(createAbortError(url))
    }

    function handleError() {
      rejectImage(new Error(`Failed to load image: ${url}`))
    }

    function handleLoad() {
      if (isSettled) {
        return
      }

      cleanup()
      // Settle before invoking callbacks that may throw.
      resolve(image)
      updateProgress()
    }

    signal?.addEventListener('abort', abortImage, { once: true })
    image.addEventListener('load', handleLoad)
    image.addEventListener('error', handleError)

    if (Number.isFinite(timeout) && timeout > 0) {
      timer = setTimeout(() => {
        rejectImage(new Error(`Image load timeout after ${timeout}ms: ${url}`))
      }, timeout)
    }

    image.src = url
  })
}

function loadWithIdle(
  task: () => Promise<void>,
  options: PreloadImagesOptions,
) {
  const { loadOnIdle = false, signal, idleTimeout = 2000 } = options
  const browser: Partial<Window> | undefined =
    typeof window === 'undefined' ? undefined : window

  if (
    !loadOnIdle ||
    signal?.aborted === true ||
    browser?.requestIdleCallback === undefined
  ) {
    return task()
  }

  const requestIdle = browser.requestIdleCallback.bind(browser)

  return new Promise<void>((resolve, reject) => {
    let isStarted = false

    function startTask() {
      if (isStarted) {
        return
      }

      isStarted = true

      signal?.removeEventListener('abort', abortIdle)

      task().then(resolve).catch(reject)
    }

    const abortIdle = () => {
      browser.cancelIdleCallback?.(idleHandle)
      // loadImage reports aborted URLs without starting their image requests.
      startTask()
    }

    const idleHandle = requestIdle(startTask, {
      timeout: idleTimeout,
    })

    signal?.addEventListener('abort', abortIdle, { once: true })
  })
}

function getConcurrency({
  strategy = 'parallel',
  maxConcurrent = 6,
}: PreloadImagesOptions) {
  if (
    strategy !== 'parallel' ||
    !Number.isFinite(maxConcurrent) ||
    maxConcurrent <= 0
  ) {
    return 1
  }

  return Math.max(1, Math.floor(maxConcurrent))
}

/**
 * Preloads browser images and returns only the successfully loaded elements
 *
 * Failed, timed out, and aborted images are omitted without rejecting the
 * returned promise. Successful images retain their input order, including
 * duplicate URLs. Use {@link preloadImagesSettled} to also collect failures.
 *
 * If the signal is already aborted, no requests are started and `onComplete`
 * receives an empty array; `onError` is not called. Aborting during loading
 * preserves completed images and reports unfinished URLs through `onError`.
 *
 * @param images - A single image URL or an array of URLs to load independently
 * @param options - Loading, scheduling, cancellation, and callback options;
 * defaults to an empty object, see {@link PreloadImagesOptions}
 * @returns A promise resolving to successful images in input order, or an empty
 * array when the input is empty or no images load successfully
 * @throws {unknown} Rejects with the original exception if `onComplete` throws
 * or idle callback scheduling throws. Exceptions from `onProgress` or `onError`
 * during image events, timeouts, or abort events propagate from those callbacks
 * after the image has settled; they do not reject the returned promise.
 */
export async function preloadImages(
  images: Arrayable<string>,
  options: PreloadImagesOptions = {},
): Promise<HTMLImageElement[]> {
  const urls = [...toArray(images)]
  const settings = { ...options }
  const { signal, onComplete, onProgress } = settings

  if (signal?.aborted === true) {
    onComplete?.([])

    return []
  }

  const results: (HTMLImageElement | undefined)[] = []
  let nextIndex = 0
  let loadedCount = 0

  function updateProgress() {
    loadedCount++
    onProgress?.(loadedCount, urls.length)
  }

  async function loadNext() {
    while (nextIndex < urls.length) {
      const index = nextIndex++

      // Each worker holds one slot until the idle wait and request finish.
      // oxlint-disable-next-line no-await-in-loop
      await loadWithIdle(async () => {
        try {
          results[index] = await loadImage(
            urls[index],
            settings,
            updateProgress,
          )
        } catch {
          // loadImage reports failures through onError.
        }
      }, settings)
    }
  }

  const workerCount = Math.min(getConcurrency(settings), urls.length)

  await Promise.all(Array.from({ length: workerCount }, loadNext))

  const resolvedImages = results.filter(image => image !== undefined)

  onComplete?.(resolvedImages)

  return resolvedImages
}

/**
 * Preloads browser images and collects successful elements and reported failures
 *
 * Uses the loading options and callbacks of {@link preloadImages}. Successful
 * images retain their input order; failures follow the order in which they are
 * reported. Load errors, timeouts, and cancellation are collected without
 * rejecting the returned promise.
 *
 * If the signal is already aborted, every URL is recorded as an `AbortError`
 * failure and passed to `onError`, then `onComplete` receives an empty array.
 *
 * @param images - A single image URL or an array of URLs to load independently
 * @param options - Loading, scheduling, cancellation, and callback options;
 * defaults to an empty object, see {@link PreloadImagesOptions}
 * @returns A promise resolving to successful images and reported failures;
 * both arrays are empty when the input is empty
 * @throws {unknown} Rejects with the original exception if `onComplete` throws,
 * idle callback scheduling throws, or `onError` throws while reporting an already
 * aborted signal. Callback exceptions during active image events, timeouts, or
 * abort events propagate as described in {@link preloadImages}.
 */
export async function preloadImagesSettled(
  images: Arrayable<string>,
  options: PreloadImagesOptions = {},
): Promise<PreloadImagesSettledResult> {
  const failed: PreloadImageFailure[] = []

  if (options.signal?.aborted === true) {
    const urls = [...toArray(images)]

    for (const url of urls) {
      const error = createAbortError(url)

      failed.push({ error, url })
      options.onError?.(error, url)
    }

    options.onComplete?.([])

    return {
      failed,
      loaded: [],
    }
  }

  const loaded = await preloadImages(images, {
    ...options,
    onError(error, url) {
      failed.push({ error, url })
      options.onError?.(error, url)
    },
  })

  return {
    failed,
    loaded,
  }
}
