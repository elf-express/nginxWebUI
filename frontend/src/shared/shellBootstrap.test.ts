import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './http'
import { fetchShellBootstrap } from './shellBootstrap'

const body = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const boot = { projectName: 'P', brand: { hasLogo: false, logoUrl: null }, update: { version: '2', url: 'u' } }

afterEach(() => vi.unstubAllGlobals())

describe('fetchShellBootstrap', () => {
  it('fetchShellBootstrap gets shell bootstrap', async () => {
    const fetcher = vi.fn().mockResolvedValue(body({ success: true, obj: boot }))
    vi.stubGlobal('fetch', fetcher)
    expect(await fetchShellBootstrap()).toEqual(boot)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]![0]).toBe('/adminPage/shell/bootstrap')
    expect(fetcher.mock.calls[0]![1].method).toBe('GET')
  })

  it('fills missing nullable keys', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(body({ success: true, obj: { projectName: 'P', brand: { hasLogo: false } } })))
    const data = await fetchShellBootstrap()
    expect(data.update).toBeNull()
    expect(data.brand).toEqual({ hasLogo: false, logoUrl: null })
  })

  it('rejects on failure', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(body({}, 500))
      .mockResolvedValueOnce(body({ success: false, msg: 'denied' })))
    const failed = await fetchShellBootstrap().catch((error: unknown) => error)
    expect(failed).toBeInstanceOf(ApiError)
    expect((failed as ApiError).status).toBe(500)
    const denied = await fetchShellBootstrap().catch((error: unknown) => error)
    expect(denied).toBeInstanceOf(ApiError)
    expect((denied as ApiError).message).toBe('denied')
  })

  it('concurrent calls share one request', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(body({ success: true, obj: boot })))
    vi.stubGlobal('fetch', fetcher)
    await Promise.all([fetchShellBootstrap(), fetchShellBootstrap()])
    expect(fetcher).toHaveBeenCalledTimes(1)
    await fetchShellBootstrap()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
