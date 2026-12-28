import { get, post } from '../../shared/http'
import { download } from '../../shared/download'
import type { PageResult } from '../../shared/list/pagination'
import type { LogForm } from './form'

const url = '/adminPage/log'

export interface LogEntry {
  id: string
  path: string
  source: 'auto' | 'manual'
  role: 'access' | 'error'
}

export async function fetchLogList(): Promise<LogEntry[]> {
  return (await get<{ logs: LogEntry[] }>(url + '/list')).logs
}

export function fetchPage(q: { curr: number; limit?: number }): Promise<PageResult<LogForm>> {
  return get(url + '/pageData', q)
}

export function fetchDetail(id: string): Promise<LogForm> {
  return get(url + '/detail', { id })
}

export function saveLog({ id, path }: LogForm): Promise<void> {
  return post(url + '/addOver', { id, path })
}

export function removeLogs(ids: string[]): Promise<void> {
  return post(url + '/del', { id: ids.join(',') })
}

export function downloadLog(id: string): void {
  download(url + '/down', { id })
}

export function tailUrl(id: string): string {
  return url + '/tail?id=' + encodeURIComponent(id)
}
