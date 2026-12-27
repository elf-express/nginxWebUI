import { get, post } from '../../shared/http'
import type { PageResult } from '../../shared/list/pagination'

// 後端 JSON 會省略值為 null 的鍵，所以可為 null 的欄位實際上也可能缺鍵（undefined），使用端一律用 == null 判斷
export interface UpstreamServerRow {
  server: string
  port: number | null
  weight: number | null
  failTimeout: number | null
  maxFails: number | null
  maxConns: number | null
  status: string
  param: string | null
  monitorStatus: number
}

export interface UpstreamBase {
  id: string
  name: string
  descr: string | null
  proxyType: 0 | 1
  tactics: string | null
  monitor: number | null
  configMode: string | null
}

/** 列表用（pageData 才有 servers） */
export interface UpstreamRow extends UpstreamBase {
  servers: UpstreamServerRow[]
}

/** detail 回的 Upstream 物件有 rawContent、沒有 servers；proxyType 是資料庫原值，可能缺鍵或不是 0、1 */
export interface UpstreamDetail extends Omit<UpstreamBase, 'proxyType'> {
  proxyType?: number | null
  rawContent: string | null
}

export interface UpstreamPageData extends PageResult<UpstreamRow> {
  superAdmin: boolean
  upstreamMonitor: boolean
}

const base = '/adminPage/upstream'

export function fetchPage(q: { curr: number; limit?: number }, keywords: string): Promise<UpstreamPageData> {
  const params: Record<string, string | number> = { curr: q.curr, keywords }
  if (q.limit !== undefined) params.limit = q.limit
  return get(`${base}/pageData`, params)
}

export function fetchDetail(id: string): Promise<{
  upstream: UpstreamDetail
  upstreamServerList: (UpstreamServerRow & { enable: number | null })[]
  paramJson: string | null
}> {
  return get(`${base}/detail`, { id })
}

export function removeUpstreams(ids: string[]): Promise<void> {
  return post(`${base}/del`, { id: ids.join(',') })
}

export function setMonitor(id: string, monitor: 0 | 1): Promise<void> {
  return post(`${base}/setMonitor`, { id, monitor })
}

export function fetchMonitorSetting(): Promise<{ mail: string | null; upstreamMonitor: string }> {
  return post(`${base}/upstreamStatus`)
}

export function saveMonitorSetting(mail: string, upstreamMonitor: 'true' | 'false'): Promise<void> {
  return post(`${base}/upstreamOver`, { mail, upstreamMonitor })
}

export function blockPreview(id: string): Promise<{ header: string; body: string }> {
  return post(`${base}/blockPreview`, { id })
}

export function saveLegacy(
  upstream: { id: string; name: string; proxyType: 0 | 1; tactics: string },
  paramJson: string,
  serverJson: string,
): Promise<void> {
  return post(`${base}/addOver`, {
    upstreamJson: JSON.stringify(upstream),
    upstreamParamJson: paramJson,
    upstreamServerJson: serverJson,
  })
}
