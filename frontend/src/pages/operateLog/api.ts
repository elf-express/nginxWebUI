import { get, post } from '../../shared/http'
import type { PageResult } from '../../shared/list/pagination'

export interface OperateLogRow {
  id: string
  adminName: string
  createTime: string
}

const url = '/adminPage/operateLog'

export function fetchPage(q: { curr: number; limit?: number }): Promise<PageResult<OperateLogRow>> {
  return get(url + '/pageData', q)
}

export function fetchDetail(id: string): Promise<{ beforeConf: string; afterConf: string }> {
  return post(url + '/detail', { id })
}

export function clearAll(): Promise<void> {
  return post(url + '/delAll')
}
