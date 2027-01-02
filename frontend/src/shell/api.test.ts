import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError, setRedirect } from '../shared/http'
import { loadGeoipBadges, loadNginxInfo, loadUpgradeStatus, logout, startUpgrade } from './api'
import type { UpgradeStatus } from './types'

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
  it.each([
    ['network error', () => Promise.reject(new TypeError('Failed to fetch')), TypeError, {}],
    ['HTTP 500', () => Promise.resolve(new Response('', { status: 500 })), ApiError, { status: 500 }],
    ['HTTP 403', () => Promise.resolve(new Response('', { status: 403 })), ApiError, { status: 403 }],
    ['HTTP 200 without redirect', () => Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 })), ApiError, { message: '' }],
  ] as const)('logout rejects without navigating: %s', async (_name, answer, type, fields) => {
    document.cookie = 'NWUI_CSRF=csrf-value; path=/'
    const fetcher = vi.fn(answer)
    vi.stubGlobal('fetch', fetcher)
    const navigate = vi.fn()
    const error = await logout(navigate).then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(type)
    expect(error).toMatchObject(fields)
    expect(navigate).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, { method: string; headers: Record<string, string> }]
    expect(url).toBe('/adminPage/login/loginOut')
    expect(init.method).toBe('POST')
    expect(init.headers['X-CSRF-Token']).toBe('csrf-value')
  })
  it('logout navigates after the login redirect', async () => {
    setRedirect(vi.fn())
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ redirected: true, url: 'http://localhost/adminPage/login' }))
    const navigate = vi.fn()
    await expect(logout(navigate)).resolves.toBeUndefined()
    expect(navigate.mock.calls).toEqual([['/adminPage/login']])
  })

  const status: UpgradeStatus = {
    jobId: 'job-1', state: 'running', from: '1.0', to: '2.0', steps: [{ key: 'backup', node: null, state: 'running', message: null }],
    reason: null, warnings: [], backupPath: null, nodes: null, syncPaused: false, installed: true, codeRequired: true,
  }
  const reply = (body: unknown, code = 200) => vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: code }))
  const caught = (promise: Promise<unknown>) => promise.then(() => undefined, (reason: unknown) => reason)

  it('reads the upgrade status with GET and passes the signal on', async () => {
    const fetcher = reply({ success: true, obj: status })
    vi.stubGlobal('fetch', fetcher)
    const { signal } = new AbortController()
    expect(await loadUpgradeStatus({ signal })).toEqual(status)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/adminPage/update/status')
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    expect(init.signal).toBe(signal)
  })
  it.each([405, 404])('a first status of %i means the upgrade service is not installed', async (code) => {
    vi.stubGlobal('fetch', reply({}, code))
    expect(await loadUpgradeStatus()).toMatchObject({ installed: false, state: 'idle', jobId: null, nodes: null })
  })
  it.each([405, 404])('a status of %i is an error while a job is followed', async (code) => {
    vi.stubGlobal('fetch', reply({}, code))
    const error = await caught(loadUpgradeStatus({ missingMeansNotInstalled: false }))
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: code })
  })
  it('a status of 500 is never read as not installed', async () => {
    vi.stubGlobal('fetch', reply({}, 500))
    const error = await caught(loadUpgradeStatus())
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 500 })
  })
  it('the upgrade status follows the login redirect', async () => {
    const redirect = vi.fn()
    setRedirect(redirect)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ redirected: true, url: 'http://localhost/adminPage/login' }))
    expect(await caught(loadUpgradeStatus())).toBeInstanceOf(SessionExpiredError)
    expect(redirect.mock.calls).toEqual([['/adminPage/login']])
  })
  it('starts an upgrade with POST and returns the job id', async () => {
    document.cookie = 'NWUI_CSRF=csrf-value; path=/'
    const fetcher = reply({ success: true, obj: { jobId: 'job-1' } })
    vi.stubGlobal('fetch', fetcher)
    expect(await startUpgrade('2.0', 'p&ss wörd', '123456')).toBe('job-1')
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0] as [string, { method: string; body: URLSearchParams; headers: Record<string, string> }]
    expect(url).toBe('/adminPage/update/start')
    expect(init.method).toBe('POST')
    expect(Object.fromEntries(init.body)).toEqual({ version: '2.0', password: 'p&ss wörd', code: '123456' })
    expect(init.headers['X-CSRF-Token']).toBe('csrf-value')
  })
  it('a refused upgrade keeps the translated message', async () => {
    vi.stubGlobal('fetch', reply({ success: false, msg: 'Wrong password' }))
    await expect(startUpgrade('2.0', 'x', '')).rejects.toThrow('Wrong password')
  })
})
