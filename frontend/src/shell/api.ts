import { get, post } from '../shared/http'
import type { GeoipBadge } from './types'

interface GeoipVersion {
  displayName?: string | null
  cloudflare?: boolean
  version?: string | null
  exists?: boolean
}

export function loadNginxInfo(): Promise<{ version: string; modules: string[] }> {
  return get('/adminPage/monitor/nginxInfo')
}

/** 目前節點的 GeoIP 資料庫；遠端模式由主控端轉發 */
export async function loadGeoipBadges(): Promise<GeoipBadge[]> {
  const rows = await get<GeoipVersion[] | null>('/adminPage/geoip/versions')
  if (!Array.isArray(rows)) return []
  return rows.map(row => {
    const badge: GeoipBadge = { name: row.cloudflare === true ? 'Cloudflare' : row.displayName ?? '', exists: row.exists === true }
    if (row.version) badge.version = row.version
    return badge
  })
}

/** 伺服器端登出；請求失敗也照樣離開到登入頁 */
export async function logout(navigate: (url: string) => void = url => window.location.assign(url)): Promise<void> {
  try {
    await post('/adminPage/login/loginOut')
  } catch { /* 回應是登入頁的 HTML，不是 JSON；連線失敗也不擋使用者離開 */ }
  navigate('/adminPage/login')
}
