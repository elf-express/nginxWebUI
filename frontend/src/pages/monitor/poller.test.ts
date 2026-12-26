import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { LOAD_DELAY_MS, NETWORK_DELAY_MS, createPoller } from './poller'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** 讓已完成的 promise 往下走，不推進計時器 */
const settle = () => vi.advanceTimersByTimeAsync(0)

let hidden = false
const onData = vi.fn()
const onError = vi.fn()

function make(request: () => Promise<unknown>, delayMs = 1000) {
  return createPoller({ request, delayMs, onData, onError, isHidden: () => hidden })
}

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  onData.mockReset()
  onError.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('poller constants', () => {
  it('load waits one second and network two seconds after the previous response', () => {
    expect(LOAD_DELAY_MS).toBe(1000)
    expect(NETWORK_DELAY_MS).toBe(2000)
  })
})

describe('createPoller', () => {
  it('start requests immediately and hands the data over', async () => {
    const request = vi.fn().mockResolvedValue('a')
    make(request).start()

    expect(request).toHaveBeenCalledTimes(1)
    await settle()
    expect(onData).toHaveBeenCalledWith('a')
    expect(onError).not.toHaveBeenCalled()
  })

  it('schedules the next request delayMs after a successful response', async () => {
    const request = vi.fn().mockResolvedValueOnce('a').mockResolvedValueOnce('b')
    make(request, 2000).start()
    await settle()

    await vi.advanceTimersByTimeAsync(1999)
    expect(request).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(request).toHaveBeenCalledTimes(2)
    await settle()
    expect(onData.mock.calls).toEqual([['a'], ['b']])
  })

  it('never overlaps', async () => {
    let inFlight = 0
    let maxInFlight = 0
    // 每次請求 3 秒才回
    const request = vi.fn(() => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      return new Promise((resolve) => setTimeout(() => {
        inFlight--
        resolve('x')
      }, 3000))
    })
    make(request, 1000).start()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(maxInFlight).toBe(1)
    // 0 秒發、3 秒回；4 秒發、7 秒回；8 秒發
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('stop prevents further requests', async () => {
    const request = vi.fn().mockResolvedValue('a')
    const poller = make(request)
    poller.start()
    await settle()

    poller.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    hidden = true
    poller.onVisibilityChange()
    hidden = false
    poller.onVisibilityChange()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(request).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop ignores the response of a request in flight', async () => {
    const pending = deferred<string>()
    const request = vi.fn().mockReturnValueOnce(pending.promise)
    const poller = make(request)
    poller.start()

    poller.stop()
    pending.resolve('late')
    await vi.advanceTimersByTimeAsync(10_000)

    expect(onData).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('a failure stops polling and reports the error once', async () => {
    const error = new ApiError('', 500)
    const request = vi.fn().mockRejectedValue(error)
    const poller = make(request)
    poller.start()
    await settle()

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(error)
    await vi.advanceTimersByTimeAsync(10_000)
    hidden = true
    poller.onVisibilityChange()
    hidden = false
    poller.onVisibilityChange()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(request).toHaveBeenCalledTimes(1)
    expect(onData).not.toHaveBeenCalled()
  })

  it('restart after failure', async () => {
    const request = vi.fn().mockRejectedValueOnce(new ApiError('')).mockResolvedValue('ok')
    const poller = make(request)
    poller.start()
    await settle()
    expect(onError).toHaveBeenCalledTimes(1)

    poller.restart()
    expect(request).toHaveBeenCalledTimes(2)
    await settle()
    expect(onData).toHaveBeenCalledWith('ok')
    await vi.advanceTimersByTimeAsync(1000)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('restart while a request is in flight ignores the old response and keeps one request', async () => {
    const old = deferred<string>()
    const request = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue('new')
    const poller = make(request)
    poller.start()

    poller.restart()
    expect(request).toHaveBeenCalledTimes(2)
    await settle()
    old.resolve('old')
    await settle()

    expect(onData.mock.calls).toEqual([['new']])
    await vi.advanceTimersByTimeAsync(1000)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('session expiry stops quietly', async () => {
    const request = vi.fn().mockRejectedValue(new SessionExpiredError('x'))
    const poller = make(request)
    poller.start()
    await settle()
    await vi.advanceTimersByTimeAsync(10_000)
    hidden = true
    poller.onVisibilityChange()
    hidden = false
    poller.onVisibilityChange()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(onError).not.toHaveBeenCalled()
    expect(onData).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('hidden clears the pending timer and visible requests at once', async () => {
    const request = vi.fn().mockResolvedValue('a')
    const poller = make(request)
    poller.start()
    await settle()

    hidden = true
    poller.onVisibilityChange()
    await vi.advanceTimersByTimeAsync(5000)
    expect(request).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    hidden = false
    poller.onVisibilityChange()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('hidden during a request schedules nothing', async () => {
    const pending = deferred<string>()
    const request = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue('b')
    const poller = make(request)
    poller.start()

    hidden = true
    poller.onVisibilityChange()
    pending.resolve('a')
    await settle()
    expect(onData).toHaveBeenCalledWith('a')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5000)
    expect(request).toHaveBeenCalledTimes(1)

    hidden = false
    poller.onVisibilityChange()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('visible while a request is in flight sends nothing', async () => {
    const pending = deferred<string>()
    const request = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue('b')
    const poller = make(request)
    poller.start()

    hidden = true
    poller.onVisibilityChange()
    hidden = false
    poller.onVisibilityChange()
    expect(request).toHaveBeenCalledTimes(1)

    pending.resolve('a')
    await settle()
    expect(request).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('visible with a timer already waiting does not request early', async () => {
    const request = vi.fn().mockResolvedValue('a')
    const poller = make(request)
    poller.start()
    await settle()

    poller.onVisibilityChange()
    expect(request).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(request).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('reads document.hidden when isHidden is not given', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(document, 'hidden')
    let documentHidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => documentHidden })
    try {
      const request = vi.fn().mockResolvedValue('a')
      const poller = createPoller({ request, delayMs: 1000, onData, onError })
      poller.start()
      await settle()

      documentHidden = true
      poller.onVisibilityChange()
      await vi.advanceTimersByTimeAsync(5000)
      expect(request).toHaveBeenCalledTimes(1)

      documentHidden = false
      poller.onVisibilityChange()
      expect(request).toHaveBeenCalledTimes(2)
    } finally {
      if (descriptor) Object.defineProperty(document, 'hidden', descriptor)
      else delete (document as { hidden?: boolean }).hidden
    }
  })
})
