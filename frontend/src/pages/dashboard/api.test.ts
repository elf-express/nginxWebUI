import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('../../shared/http', () => ({ get }))

import { abortDashboard, fetchDashboard, fetchServers } from './api'
import { isAbortError } from './model'

type Options = { signal: AbortSignal }

beforeEach(() => {
  get.mockReset()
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
