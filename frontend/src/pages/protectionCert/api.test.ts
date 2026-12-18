import { beforeEach, expect, it, vi } from 'vitest'
import { get, post } from '../../shared/http'
import {
  addAsnIntent, deleteAsnRules, deleteDenyAllow, downloadCloudflare, downloadGeoip, fetchAsnCatalog, fetchAsnIntents, fetchAsnProfile,
  fetchAsnRules, fetchAsnSyncStatus, fetchCertPage, fetchCountries, fetchDenyAllowDetail, fetchGeoipVersions, fetchGeoRule, fetchPageData,
  fetchRole, hasGeoIp2, pushAsnIntent, revokeAsnIntent, saveAsnRule, saveDenyAllow, saveGeoRule, setAsnProfile, setAsnRuleEnable,
  startAsnSync, suggestAsnCandidates,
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

it('setAsnProfile omits revokeMode unless given', async () => {
  await setAsnProfile('manual')
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/setProfile', { profile: 'manual' })
  expect(Object.keys(vi.mocked(post).mock.lastCall![1]!)).toEqual(['profile'])
  await setAsnProfile('light', 'revoke')
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/setProfile', { profile: 'light', revokeMode: 'revoke' })
})

it('fetchAsnCatalog sends limit 10', async () => {
  vi.mocked(get).mockResolvedValueOnce({ records: [], count: 0, curr: 2, limit: 10 })
  expect(await fetchAsnCatalog({ curr: 2, q: 'x', category: '', countryCode: 'TW' })).toEqual({ records: [], count: 0, curr: 2, limit: 10 })
  expect(get).toHaveBeenLastCalledWith('/adminPage/asn/catalog', { curr: 2, limit: 10, q: 'x', category: '', countryCode: 'TW' })
})

it('addAsnIntent sends empty note', async () => {
  await addAsnIntent('13335', '24h')
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/addIntent', { asn: '13335', duration: '24h', note: '' })
})

it('asn rule enable sent as string', async () => {
  await setAsnRuleEnable('r1', false)
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/setEnable', { id: 'r1', enable: 'false' })
  await setAsnRuleEnable('r1', true)
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/setEnable', { id: 'r1', enable: 'true' })
  await saveAsnRule({ id: '', asn: '1', orgName: 'o' })
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/addOver', { id: '', asn: '1', orgName: 'o', enable: 'true' })
})

it('asn reads use GET except syncStatus', async () => {
  await fetchAsnProfile()
  expect(get).toHaveBeenLastCalledWith('/adminPage/asn/profile')
  await fetchAsnIntents()
  expect(get).toHaveBeenLastCalledWith('/adminPage/asn/intents')
  await fetchAsnRules()
  expect(get).toHaveBeenLastCalledWith('/adminPage/asn/list')
  expect(post).not.toHaveBeenCalled()
  await fetchAsnSyncStatus()
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/syncStatus')
})

it('asn actions post ids and category', async () => {
  await startAsnSync()
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/syncMeta')
  await pushAsnIntent('i1')
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/pushIntent', { id: 'i1' })
  await revokeAsnIntent('i1')
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/revokeIntent', { id: 'i1' })
  await suggestAsnCandidates()
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/suggestCandidates', { category: 'hosting' })
  await deleteAsnRules(['1', '2'])
  expect(post).toHaveBeenLastCalledWith('/adminPage/asn/del', { id: '1,2' })
})
