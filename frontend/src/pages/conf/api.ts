import { get, post, postRaw, type JsonResult } from '../../shared/http'
import type { PageResult } from '../../shared/list/pagination'
import type { BakDetail, BakRow, ConfExt, ConfPageData, ConfPaths, SaveCmdResult } from './types'

export const CONF_BASE = '/adminPage/conf'
export const BAK_BASE = '/adminPage/bak'

export function fetchPageData() {
  return get<ConfPageData>(CONF_BASE + '/pageData')
}

export function saveCmd({ nginxPath, nginxExe, nginxDir }: ConfPaths) {
  return post<SaveCmdResult>(CONF_BASE + '/saveCmd', { nginxPath, nginxExe, nginxDir })
}

export function loadOrg(nginxPath: string) {
  return postRaw<JsonResult<ConfExt>>(CONF_BASE + '/loadOrg', { nginxPath })
}

export function fetchBakPage(query: { curr: number; limit?: number }) {
  return get<PageResult<BakRow>>(BAK_BASE + '/pageData', query)
}

export function fetchBakContent(id: string) {
  return get<BakDetail | undefined>(BAK_BASE + '/content', { id })
}

export function fetchBakCompare(id: string) {
  return get<{ bak: BakDetail; pre: BakDetail }>(BAK_BASE + '/getCompare', { id })
}

export function restoreBak(id: string) {
  return post(BAK_BASE + '/replace', { id })
}

export function removeBak(id: string) {
  return post(BAK_BASE + '/del', { id })
}

export function clearBaks() {
  return post(BAK_BASE + '/delAll')
}

export function loadConf() {
  return postRaw<JsonResult<ConfExt>>(CONF_BASE + '/loadConf')
}

export async function setDecompose(on: boolean): Promise<void> {
  await post(CONF_BASE + '/decompose', { decompose: String(on) })
}
