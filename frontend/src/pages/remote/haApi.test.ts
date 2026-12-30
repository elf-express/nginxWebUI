import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { post } from '../../shared/http'
import * as api from './haApi'

vi.mock('../../shared/http', () => ({ post: vi.fn() }))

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
it('disableHa posts to disable and waits 60 seconds', async () => {
  vi.mocked(post).mockResolvedValue({ partial: true, reason: 'unconfirmed' })

  expect(await api.disableHa()).toEqual({ partial: true, reason: 'unconfirmed' })

  expect(vi.mocked(post).mock.calls).toEqual([['/adminPage/remote/ha/disable', {}, { signal }]])
  expect(vi.mocked(AbortSignal.timeout).mock.calls).toEqual([[60_000]])
})
