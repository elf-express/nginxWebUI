import { download } from '../../shared/download'
import { fileForm, get, post, upload, type Params } from '../../shared/http'
import type {
  AsBlockIntentRow, AsMetaRow, AsnProfile, AsnProfileInfo, AsnRuleRow, AsnSyncStatus, CertRow, CertTxtRecord, Continent, DenyAllowDetail,
  DenyAllowForm, GeoipDbInfo, GeoRule, Page, PageData, SuggestResult,
} from './types'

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

const asnBase = '/adminPage/asn'

export function fetchAsnProfile(): Promise<AsnProfileInfo> {
  return get(`${asnBase}/profile`)
}

/** revokeMode 只在切回 light 時有意義，有值才送 */
export function setAsnProfile(profile: AsnProfile, revokeMode?: 'keep' | 'revoke'): Promise<void> {
  return post(`${asnBase}/setProfile`, revokeMode ? { profile, revokeMode } : { profile })
}

export function fetchAsnCatalog(q: { curr: number; q: string; category: string; countryCode: string }): Promise<Page<AsMetaRow>> {
  return get(`${asnBase}/catalog`, { curr: q.curr, limit: 10, q: q.q, category: q.category, countryCode: q.countryCode })
}

export function startAsnSync(): Promise<void> {
  return post(`${asnBase}/syncMeta`)
}

/** 後端只收 POST */
export function fetchAsnSyncStatus(): Promise<AsnSyncStatus> {
  return post(`${asnBase}/syncStatus`)
}

export function fetchAsnIntents(): Promise<AsBlockIntentRow[]> {
  return get(`${asnBase}/intents`)
}

export function addAsnIntent(asn: string, duration: string): Promise<void> {
  return post(`${asnBase}/addIntent`, { asn, duration, note: '' })
}

export function pushAsnIntent(id: string): Promise<void> {
  return post(`${asnBase}/pushIntent`, { id })
}

export function revokeAsnIntent(id: string): Promise<void> {
  return post(`${asnBase}/revokeIntent`, { id })
}

export function suggestAsnCandidates(): Promise<SuggestResult> {
  return post(`${asnBase}/suggestCandidates`, { category: 'hosting' })
}

export function fetchAsnRules(): Promise<AsnRuleRow[]> {
  return get(`${asnBase}/list`)
}

/** 同舊頁：存檔一律送 enable=true */
export function saveAsnRule(rule: { id: string; asn: string; orgName: string }): Promise<void> {
  return post(`${asnBase}/addOver`, { id: rule.id, asn: rule.asn, orgName: rule.orgName, enable: 'true' })
}

export function setAsnRuleEnable(id: string, enable: boolean): Promise<void> {
  return post(`${asnBase}/setEnable`, { id, enable: String(enable) })
}

export function deleteAsnRules(ids: string[]): Promise<void> {
  return post(`${asnBase}/del`, { id: ids.join(',') })
}

const certBase = '/adminPage/cert'

/** 找不到時後端回 success:true 而沒有 obj，這裡回 null */
export async function fetchCertDetail(id: string): Promise<CertRow | null> {
  return (await get<CertRow | null | undefined>(`${certBase}/detail`, { id })) ?? null
}

export function saveCert(params: Params): Promise<CertRow> {
  return post(`${certBase}/addOver`, params)
}

export function deleteCerts(ids: string[]): Promise<void> {
  return post(`${certBase}/del`, { id: ids.join(',') })
}

export function setCertAutoRenew(id: string, autoRenew: 0 | 1): Promise<void> {
  return post(`${certBase}/setAutoRenew`, { id, autoRenew })
}

/** 同步等 acme.sh 跑完，最長約 180 秒，前端不設逾時 */
export function applyCert(id: string, type: 'issue' | 'renew'): Promise<void> {
  return post(`${certBase}/apply`, { id, type })
}

export function fetchCertTxtValue(id: string): Promise<CertTxtRecord[]> {
  return post(`${certBase}/getTxtValue`, { id })
}

/** 回傳暫存票證路徑，存檔時當成 pem 或 key 送出 */
export function uploadCertFile(file: File): Promise<string> {
  return upload('/adminPage/main/upload', fileForm(file))
}

export function downloadCert(id: string): void {
  download(`${certBase}/download`, { id })
}
