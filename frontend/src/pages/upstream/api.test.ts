import { beforeEach, expect, it, vi } from 'vitest'
import { get, post } from '../../shared/http'
import {
  blockPreview, fetchDetail, fetchMonitorSetting, fetchPage, removeUpstreams, saveLegacy, saveMonitorSetting, setMonitor,
} from './api'

vi.mock('../../shared/http', () => ({ get: vi.fn(), post: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

it('calls the upstream endpoints', async () => {
  await fetchPage({ curr: 1 }, '')
  expect(get).toHaveBeenLastCalledWith('/adminPage/upstream/pageData', { curr: 1, keywords: '' })
  await fetchPage({ curr: 2, limit: 20 }, 'kw')
  expect(get).toHaveBeenLastCalledWith('/adminPage/upstream/pageData', { curr: 2, keywords: 'kw', limit: 20 })
  await fetchDetail('a&b')
  expect(get).toHaveBeenLastCalledWith('/adminPage/upstream/detail', { id: 'a&b' })
  await removeUpstreams(['a', 'b'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/upstream/del', { id: 'a,b' })
  await saveMonitorSetting('a@b.c', 'true')
  expect(post).toHaveBeenLastCalledWith('/adminPage/upstream/upstreamOver', { mail: 'a@b.c', upstreamMonitor: 'true' })
  await blockPreview('id-1')
  expect(post).toHaveBeenLastCalledWith('/adminPage/upstream/blockPreview', { id: 'id-1' })
})

it('setMonitor sends a numeric 0 or 1', async () => {
  await setMonitor('3', 1)
  expect(post).toHaveBeenLastCalledWith('/adminPage/upstream/setMonitor', { id: '3', monitor: 1 })
  await setMonitor('3', 0)
  expect(post).toHaveBeenLastCalledWith('/adminPage/upstream/setMonitor', { id: '3', monitor: 0 })
  for (const call of vi.mocked(post).mock.calls) {
    expect(typeof (call[1] as Record<string, unknown>).monitor).toBe('number')
  }
})

it('fetchMonitorSetting posts with no body', async () => {
  await fetchMonitorSetting()
  expect(post).toHaveBeenLastCalledWith('/adminPage/upstream/upstreamStatus')
  expect(vi.mocked(post).mock.calls.at(-1)).toHaveLength(1)
})

it('saveLegacy sends exactly the three JSON fields', async () => {
  const upstream = { id: '1', name: 'n', proxyType: 1 as const, tactics: 'tactics' }
  await saveLegacy(upstream, '[]', '[{"server":"s"}]')
  expect(post).toHaveBeenLastCalledWith('/adminPage/upstream/addOver', {
    upstreamJson: JSON.stringify(upstream),
    upstreamParamJson: '[]',
    upstreamServerJson: '[{"server":"s"}]',
  })
  const payload = vi.mocked(post).mock.calls.at(-1)?.[1] as Record<string, unknown>
  expect(Object.keys(payload)).toEqual(['upstreamJson', 'upstreamParamJson', 'upstreamServerJson'])
  expect(typeof payload.upstreamJson).toBe('string')
  expect(typeof payload.upstreamParamJson).toBe('string')
  expect(typeof payload.upstreamServerJson).toBe('string')
})
