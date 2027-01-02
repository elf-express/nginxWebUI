import { ApiError, SessionExpiredError, get, post } from '../shared/http'
import type { GeoipBadge, UpgradeStatus } from './types'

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

const NOT_INSTALLED: UpgradeStatus = {
  jobId: null, state: 'idle', from: null, to: null, steps: [], reason: null, warnings: [], backupPath: null, nodes: null,
  syncPaused: false, installed: false, codeRequired: false,
}

export interface UpgradeStatusOptions {
  signal?: AbortSignal
  /** 追蹤作業時設 false：這時的 405、404 是暫時連不上，不是沒裝升版服務 */
  missingMeansNotInstalled?: boolean
}

/** 升版狀態；舊後端沒有這個端點，會在進路由前回 405（或 404），當成沒有裝升版服務 */
export async function loadUpgradeStatus({ signal, missingMeansNotInstalled = true }: UpgradeStatusOptions = {}): Promise<UpgradeStatus> {
  try {
    return await get<UpgradeStatus>('/adminPage/update/status', undefined, { signal })
  } catch (err) {
    if (missingMeansNotInstalled && err instanceof ApiError && (err.status === 405 || err.status === 404)) return { ...NOT_INSTALLED }
    throw err
  }
}

/** 送出升版，回作業編號；被拒絕時 ApiError 的 message 是後端已翻譯的原因 */
export async function startUpgrade(version: string, password: string, code: string): Promise<string> {
  return (await post<{ jobId: string }>('/adminPage/update/start', { version, password, code })).jobId
}

/** 伺服器端登出；只有被帶回登入頁才算成功並離開，其他情況 reject、留在原頁 */
export async function logout(navigate: (url: string) => void = url => window.location.assign(url)): Promise<void> {
  try {
    await post('/adminPage/login/loginOut')
  } catch (err) {
    // 成功時伺服器回 302 到登入頁，http 層丟 SessionExpiredError
    if (!(err instanceof SessionExpiredError)) throw err
    navigate('/adminPage/login')
    return
  }
  throw new ApiError('')
}
