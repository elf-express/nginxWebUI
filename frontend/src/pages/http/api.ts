import { get, post, postRaw, type Params, type JsonResult } from '../../shared/http'
import type { HttpDetail, HttpPageData, HttpMapRow } from './types'

export const HTTP_BASE = '/adminPage/http'

export function fetchPageData(): Promise<HttpPageData> {
  return get(HTTP_BASE + '/pageData')
}
export function fetchDetail(id: string): Promise<HttpDetail | undefined> {
  return get(HTTP_BASE + '/detail', { id })
}
export function saveParam({ id, name, value }: { id: string; name: string; value: string }): Promise<void> {
  return post(HTTP_BASE + '/addOver', { id, name, value })
}
export function removeHttp(id: string): Promise<void> {
  return post(HTTP_BASE + '/del', { id })
}
export function setEnable(id: string, enable: boolean): Promise<void> {
  return post(HTTP_BASE + '/setEnable', { id, enable: enable ? 1 : 0 })
}
export function saveGuide(params: Params): Promise<void> {
  return post(HTTP_BASE + '/addGiudeOver', params)
}
export function saveEnable(checkedIds: string[]): Promise<JsonResult<string>> {
  return postRaw(HTTP_BASE + '/saveEnable', { checkedIds: checkedIds.join(',') })
}
export function fetchMapDetail(id: string): Promise<Omit<HttpMapRow, 'enable'>> {
  return post(HTTP_BASE + '/mapDetail', { id })
}
