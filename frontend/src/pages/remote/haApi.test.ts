import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, post, postRaw } from '../../shared/http'
import * as api from './haApi'

vi.mock('../../shared/http', async original => (
  { ...await original<typeof import('../../shared/http')>(), post: vi.fn(), postRaw: vi.fn() }))

const signal = new AbortController().signal

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal)
})
afterEach(() => vi.restoreAllMocks())

it('fetchHaStatus posts to status and waits 20 seconds', async () => {
  const status = { enabled: false, role: null }
  vi.mocked(post).mockResolvedValue(status)

  expect(await api.fetchHaStatus()).toBe(status)

  // GET 不在 AdminCsrfGuard.SAFE_GET_PATHS，會回 405
  expect(vi.mocked(post).mock.calls).toEqual([['/adminPage/remote/ha/status', {}, { signal }]])
  expect(vi.mocked(AbortSignal.timeout).mock.calls).toEqual([[20_000]])
})
it('enableHa posts the node and VIP and waits 7 minutes', async () => {
  vi.mocked(post).mockResolvedValue({ mailMissing: true })

  expect(await api.enableHa('node-1', '192.168.1.100')).toEqual({ mailMissing: true })

  expect(vi.mocked(post).mock.calls).toEqual([
    ['/adminPage/remote/ha/enable', { remoteId: 'node-1', vip: '192.168.1.100' }, { signal }],
  ])
  expect(vi.mocked(AbortSignal.timeout).mock.calls).toEqual([[420_000]])
})
it('legacyDisableHa posts to disable and waits 60 seconds', async () => {
  vi.mocked(post).mockResolvedValue({ partial: true, reason: 'unconfirmed' })

  expect(await api.legacyDisableHa()).toEqual({ partial: true, reason: 'unconfirmed' })

  expect(vi.mocked(post).mock.calls).toEqual([['/adminPage/remote/ha/disable', {}, { signal }]])
  expect(vi.mocked(AbortSignal.timeout).mock.calls).toEqual([[60_000]])
})

const ips = { primaryIp: '192.0.2.10', standbyIp: '192.0.2.11', vip: '192.0.2.100' }

describe.each([
  ['sendRequest', () => api.sendRequest(ips), 'request', ips, 90_000],
  ['confirmRequest', () => api.confirmRequest(ips), 'confirm', ips, 60_000],
  ['cancelRequest', () => api.cancelRequest(), 'cancelRequest', {}, 30_000],
  ['disableHa', () => api.disableHa(), 'disable', {}, 60_000],
] as const)('%s', (_name, send, path, params, timeout) => {
  it('posts once and is ok when the backend accepts', async () => {
    vi.mocked(postRaw).mockResolvedValue({ success: true, status: '200', msg: null, obj: { partial: false } })

    expect(await send()).toEqual({ kind: 'ok' })

    expect(vi.mocked(postRaw).mock.calls).toEqual([[`/adminPage/remote/ha/${path}`, params, { signal }]])
    expect(vi.mocked(AbortSignal.timeout).mock.calls).toEqual([[timeout]])
  })
  it('is refused with the message and the field errors', async () => {
    vi.mocked(postRaw).mockResolvedValue({
      success: false, status: '500', msg: '位址與主節點不同', obj: { fields: { vip: '和主節點填的不同' }, phase: 'incoming' },
    })
    expect(await send()).toEqual({ kind: 'refused', msg: '位址與主節點不同', fields: { vip: '和主節點填的不同' } })
  })
  it.each([
    ['no obj', { success: false, status: '500', msg: '沒有權限' }, '沒有權限'],
    ['null obj', { success: false, status: '500', msg: '沒有權限', obj: null }, '沒有權限'],
    ['only a phase', { success: false, status: '500', msg: '要求已過期', obj: { phase: 'off' } }, '要求已過期'],
    ['no message', { success: false, status: '500', msg: null }, ''],
  ])('is refused without field errors: %s', async (_case, reply, msg) => {
    vi.mocked(postRaw).mockResolvedValue(reply)
    expect(await send()).toEqual({ kind: 'refused', msg, fields: {} })
  })
  it.each([
    ['timeout', () => vi.mocked(postRaw).mockRejectedValue(new DOMException('timed out', 'TimeoutError'))],
    ['lost connection', () => vi.mocked(postRaw).mockRejectedValue(new TypeError('Failed to fetch'))],
    ['not JSON', () => vi.mocked(postRaw).mockRejectedValue(new ApiError(''))],
    ['JSON without a verdict', () => vi.mocked(postRaw).mockResolvedValue({})],
    ['empty JSON', () => vi.mocked(postRaw).mockResolvedValue(null)],
  ])('is unknown: %s', async (_case, arrange) => {
    arrange()
    expect(await send()).toEqual({ kind: 'unknown' })
    expect(postRaw).toHaveBeenCalledTimes(1)
  })
})
