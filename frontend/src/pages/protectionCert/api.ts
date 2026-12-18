import { get, post, type Params } from '../../shared/http'
import type { CertRow, Continent, DenyAllowDetail, DenyAllowForm, GeoipDbInfo, GeoRule, Page, PageData } from './types'

const base = '/adminPage/protectionCert'

export function fetchPageData(): Promise<PageData> {
  return get(`${base}/pageData`)
}

export function fetchRole(): Promise<{ superAdmin: boolean }> {
  return get(`${base}/role`)
}

/** 只送有值的鍵（undefined 與空字串都不送） */
export function fetchCertPage(p: { curr?: number; limit?: number; keywords?: string }): Promise<Page<CertRow>> {
  const params: Params = {}
  for (const [key, value] of Object.entries(p)) {
    if (value !== undefined && value !== '') params[key] = value
  }
  return get(`${base}/certPage`, params)
}

export function fetchGeoipVersions(): Promise<GeoipDbInfo[]> {
  return get('/adminPage/geoip/versions')
}

export function downloadGeoip(db: string): Promise<void> {
  return post('/adminPage/geoip/download', { db })
}

export function downloadCloudflare(): Promise<void> {
  return post('/adminPage/geoip/downloadCloudflare')
}

export function hasGeoIp2(): Promise<boolean> {
  return get('/adminPage/geo/hasGeoIp2')
}

export async function fetchCountries(): Promise<Continent[] | null> {
  return (await get<Continent[] | null | undefined>('/adminPage/geo/countries')) ?? null
}

/** 全域規則（不帶 serverId）；回應沒有 obj 時回 null */
export async function fetchGeoRule(): Promise<GeoRule | null> {
  return (await get<GeoRule | null | undefined>('/adminPage/geo/detail')) ?? null
}

export function saveGeoRule(p: { id: string; mode: '0' | '1'; countries: string }): Promise<void> {
  return post('/adminPage/geo/addOver', { id: p.id, mode: p.mode, countries: p.countries, enable: 'true' })
}

export function fetchDenyAllowDetail(id: string): Promise<DenyAllowDetail> {
  return get('/adminPage/denyAllow/detail', { id })
}

export function saveDenyAllow(form: DenyAllowForm): Promise<void> {
  return post('/adminPage/denyAllow/addOver', {
    id: form.id, type: form.type, ip: form.ip, name: form.name, sourceUrl: form.sourceUrl, fetchTime: form.fetchTime,
  })
}

export function deleteDenyAllow(ids: string[]): Promise<void> {
  return post('/adminPage/denyAllow/del', { id: ids.join(',') })
}
