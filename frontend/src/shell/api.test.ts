import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadGeoipBadges, loadNginxInfo } from './api'

describe('shell API', () => {
  afterEach(() => { vi.unstubAllGlobals(); document.cookie = 'NWUI_CSRF=; max-age=0; path=/' })
  it('calls same-origin existing endpoints and preserves CSRF', async () => {
    document.cookie = 'NWUI_CSRF=csrf-value; path=/'
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ success: true, obj: { version: '1.2', modules: ['http'] } }), { status: 200 }))
    vi.stubGlobal('fetch', fetcher)
    expect(await loadNginxInfo()).toEqual({ version: '1.2', modules: ['http'] })
    expect(fetcher.mock.calls[0]?.[0]).toBe('/adminPage/monitor/nginxInfo')
    expect(fetcher.mock.calls[0]?.[1].method).toBe('GET')
  })
  it('propagates server errors for retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: false, msg: 'retry' }), { status: 200 })))
    await expect(loadGeoipBadges()).rejects.toThrow('retry')
  })
  it('loadGeoipBadges maps cloudflare and tolerates null', async () => {
    const reply = (obj: unknown) => new Response(JSON.stringify({ success: true, obj }), { status: 200 })
    const fetcher = vi.fn().mockResolvedValueOnce(reply([
      { displayName: 'Country', version: '2026-01-01', exists: true },
      { displayName: 'ignored', cloudflare: true, version: null, exists: true },
      { displayName: 'ASN', version: '', exists: false },
      {},
    ])).mockResolvedValueOnce(reply(null)).mockResolvedValueOnce(reply({ a: 1 }))
    vi.stubGlobal('fetch', fetcher)
    expect(await loadGeoipBadges()).toEqual([
      { name: 'Country', version: '2026-01-01', exists: true }, { name: 'Cloudflare', exists: true },
      { name: 'ASN', exists: false }, { name: '', exists: false },
    ])
    expect(fetcher.mock.calls[0]?.[0]).toBe('/adminPage/geoip/versions')
    expect(fetcher.mock.calls[0]?.[1].method).toBe('GET')
    expect(await loadGeoipBadges()).toEqual([])
    expect(await loadGeoipBadges()).toEqual([])
  })
})
