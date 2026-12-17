import type { CmdType } from "./runCmd"
import { get, post, postRaw, type JsonResult } from '../../shared/http'
import type { PageResult } from '../../shared/list/pagination'
import type { BakDetail, BakRow, CheckDetail, ConnResult, ConfJson, ConfExt, ConfPageData, ConfPaths, SaveCmdResult } from './types'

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

export function checkDetail(paths: ConfPaths, json: ConfJson) {
  return postRaw<JsonResult<CheckDetail>>(CONF_BASE + '/checkDetail', { ...paths, json: JSON.stringify(json) })
}

export function checkLegacy(paths: ConfPaths, json: ConfJson) {
  return postRaw<JsonResult<string>>(CONF_BASE + '/check', { ...paths, json: JSON.stringify(json) })
}

export function replaceConf(json: ConfJson) {
  return postRaw<JsonResult<string>>(CONF_BASE + '/replace', { json: JSON.stringify(json) })
}

export function reloadNginx(paths: ConfPaths) {
  return postRaw<JsonResult<string>>(CONF_BASE + '/reload', { ...paths })
}

export function testConnectivity() {
  return postRaw<JsonResult<ConnResult[]>>(CONF_BASE + '/testConnectivity')
}

export function nginxStatus() {
  return post<string>(CONF_BASE + '/nginxStatus')
}

export function getLastCmd(type: CmdType) {
  return postRaw<JsonResult<string | undefined>>(CONF_BASE + '/getLastCmd', { type })
}

export function runCmd(cmd: string, type: CmdType) {
  return postRaw<JsonResult<string>>(CONF_BASE + '/runCmd', { cmd, type })
}
