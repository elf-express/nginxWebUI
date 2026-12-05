import { get } from '../../shared/http'
import type { DashboardSnapshot, Span } from './model'

let inFlight: AbortController | null = null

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

/** 儀表板可選的站台：與 snapshot 驗證 serverId 相同的本機啟用 HTTP 站台 */
export const fetchServers = () => get<{ id: string; name: string }[]>('/adminPage/dashboard/servers')
