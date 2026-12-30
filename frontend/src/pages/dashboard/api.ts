import { get, post } from '../../shared/http'
import type { DashboardSnapshot, QpsSection, Span, WafTrend } from './model'

let inFlight: AbortController | null = null
let qpsInFlight: AbortController | null = null
let wafTrendInFlight: AbortController | null = null

/** 一次只留一個 snapshot 請求：發新請求時中止尚未回來的上一個（輪詢、切換篩選、重新整理都適用） */
export function fetchDashboard(serverId: string, seconds: Span): Promise<DashboardSnapshot> {
  inFlight?.abort()
  const controller = new AbortController()
  inFlight = controller
  return get<DashboardSnapshot>('/adminPage/dashboard/snapshot', { serverId, seconds }, { signal: controller.signal }).finally(() => {
    if (inFlight === controller) inFlight = null
  })
}

/** 中止尚未回來的 snapshot 請求（頁面卸載時用）；沒有進行中的請求時不做事 */
export function abortDashboard(): void {
  inFlight?.abort()
  inFlight = null
}

/** 自訂區間的 WAF 趨勢（E-939）；一次只留一個請求，和 snapshot 互不中止 */
export function fetchWafTrend(serverId: string, seconds: number): Promise<WafTrend> {
  wafTrendInFlight?.abort()
  const controller = new AbortController()
  wafTrendInFlight = controller
  return get<WafTrend>('/adminPage/dashboard/wafTrend', { serverId, seconds }, { signal: controller.signal }).finally(() => {
    if (wafTrendInFlight === controller) wafTrendInFlight = null
  })
}

/** 中止尚未回來的自訂 WAF 趨勢請求；不影響 snapshot 請求 */
export function abortWafTrend(): void {
  wafTrendInFlight?.abort()
  wafTrendInFlight = null
}

/** 儀表板可選的站台：與 snapshot 驗證 serverId 相同的本機啟用 HTTP 站台 */
export const fetchServers = () => get<{ id: string; name: string }[]>('/adminPage/dashboard/servers')

/** 全站 QPS（E-485）：不帶站台參數；一次只留一個輪詢請求，發新請求時中止上一個 */
export function fetchQps(): Promise<QpsSection> {
  qpsInFlight?.abort()
  const controller = new AbortController()
  qpsInFlight = controller
  return get<QpsSection>('/adminPage/dashboard/qps', undefined, { signal: controller.signal }).finally(() => {
    if (qpsInFlight === controller) qpsInFlight = null
  })
}

/** 中止尚未回來的 QPS 輪詢（按重試／停用、頁面卸載時用）；不影響 snapshot 請求 */
export function abortQps(): void {
  qpsInFlight?.abort()
  qpsInFlight = null
}

/** 重新套用監控端點；回傳更新後的 qps 區段（post() 帶 CSRF header） */
export const retryQps = () => post<QpsSection>('/adminPage/dashboard/qpsRetry')

/** 停用監控端點；回傳更新後的 qps 區段（post() 帶 CSRF header） */
export const disableQps = () => post<QpsSection>('/adminPage/dashboard/qpsDisable')
