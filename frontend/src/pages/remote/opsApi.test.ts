import { expect, it, vi } from 'vitest'
import { post, postRaw } from '../../shared/http'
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
it('runCmd omits interval unless given', async () => {
  await runCmd(['A'], 'check')
  await runCmd(['B'], 'reload', '0')
  expect(vi.mocked(post).mock.calls).toStrictEqual([
    ['/adminPage/remote/cmdOver', { remoteId: ['A'], cmd: 'check' }],
    ['/adminPage/remote/cmdOver', { remoteId: ['B'], cmd: 'reload', interval: '0' }],
  ])
})
