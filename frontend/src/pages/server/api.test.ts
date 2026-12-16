import { expect, it, vi } from 'vitest'
import { ApiError, get, post, postRaw } from '../../shared/http'
import { fetchPage, removeServers, setEnable, importServer, testPorts, isMissingEndpoint } from './api'

vi.mock('../../shared/http', async original => ({
  ...await original<typeof import('../../shared/http')>(), get: vi.fn(), post: vi.fn(), postRaw: vi.fn(),
}))

it('fetchPage sends keywords untrimmed', async () => {
  await fetchPage({ curr: 2, limit: 20 }, ' 8080 ')
  expect(get).toHaveBeenCalledWith('/adminPage/server/pageData', { curr: 2, limit: 20, keywords: ' 8080 ' })
})

it('fetchPage omits limit when undefined', async () => {
  await fetchPage({ curr: 1 }, '')
  expect(vi.mocked(get).mock.calls.at(-1)?.[1]).toStrictEqual({ curr: 1, keywords: '' })
})

it('removeServers joins ids', async () => {
  await removeServers(['1', '2'])
  expect(post).toHaveBeenCalledWith('/adminPage/server/del', { id: '1,2' })
})

it('setEnable sends 1 or 0', async () => {
  for (const enable of [true, false]) {
    await setEnable('7', enable)
    expect(post).toHaveBeenLastCalledWith('/adminPage/server/setEnable', { id: '7', enable: Number(enable) })
  }
})

it('imports by path and keeps raw port conflicts', async () => {
  vi.mocked(post).mockResolvedValueOnce('done')
  expect(await importServer('/etc/nginx.conf')).toBe('done')
  expect(post).toHaveBeenCalledWith('/adminPage/server/importServer', { nginxPath: '/etc/nginx.conf' })
  const conflict = { success: false, msg: '8080' }
  vi.mocked(postRaw).mockResolvedValueOnce(conflict)
  expect(await testPorts()).toEqual(conflict)
  expect(postRaw).toHaveBeenCalledWith('/adminPage/server/testPort')
})

it('isMissingEndpoint only for 404', () => {
  expect(isMissingEndpoint(new ApiError('', 404))).toBe(true)
  expect(isMissingEndpoint(new ApiError(''))).toBe(false)
  expect(isMissingEndpoint(new ApiError('', 500))).toBe(false)
  expect(isMissingEndpoint({ status: 404 })).toBe(false)
})
