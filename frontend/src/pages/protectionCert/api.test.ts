import { beforeEach, expect, it, vi } from 'vitest'
import { get, post } from '../../shared/http'
import {
  deleteDenyAllow, downloadCloudflare, downloadGeoip, fetchCertPage, fetchCountries, fetchDenyAllowDetail, fetchGeoipVersions,
  fetchGeoRule, fetchPageData, fetchRole, hasGeoIp2, saveDenyAllow, saveGeoRule,
} from './api'

vi.mock('../../shared/http', () => ({ get: vi.fn(), post: vi.fn() }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(get).mockResolvedValue(undefined)
  vi.mocked(post).mockResolvedValue(undefined)
})

it('fetchPageData and fetchRole use GET', async () => {
  vi.mocked(get).mockResolvedValueOnce({ geoipDbInfos: [] })
  expect(await fetchPageData()).toEqual({ geoipDbInfos: [] })
  expect(get).toHaveBeenLastCalledWith('/adminPage/protectionCert/pageData')
  vi.mocked(get).mockResolvedValueOnce({ superAdmin: true })
  expect(await fetchRole()).toEqual({ superAdmin: true })
  expect(get).toHaveBeenLastCalledWith('/adminPage/protectionCert/role')
  expect(post).not.toHaveBeenCalled()
})

it('fetchCertPage sends only defined params', async () => {
  await fetchCertPage({})
  expect(get).toHaveBeenLastCalledWith('/adminPage/protectionCert/certPage', {})
  await fetchCertPage({ curr: 2 })
  expect(get).toHaveBeenLastCalledWith('/adminPage/protectionCert/certPage', { curr: 2 })
  await fetchCertPage({ curr: 1, limit: 20, keywords: 'a.com' })
  expect(get).toHaveBeenLastCalledWith('/adminPage/protectionCert/certPage', { curr: 1, limit: 20, keywords: 'a.com' })
  await fetchCertPage({ limit: 10, keywords: '' })
  expect(get).toHaveBeenLastCalledWith('/adminPage/protectionCert/certPage', { limit: 10 })
})

it('fetchGeoipVersions', async () => {
  vi.mocked(get).mockResolvedValueOnce([{ key: 'country' }])
  expect(await fetchGeoipVersions()).toEqual([{ key: 'country' }])
  expect(get).toHaveBeenLastCalledWith('/adminPage/geoip/versions')
})

it('hasGeoIp2', async () => {
  vi.mocked(get).mockResolvedValueOnce(false)
  expect(await hasGeoIp2()).toBe(false)
  expect(get).toHaveBeenLastCalledWith('/adminPage/geo/hasGeoIp2')
})

it('fetchCountries', async () => {
  vi.mocked(get).mockResolvedValueOnce([{ key: 'asia', countries: [] }])
  expect(await fetchCountries()).toEqual([{ key: 'asia', countries: [] }])
  expect(get).toHaveBeenLastCalledWith('/adminPage/geo/countries')
  expect(await fetchCountries()).toBeNull()
})

it('fetchGeoRule returns null without obj', async () => {
  expect(await fetchGeoRule()).toBeNull()
  expect(get).toHaveBeenLastCalledWith('/adminPage/geo/detail')
  vi.mocked(get).mockResolvedValueOnce({ id: 'r1', mode: 1, countries: 'TW' })
  expect(await fetchGeoRule()).toEqual({ id: 'r1', mode: 1, countries: 'TW' })
})

it('downloadGeoip posts db', async () => {
  await downloadGeoip('city')
  expect(post).toHaveBeenLastCalledWith('/adminPage/geoip/download', { db: 'city' })
})

it('downloadCloudflare posts nothing', async () => {
  await downloadCloudflare()
  expect(post).toHaveBeenLastCalledWith('/adminPage/geoip/downloadCloudflare')
  expect(vi.mocked(post).mock.calls.at(-1)).toHaveLength(1)
})

it('saveGeoRule sends exactly four params', async () => {
  await saveGeoRule({ id: '', mode: '1', countries: 'TW,JP', extra: 'x' } as never)
  expect(post).toHaveBeenLastCalledWith('/adminPage/geo/addOver', { id: '', mode: '1', countries: 'TW,JP', enable: 'true' })
})

it('fetchDenyAllowDetail by id', async () => {
  vi.mocked(get).mockResolvedValueOnce({ id: 'd1', name: 'bl-a' })
  expect(await fetchDenyAllowDetail('d1')).toEqual({ id: 'd1', name: 'bl-a' })
  expect(get).toHaveBeenLastCalledWith('/adminPage/denyAllow/detail', { id: 'd1' })
  expect(post).not.toHaveBeenCalled()
})

it('saveDenyAllow sends six params', async () => {
  const form = { id: '', type: 'allow' as const, ip: '1.1.1.1\n2.2.2.2', name: 'wl-a', sourceUrl: '', fetchTime: '03:00' }
  await saveDenyAllow({ ...form, extra: 'x' } as never)
  expect(post).toHaveBeenLastCalledWith('/adminPage/denyAllow/addOver', form)
})

it('deleteDenyAllow joins ids', async () => {
  await deleteDenyAllow(['1', '2'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/denyAllow/del', { id: '1,2' })
  await deleteDenyAllow(['3'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/denyAllow/del', { id: '3' })
})
