import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { preloadImages, preloadImagesSettled } from '../src'
import type { PreloadImagesOptions } from '../src'

function scheduleIdleCallback(callback: IdleRequestCallback) {
  return Number(
    setTimeout(() => {
      callback({
        didTimeout: false,
        timeRemaining: () => 50,
      })
    }, 5),
  )
}

describe('preloadImages', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis)

    vi.stubGlobal(
      'Image',
      class MockImage extends EventTarget {
        public crossOrigin = ''
        public src = ''
        public constructor() {
          super()
          setTimeout(() => {
            if (this.src.includes('valid')) {
              this.dispatchEvent(new Event('load'))
            }

            if (this.src.includes('error')) {
              this.dispatchEvent(new Event('error'))
            }
          }, 10)
        }
      },
    )

    vi.stubGlobal(
      'requestIdleCallback',
      vi.fn<typeof window.requestIdleCallback>(scheduleIdleCallback),
    )

    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('single image', async () => {
    const loaded = await preloadImages('valid.jpg')

    expect(loaded).toHaveLength(1)
    expect(loaded[0].src).toContain('valid.jpg')
  })

  it('multiple images', async () => {
    const loaded = await preloadImages([
      'valid1.jpg',
      'valid2,jpg',
      'valid3.jpg',
    ])

    expect(loaded).toHaveLength(3)
  })

  it('options - onProgress', async () => {
    const onProgress = vi.fn<NonNullable<PreloadImagesOptions['onProgress']>>()

    await preloadImages(['valid1.jpg', 'valid2,jpg', 'valid3.jpg'], {
      onProgress,
    })

    expect(onProgress).toHaveBeenCalledTimes(3)
    expect(onProgress).toHaveBeenCalledWith(1, 3)
    expect(onProgress).toHaveBeenCalledWith(2, 3)
    expect(onProgress).toHaveBeenCalledWith(3, 3)
  })

  it.each(['sequential', 'parallel'] as const)(
    'keeps the original URLs and progress total when onProgress mutates the input during %s loading',
    async strategy => {
      const urls = ['validA.jpg', 'validB.jpg', 'validC.jpg']
      const onProgress = vi
        .fn<NonNullable<PreloadImagesOptions['onProgress']>>()
        .mockImplementationOnce(() => {
          urls.shift()
        })

      const loaded = await preloadImages(urls, {
        maxConcurrent: 1,
        onProgress,
        strategy,
      })

      expect(loaded.map(image => image.src)).toStrictEqual([
        'validA.jpg',
        'validB.jpg',
        'validC.jpg',
      ])
      expect(onProgress.mock.calls).toStrictEqual([
        [1, 3],
        [2, 3],
        [3, 3],
      ])
    },
  )

  it('options - onError', async () => {
    const onError = vi.fn<NonNullable<PreloadImagesOptions['onError']>>()
    const loaded = await preloadImages(['valid.jpg', 'error.jpg'], { onError })

    expect(loaded).toHaveLength(1)
    expect(loaded[0].src).toContain('valid.jpg')
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0]).toBeInstanceOf(Error)
    expect(onError.mock.calls[0][1]).toContain('error.jpg')
  })

  it('options - timeout', async () => {
    const onError = vi.fn<NonNullable<PreloadImagesOptions['onError']>>()
    const images = await preloadImages(['timeout.jpg'], {
      onError,
      timeout: 20,
    })

    expect(images).toHaveLength(0)
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0].message).toContain('Image load timeout')
  })

  it('ignores late load events after timeout', async () => {
    vi.stubGlobal(
      'Image',
      class LateImage extends EventTarget {
        public crossOrigin = ''
        public src = ''

        public constructor() {
          super()
          setTimeout(() => {
            this.dispatchEvent(new Event('load'))
          }, 20)
        }
      },
    )

    const onError = vi.fn<NonNullable<PreloadImagesOptions['onError']>>()
    const onProgress = vi.fn<NonNullable<PreloadImagesOptions['onProgress']>>()
    const images = await preloadImages(['late.jpg'], {
      onError,
      onProgress,
      timeout: 5,
    })

    await new Promise(resolve => {
      setTimeout(resolve, 30)
    })

    expect(images).toHaveLength(0)
    expect(onError).toHaveBeenCalledOnce()
    expect(onProgress).not.toHaveBeenCalled()
  })

  it('treats invalid maxConcurrent as one concurrent load', async () => {
    const images = await preloadImages(['valid1.jpg', 'valid2.jpg'], {
      maxConcurrent: Number.NaN,
    })

    expect(images).toHaveLength(2)
  })

  it('options - crossOrigin', async () => {
    const images = await preloadImages('valid.jpg', {
      crossOrigin: true,
      crossOriginAttribute: 'anonymous',
    })

    expect(images[0].crossOrigin).toBe('anonymous')
  })

  it('options - native image attributes', async () => {
    const images = await preloadImages('valid.jpg', {
      decoding: 'async',
      fetchPriority: 'high',
      referrerPolicy: 'no-referrer',
    })

    expect(images[0].decoding).toBe('async')
    expect(images[0].fetchPriority).toBe('high')
    expect(images[0].referrerPolicy).toBe('no-referrer')
  })

  it('options - maxConcurrent', async () => {
    vi.useFakeTimers()
    const imageConstructor = vi.spyOn(global, 'Image')
    const onProgress = vi.fn<NonNullable<PreloadImagesOptions['onProgress']>>()
    const urls = [
      'valid1.jpg',
      'valid2.jpg',
      'valid3.jpg',
      'valid4.jpg',
      'valid5.jpg',
      'valid6.jpg',
    ]
    const loading = preloadImages(urls, {
      maxConcurrent: 2,
      onProgress,
      strategy: 'parallel',
    })

    function getCounts() {
      return {
        started: imageConstructor.mock.calls.length,
        completed: onProgress.mock.calls.length,
      }
    }

    const counts = [getCounts()]

    for (const duration of [9, 1, 10, 10]) {
      await vi.advanceTimersByTimeAsync(duration)
      counts.push(getCounts())
    }

    const loaded = await loading

    expect(counts).toStrictEqual([
      { started: 2, completed: 0 },
      { started: 2, completed: 0 },
      { started: 4, completed: 2 },
      { started: 6, completed: 4 },
      { started: 6, completed: 6 },
    ])
    expect(onProgress.mock.calls).toStrictEqual(
      urls.map((_, index) => [index + 1, urls.length]),
    )
    expect(loaded.map(image => image.src)).toStrictEqual(urls)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('options - strategy(sequential)', async () => {
    const loaded = await preloadImages(
      ['valid1.jpg', 'valid2.jpg', 'valid3.jpg'],
      {
        strategy: 'sequential',
      },
    )

    expect(loaded.map(v => v.src)).toStrictEqual([
      'valid1.jpg',
      'valid2.jpg',
      'valid3.jpg',
    ])
  })

  it('partial success', async () => {
    const images = await preloadImages([
      'valid1.jpg',
      'error.jpg',
      'valid2.jpg',
    ])

    expect(images).toHaveLength(2)
    expect(images[0].src).toContain('valid1.jpg')
    expect(images[1].src).toContain('valid2.jpg')
  })

  it('options - onComplete', async () => {
    const onComplete = vi.fn<NonNullable<PreloadImagesOptions['onComplete']>>()

    await preloadImages(['valid1.jpg', 'valid2.jpg'], { onComplete })

    expect(onComplete).toHaveBeenCalledOnce()
    expect(onComplete.mock.calls[0][0]).toHaveLength(2)
  })

  it('options - loadOnIdle (with requestIdleCallback)', async () => {
    const loaded = await preloadImages(['valid1.jpg', 'valid2.jpg'], {
      idleTimeout: 1000,
      loadOnIdle: true,
    })

    expect(loaded).toHaveLength(2)
    expect(loaded[0].src).toContain('valid1.jpg')
    expect(loaded[1].src).toContain('valid2.jpg')
    expect(global.requestIdleCallback).toHaveBeenCalledTimes(2)
    expect(global.requestIdleCallback).toHaveBeenCalledWith(
      expect.any(Function),
      { timeout: 1000 },
    )
  })

  it('options - loadOnIdle (without requestIdleCallback)', async () => {
    vi.stubGlobal('requestIdleCallback', undefined)

    const loaded = await preloadImages(['valid1.jpg', 'valid2.jpg'], {
      loadOnIdle: true,
    })

    expect(loaded).toHaveLength(2)
  })

  it('options - loadOnIdle with sequential strategy', async () => {
    const loaded = await preloadImages(['valid1.jpg', 'valid2.jpg'], {
      loadOnIdle: true,
      strategy: 'sequential',
    })

    expect(loaded).toHaveLength(2)
    expect(loaded[0].src).toBe('valid1.jpg')
    expect(loaded[1].src).toBe('valid2.jpg')
    expect(global.requestIdleCallback).toHaveBeenCalledTimes(2)
  })

  it('options - loadOnIdle with parallel strategy', async () => {
    const loaded = await preloadImages(
      ['valid1.jpg', 'valid2.jpg', 'valid3.jpg', 'valid4.jpg'],
      {
        loadOnIdle: true,
        maxConcurrent: 2,
        strategy: 'parallel',
      },
    )

    expect(loaded).toHaveLength(4)
    expect(global.requestIdleCallback).toHaveBeenCalledTimes(4)
  })

  it('options - loadOnIdle with onProgress callback', async () => {
    const onProgress = vi.fn<NonNullable<PreloadImagesOptions['onProgress']>>()

    await preloadImages(['valid1.jpg', 'valid2.jpg', 'valid3.jpg'], {
      loadOnIdle: true,
      onProgress,
    })

    expect(onProgress).toHaveBeenCalledTimes(3)
    expect(onProgress).toHaveBeenCalledWith(1, 3)
    expect(onProgress).toHaveBeenCalledWith(2, 3)
    expect(onProgress).toHaveBeenCalledWith(3, 3)
  })

  it('does not start image loads when signal is already aborted', async () => {
    const controller = new AbortController()

    controller.abort()

    let imageCount = 0

    vi.stubGlobal(
      'Image',
      class CountingImage extends EventTarget {
        public crossOrigin = ''
        public src = ''

        public constructor() {
          super()
          imageCount++
          setTimeout(() => {
            this.dispatchEvent(new Event('load'))
          }, 10)
        }
      },
    )

    const onComplete = vi.fn<NonNullable<PreloadImagesOptions['onComplete']>>()
    const images = await preloadImages(['valid.jpg'], {
      onComplete,
      signal: controller.signal,
    })

    expect(images).toHaveLength(0)
    expect(imageCount).toBe(0)
    expect(onComplete).toHaveBeenCalledWith([])
  })

  it('removes abort listener after image load settles', async () => {
    const controller = new AbortController()
    const removeEventListener = vi.spyOn(
      controller.signal,
      'removeEventListener',
    )

    await preloadImages(['valid.jpg'], {
      signal: controller.signal,
    })

    expect(removeEventListener).toHaveBeenCalledWith(
      'abort',
      expect.any(Function),
    )
  })

  it('returns loaded images and reports pending images when aborted', async () => {
    const loadDelays = [5, 30]

    vi.stubGlobal(
      'Image',
      class SlowImage extends EventTarget {
        public crossOrigin = ''
        public src = ''

        public constructor() {
          super()
          const loadDelay = loadDelays.shift()

          setTimeout(() => {
            this.dispatchEvent(new Event('load'))
          }, loadDelay)
        }
      },
    )

    const controller = new AbortController()
    const onError = vi.fn<NonNullable<PreloadImagesOptions['onError']>>()
    const onProgress = vi.fn<NonNullable<PreloadImagesOptions['onProgress']>>()
    const loading = preloadImages(['valid-fast.jpg', 'valid-slow.jpg'], {
      onError,
      onProgress,
      signal: controller.signal,
    })

    setTimeout(() => {
      controller.abort()
    }, 10)

    const images = await loading

    await new Promise(resolve => {
      setTimeout(resolve, 40)
    })

    expect(images).toHaveLength(1)
    expect(images[0].src).toContain('valid-fast.jpg')
    expect(onProgress).toHaveBeenCalledOnce()
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'AbortError' }),
      expect.stringContaining('valid-slow.jpg'),
    )
  })
})

describe('preloadImagesSettled', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'Image',
      class MockImage extends EventTarget {
        public crossOrigin = ''
        public src = ''

        public constructor() {
          super()
          setTimeout(() => {
            if (this.src.includes('valid')) {
              this.dispatchEvent(new Event('load'))
            } else {
              this.dispatchEvent(new Event('error'))
            }
          }, 10)
        }
      },
    )

    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns loaded images and failed image details', async () => {
    const onError = vi.fn<NonNullable<PreloadImagesOptions['onError']>>()
    const result = await preloadImagesSettled(['valid.jpg', 'error.jpg'], {
      onError,
    })

    expect(result.loaded).toHaveLength(1)
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0].url).toBe('error.jpg')
    expect(result.failed[0].error).toBeInstanceOf(Error)
    expect(onError).toHaveBeenCalledOnce()
  })

  it('returns aborted failures when signal is already aborted', async () => {
    const controller = new AbortController()

    controller.abort()

    const onComplete = vi.fn<NonNullable<PreloadImagesOptions['onComplete']>>()
    const urls = ['a.jpg', 'b.jpg']
    const onError = vi
      .fn<NonNullable<PreloadImagesOptions['onError']>>()
      .mockImplementationOnce(() => {
        urls.shift()
      })
    const result = await preloadImagesSettled(urls, {
      onComplete,
      onError,
      signal: controller.signal,
    })

    expect(result).toMatchObject({
      failed: [
        {
          error: expect.objectContaining({ name: 'AbortError' }) as unknown,
          url: 'a.jpg',
        },
        {
          error: expect.objectContaining({ name: 'AbortError' }) as unknown,
          url: 'b.jpg',
        },
      ],
      loaded: [],
    })
    expect(onError).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'AbortError' }),
      'a.jpg',
    )
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'AbortError' }),
      'b.jpg',
    )
    expect(onComplete).toHaveBeenCalledWith([])
  })
})
