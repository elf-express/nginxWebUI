import { expect, it, vi } from 'vitest'
import { ApiError, postRaw, SessionExpiredError } from '../../shared/http'
import { runAsyc, runCmd } from './opsApi'

vi.mock('../../shared/http')
it('runAsyc sends repeated keys', async () => {
  vi.mocked(postRaw).mockResolvedValue({ success: true })
  expect(await runAsyc('local', ['A', 'B'], ['basic'])).toEqual({ ok: true })
  expect(postRaw).toHaveBeenCalledWith('/adminPage/remote/asyc', {
    fromId: 'local', remoteId: ['A', 'B'], asycData: ['basic'],
  })
})
it('runAsyc returns failed list', async () => {
  const failed = [{ id: 'B', ip: 'localhost', port: 80, descr: null }]
  vi.mocked(postRaw).mockResolvedValueOnce({ success: false, msg: 'err', obj: { failed } })
    .mockResolvedValueOnce({ success: false })
  expect(await runAsyc('local', ['B'], ['http'])).toEqual({ ok: false, msg: 'err', failed })
  expect(await runAsyc('local', ['B'], ['http'])).toEqual({ ok: false, msg: '', failed: [] })
})
it('runCmd posts cmdOver and omits interval unless given', async () => {
  vi.mocked(postRaw).mockReset().mockResolvedValue({ success: true, obj: 'out' })
  expect(await runCmd(['A'], 'check')).toEqual({ kind: 'received', text: 'out' })
  await runCmd(['B'], 'reload', '0')
  expect(vi.mocked(postRaw).mock.calls).toStrictEqual([
    ['/adminPage/remote/cmdOver', { remoteId: ['A'], cmd: 'check' }],
    ['/adminPage/remote/cmdOver', { remoteId: ['B'], cmd: 'reload', interval: '0' }],
  ])
})
it('runCmd reports a refused batch', async () => {
  vi.mocked(postRaw).mockReset().mockResolvedValue({ success: false, msg: 'no' })
  expect(await runCmd(['A'], 'check')).toEqual({ kind: 'rejected', msg: 'no' })
})
it.each([
  ['HTTP 500', new ApiError('', 500)],
  ['unreadable body', new ApiError('')],
  ['fetch failure', new TypeError('Failed to fetch')],
])('runCmd cannot confirm after %s and does not resend', async (_, error) => {
  vi.mocked(postRaw).mockReset().mockRejectedValue(error)
  expect(await runCmd(['A'], 'check')).toEqual({ kind: 'unknown', msg: '' })
  expect(postRaw).toHaveBeenCalledTimes(1)
})
it('runCmd passes an expired session through', async () => {
  const expired = new SessionExpiredError()
  vi.mocked(postRaw).mockReset().mockRejectedValue(expired)
  await expect(runCmd(['A'], 'check')).rejects.toBe(expired)
})
