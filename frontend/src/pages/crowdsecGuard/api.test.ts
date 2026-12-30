import { afterEach, expect, it, vi } from 'vitest'
import {
  applyTargets,
  fetchActiveHttpServers,
  fetchAutoBan,
  fetchBans,
  fetchWafEvents,
  fetchWafWebhook,
  lookupIp,
  previewTargets,
  saveAutoBan,
  saveWafRetention,
  saveWafWebhook,
  syncWaf,
  testWafWebhook,
  unban,
  whitelistIp,
} from './api'
import { ApiError } from '../../shared/http'

function ok(obj: unknown): Response {
  return { ok: true, status: 200, redirected: false, url: 'http://localhost/x', json: async () => ({ success: true, status: '200', obj }) } as Response
}

afterEach(() => vi.unstubAllGlobals())

it('IP 查詢帶 ip 參數', async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ result: { ip: '203.0.113.5', layers: [] }, serverNames: {} }))
  vi.stubGlobal('fetch', fetchMock)
  const r = await lookupIp('203.0.113.5')
  expect(r.result.ip).toBe('203.0.113.5')
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/ipLookup?ip=203.0.113.5')
})

it('封鎖名單帶 scope 與分頁', async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ records: [], count: 0, createdAvailable: false }))
  vi.stubGlobal('fetch', fetchMock)
  await fetchBans('community', '1.2', 2, 20)
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/bans?scope=community&q=1.2&page=2&limit=20')
})

it('加入白名單用 POST', async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ denyAllow: 'added', crowdsec: 'ok', deleted: 1, rangesKept: 0 }))
  vi.stubGlobal('fetch', fetchMock)
  await whitelistIp('2001:db8::1')
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/whitelist')
  expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  expect(String(fetchMock.mock.calls[0][1].body)).toBe('ip=2001%3Adb8%3A%3A1')
})

it('解除封鎖只送 decision id', async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok(null))
  vi.stubGlobal('fetch', fetchMock)
  await unban(42)
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/unban')
  expect(String(fetchMock.mock.calls[0][1].body)).toBe('decisionId=42')
})

it('最近被擋下的 IP 的站台清單只要啟用的 HTTP 站台', async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok([]))
  vi.stubGlobal('fetch', fetchMock)
  await fetchActiveHttpServers()
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/servers?activeHttp=true')
})

it('WAF 事件帶篩選與分頁', async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ records: [], count: 0 }))
  vi.stubGlobal('fetch', fetchMock)
  await fetchWafEvents({ serverId: '', category: 'crs-sqli', action: 'log', ip: '198.51.100.9', days: 7, page: 2, limit: 20 })
  expect(fetchMock.mock.calls[0][0]).toBe(
    '/adminPage/crowdsecGuard/waf/events?serverId=&category=crs-sqli&action=log&ip=198.51.100.9&days=7&page=2&limit=20',
  )
})

it('立即同步與保留天數用 POST', async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok({ outcome: 'ok', added: 0 }))
  vi.stubGlobal('fetch', fetchMock)
  await syncWaf()
  await saveWafRetention(14)
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/waf/sync')
  expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  expect(fetchMock.mock.calls[1][0]).toBe('/adminPage/crowdsecGuard/waf/retention')
  expect(String(fetchMock.mock.calls[1][1].body)).toBe('days=14')
})

it('fetchAutoBan gets settings', async () => {
  const settings = { enabled: false, windowMinutes: 10, threshold: 20, hours: 4, saved: false, available: true }
  const fetchMock = vi.fn().mockResolvedValue(ok(settings))
  vi.stubGlobal('fetch', fetchMock)
  expect(await fetchAutoBan()).toEqual(settings)
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/waf/autoBan')
})

it('saveAutoBan posts four fields', async () => {
  const fetchMock = vi.fn().mockResolvedValue(ok(null))
  vi.stubGlobal('fetch', fetchMock)
  await saveAutoBan({ enabled: true, windowMinutes: 10, threshold: 30, hours: 4 })
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/waf/autoBanSave')
  expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  expect(String(fetchMock.mock.calls[0][1].body)).toBe('enabled=true&windowMinutes=10&threshold=30&hours=4')
})

it('previewTargets posts action and lines', async () => {
  // 沒有無效行時後端省略 invalidLine（值為 null 的欄位不輸出）
  const preview = {
    items: [
      { value: '198.51.100.24', kind: 'ip' },
      { value: '203.0.113.0/28', kind: 'range' },
    ],
    ips: 1,
    ranges: 1,
  }
  const fetchMock = vi.fn().mockResolvedValue(ok(preview))
  vi.stubGlobal('fetch', fetchMock)
  const r = await previewTargets('ban', '198.51.100.24\n203.0.113.0/28')
  expect(r).toEqual(preview)
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/targets/preview')
  expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  expect(String(fetchMock.mock.calls[0][1].body)).toBe('action=ban&targets=198.51.100.24%0A203.0.113.0%2F28')
})

it('applyTargets posts action, lines, duration and reason', async () => {
  const applied = {
    done: [{ value: '198.51.100.24', skipped: false, denyConflicts: [], allowExact: true }],
    failed: [{ value: '203.0.113.0/28', msg: 'CrowdSec' }],
  }
  const fetchMock = vi.fn().mockResolvedValue(ok(applied))
  vi.stubGlobal('fetch', fetchMock)
  const r = await applyTargets('allow', '198.51.100.24\n203.0.113.0/28', '4h', 'false positive')
  expect(r).toEqual(applied)
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/targets/apply')
  expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  expect(String(fetchMock.mock.calls[0][1].body)).toBe(
    'action=allow&targets=198.51.100.24%0A203.0.113.0%2F28&duration=4h&reason=false+positive',
  )
})

function reply(body: unknown): Response {
  return { ok: true, status: 200, redirected: false, url: 'http://localhost/x', json: async () => body } as Response
}

it('讀 Webhook 設定：401 回 null、其他失敗丟錯', async () => {
  const settings = { enabled: true, url: 'https://hooks.example.test/waf', windowMinutes: 10, threshold: 25 }
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok(settings))
    .mockResolvedValueOnce(reply({ success: false, status: '401', msg: 'no permission' }))
    .mockResolvedValueOnce(reply({ success: false, status: '500', msg: 'boom' }))
  vi.stubGlobal('fetch', fetchMock)

  expect(await fetchWafWebhook()).toEqual(settings)
  expect(await fetchWafWebhook()).toBeNull()
  const err = await fetchWafWebhook().catch((e: unknown) => e)

  expect(err).toBeInstanceOf(ApiError)
  expect((err as ApiError).message).toBe('boom')
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/wafWebhook/settings')
  expect(fetchMock.mock.calls[0][1].method).toBe('GET')
})

it('儲存 Webhook 設定帶四個參數', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok(null))
    .mockResolvedValueOnce(ok(null))
    .mockResolvedValueOnce(reply({ success: false, status: 'WAF_WEBHOOK_INVALID', msg: 'invalid' }))
  vi.stubGlobal('fetch', fetchMock)
  const form = { enabled: true, url: 'https://hooks.example.test/waf', windowMinutes: '10', threshold: '25' }

  await saveWafWebhook(form)
  await saveWafWebhook({ enabled: false, url: '', windowMinutes: '', threshold: '' })
  const err = await saveWafWebhook(form).catch((e: unknown) => e)

  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/wafWebhook/save')
  expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  expect(String(fetchMock.mock.calls[0][1].body)).toBe(
    'enabled=true&url=https%3A%2F%2Fhooks.example.test%2Fwaf&windowMinutes=10&threshold=25',
  )
  expect(String(fetchMock.mock.calls[1][1].body)).toBe('enabled=false&url=&windowMinutes=&threshold=')
  expect(err).toBeInstanceOf(ApiError)
  expect((err as ApiError).message).toBe('invalid')
})

it('測試傳送：WAF_WEBHOOK_INVALID 當 invalid', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(ok({ ok: true }))
    .mockResolvedValueOnce(ok({ ok: false, reason: 'http', httpStatus: 503 }))
    .mockResolvedValueOnce(reply({ success: false, status: 'WAF_WEBHOOK_INVALID' }))
    .mockResolvedValueOnce(reply({ success: false, status: '401', msg: 'no permission' }))
  vi.stubGlobal('fetch', fetchMock)
  const url = 'https://hooks.example.test/waf'

  expect(await testWafWebhook({ url, windowMinutes: 10 })).toEqual({ ok: true })
  expect(await testWafWebhook({ url })).toEqual({ ok: false, reason: 'http', httpStatus: 503 })
  expect(await testWafWebhook({ url })).toEqual({ ok: false, reason: 'invalid' })
  const err = await testWafWebhook({ url }).catch((e: unknown) => e)

  expect(err).toBeInstanceOf(ApiError)
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/crowdsecGuard/wafWebhook/test')
  expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  expect(String(fetchMock.mock.calls[0][1].body)).toBe('url=https%3A%2F%2Fhooks.example.test%2Fwaf&windowMinutes=10')
  expect(String(fetchMock.mock.calls[1][1].body)).toBe('url=https%3A%2F%2Fhooks.example.test%2Fwaf')
})
