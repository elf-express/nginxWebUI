import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadLocalType, loadNginxInfo } from './api'

describe('shell API', () => {
  afterEach(() => { vi.unstubAllGlobals(); document.cookie = 'NWUI_CSRF=; max-age=0; path=/' })
  it('calls same-origin existing endpoints and preserves CSRF', async () => {
    document.cookie = 'NWUI_CSRF=csrf-value; path=/'
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ success: true, obj: { version: '1.2', modules: ['http'] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, obj: 'remote' }), { status: 200 }))
    vi.stubGlobal('fetch', fetcher)
    expect(await loadNginxInfo()).toEqual({ version: '1.2', modules: ['http'] })
    expect(await loadLocalType()).toBe('remote')
    expect(fetcher.mock.calls[0]?.[0]).toBe('/adminPage/monitor/nginxInfo')
    expect(fetcher.mock.calls[0]?.[1].method).toBe('GET')
    expect(fetcher.mock.calls[1]?.[0]).toBe('/adminPage/login/getLocalType')
    expect(fetcher.mock.calls[1]?.[1].method).toBe('POST')
    expect(fetcher.mock.calls[1]?.[1].headers['X-CSRF-Token']).toBe('csrf-value')
  })
  it('propagates server errors for retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: false, msg: 'retry' }), { status: 200 })))
    await expect(loadLocalType()).rejects.toThrow('retry')
  })
})
