import { expect, it, vi } from 'vitest'
import { ApiError, get, post, postRaw, upload } from '../../shared/http'
import {
  fetchDetail, fetchCertPaths, uploadCertFile, saveServer,
  fetchPage, removeServers, setEnable, importServer, testPorts, isMissingEndpoint, fetchLocalSuperAdmin,
} from './api'

vi.mock('../../shared/http', async original => ({
  ...await original<typeof import('../../shared/http')>(), get: vi.fn(), post: vi.fn(), postRaw: vi.fn(), upload: vi.fn(),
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

it('fetchDetail', async () => {
  const detail = { server: { id: 'x' } }
  vi.mocked(get).mockResolvedValueOnce(detail)
  expect(await fetchDetail('x')).toEqual(detail)
  expect(get).toHaveBeenLastCalledWith('/adminPage/server/detail', { id: 'x' })
})

it('saveServer sends three json strings', async () => {
  await saveServer('{}', '[]', '[{"path":"/"}]')
  expect(post).toHaveBeenLastCalledWith('/adminPage/server/addOver', {
    serverJson: '{}', serverParamJson: '[]', locationJson: '[{"path":"/"}]',
  })
})

it('fetchCertPaths', async () => {
  vi.mocked(get).mockResolvedValueOnce({ pem: '/pem' }).mockResolvedValueOnce({ key: '/key' })
  expect(await fetchCertPaths('x')).toEqual({ pem: '/pem', key: '' })
  expect(get).toHaveBeenLastCalledWith('/adminPage/cert/detail', { id: 'x' })
  expect(await fetchCertPaths('y')).toEqual({ pem: '', key: '/key' })
})

it('uploadCertFile', async () => {
  const file = new File(['sample'], 'cert.pem')
  vi.mocked(upload).mockResolvedValueOnce('/pem')
  expect(await uploadCertFile(file)).toBe('/pem')
  expect(upload).toHaveBeenCalledWith('/adminPage/main/upload', expect.any(FormData))
  expect(vi.mocked(upload).mock.calls[0][1].get('file')).toBe(file)
})

it('fetchLocalSuperAdmin reads the local export pageData', async () => {
  vi.mocked(get).mockResolvedValueOnce({ superAdmin: true })
  expect(await fetchLocalSuperAdmin()).toBe(true)
  expect(vi.mocked(get).mock.calls.at(-1)?.[0]).toBe('/adminPage/export/pageData')
  for (const obj of [{ superAdmin: false }, {}, { superAdmin: 'true' }, { superAdmin: null }, null]) {
    vi.mocked(get).mockResolvedValueOnce(obj)
    expect(await fetchLocalSuperAdmin(), JSON.stringify(obj)).toBe(false)
  }
})
