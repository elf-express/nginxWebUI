import { get } from '../../shared/http'
import type { DashboardSnapshot, Span } from './model'

export const fetchDashboard = (serverId: string, seconds: Span) =>
  get<DashboardSnapshot>('/adminPage/dashboard/snapshot', { serverId, seconds })

/** 與 CrowdSec 防護頁共用的站台清單（全部站台）；不可選的站台由 snapshot 回 invalid_server */
export const fetchServers = () => get<{ id: string; name: string }[]>('/adminPage/crowdsecGuard/servers')
