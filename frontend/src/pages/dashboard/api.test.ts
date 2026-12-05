import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('../../shared/http', () => ({ get, post }))

import { abortDashboard, abortQps, disableQps, fetchDashboard, fetchQps, fetchServers, retryQps } from './api'
import { isAbortError } from './model'

type Options = { signal: AbortSignal }

beforeEach(() => {
  get.mockReset()
  post.mockReset()
})

describe('fetchDashboard', () => {
  it('requests the snapshot with the filters and an abort signal', async () => {
    get.mockResolvedValue({ generatedAt: 1 })

    await expect(fetchDashboard('s1', 3600)).resolves.toEqual({ generatedAt: 1 })

    const [url, params, options] = get.mock.calls[0] as [string, unknown, Options]
    expect(url).toBe('/adminPage/dashboard/snapshot')
    expect(params).toEqual({ serverId: 's1', seconds: 3600 })
    expect(options.signal.aborted).toBe(false)
  })

  it('aborts the previous request when a newer one starts', async () => {
    let resolveFirst!: (v: unknown) => void
    get.mockReturnValueOnce(new Promise((r) => (resolveFirst = r))).mockResolvedValueOnce({ generatedAt: 2 })

    const first = fetchDashboard('', 86400)
    await fetchDashboard('', 3600)

    const signals = get.mock.calls.map((c) => (c[2] as Options).signal)
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)
    resolveFirst({ generatedAt: 1 })
    await first
  })

  it('does not abort a request that already finished', async () => {
    get.mockResolvedValue({ generatedAt: 1 })

    await fetchDashboard('', 86400)
    await fetchDashboard('', 86400)

    expect((get.mock.calls[0][2] as Options).signal.aborted).toBe(false)
  })
})

describe('abortDashboard', () => {
  it('aborts the pending snapshot request and is a no-op afterwards', async () => {
    let resolvePending!: (v: unknown) => void
    get.mockReturnValueOnce(new Promise((r) => (resolvePending = r))).mockResolvedValueOnce({ generatedAt: 2 })

    const pending = fetchDashboard('', 86400)
    abortDashboard()
    abortDashboard()

    expect((get.mock.calls[0][2] as Options).signal.aborted).toBe(true)
    resolvePending({ generatedAt: 1 })
    await pending

    await fetchDashboard('', 86400)
    expect((get.mock.calls[1][2] as Options).signal.aborted).toBe(false)
  })

  it('does nothing when no request is in flight', async () => {
    get.mockResolvedValue({ generatedAt: 1 })
    await fetchDashboard('', 86400)

    expect(() => abortDashboard()).not.toThrow()
    expect((get.mock.calls[0][2] as Options).signal.aborted).toBe(false)
  })
})

describe('fetchServers', () => {
  it('reads the dashboard site list, not the CrowdSec one', async () => {
    get.mockResolvedValue([{ id: 's1', name: 'a.example' }])

    await expect(fetchServers()).resolves.toEqual([{ id: 's1', name: 'a.example' }])
    expect(get).toHaveBeenCalledWith('/adminPage/dashboard/servers')
  })
})

describe('isAbortError', () => {
  it('recognises fetch aborts only', () => {
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true)
    expect(isAbortError(new Error('boom'))).toBe(false)
    expect(isAbortError(null)).toBe(false)
    expect(isAbortError('AbortError')).toBe(false)
  })
})

describe('qps', () => {
  it('fetchQps reads the qps section without site filters and aborts the previous poll', async () => {
    let resolveFirst!: (v: unknown) => void
    get.mockReturnValueOnce(new Promise((r) => (resolveFirst = r))).mockResolvedValueOnce({ status: 'unavailable', reason: 'warmingUp' })

    const first = fetchQps()
    await expect(fetchQps()).resolves.toEqual({ status: 'unavailable', reason: 'warmingUp' })

    const [url, params, options] = get.mock.calls[0] as [string, unknown, Options]
    expect(url).toBe('/adminPage/dashboard/qps')
    expect(params).toBeUndefined()
    expect(options.signal.aborted).toBe(true)
    expect((get.mock.calls[1][2] as Options).signal.aborted).toBe(false)
    resolveFirst({})
    await first
  })

  it('fetchQps does not abort a request that already finished', async () => {
    get.mockResolvedValue({ status: 'unavailable', reason: 'warmingUp' })

    await fetchQps()
    await fetchQps()

    expect((get.mock.calls[0][2] as Options).signal.aborted).toBe(false)
  })

  it('abortQps cancels only the pending qps poll, not the snapshot request', async () => {
    let resolveSnapshot!: (v: unknown) => void
    let resolveQps!: (v: unknown) => void
    get.mockReturnValueOnce(new Promise((r) => (resolveSnapshot = r))).mockReturnValueOnce(new Promise((r) => (resolveQps = r)))

    const snapshot = fetchDashboard('', 86400)
    const qps = fetchQps()
    abortQps()
    abortQps()

    expect((get.mock.calls[0][2] as Options).signal.aborted).toBe(false)
    expect((get.mock.calls[1][2] as Options).signal.aborted).toBe(true)
    resolveSnapshot({ generatedAt: 1 })
    resolveQps({})
    await Promise.all([snapshot, qps])
  })

  it('retry and disable are POSTs (http.post adds the CSRF header)', async () => {
    post.mockResolvedValue({ status: 'unavailable', reason: 'disabled' })

    await expect(retryQps()).resolves.toEqual({ status: 'unavailable', reason: 'disabled' })
    await disableQps()

    expect(post.mock.calls).toEqual([['/adminPage/dashboard/qpsRetry'], ['/adminPage/dashboard/qpsDisable']])
    expect(get).not.toHaveBeenCalled()
  })
})
