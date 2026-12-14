import { beforeEach, expect, it, vi } from 'vitest'
import { get, post } from '../../shared/http'
import { addFromTemplate, fetchDetail, fetchStreams, removeStreams, saveDirective, saveGuide } from './api'

vi.mock('../../shared/http', () => ({ get: vi.fn(), post: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

it('calls the stream endpoints', async () => {
  await fetchStreams()
  expect(get).toHaveBeenLastCalledWith('/adminPage/stream/pageData')
  await fetchDetail('a&b')
  expect(get).toHaveBeenLastCalledWith('/adminPage/stream/detail', { id: 'a&b' })
  await saveDirective({ id: '', name: 'proxy_timeout', value: '10s', extra: 'x' } as never)
  expect(post).toHaveBeenLastCalledWith('/adminPage/stream/addOver', { id: '', name: 'proxy_timeout', value: '10s' })
  await removeStreams(['a', 'b'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/stream/del', { id: 'a,b' })
})

it('saveGuide sends string logStatus', async () => {
  await saveGuide(true)
  expect(post).toHaveBeenLastCalledWith('/adminPage/stream/addGiudeOver', { logStatus: 'true' })
  await saveGuide(false)
  expect(post).toHaveBeenLastCalledWith('/adminPage/stream/addGiudeOver', { logStatus: 'false' })
  for (const call of vi.mocked(post).mock.calls) {
    expect(typeof (call[1] as Record<string, unknown>).logStatus).toBe('string')
  }
})

it('addFromTemplate sends templateId', async () => {
  await addFromTemplate('T1')
  expect(post).toHaveBeenLastCalledWith('/adminPage/stream/addTemplate', { templateId: 'T1' })
})
