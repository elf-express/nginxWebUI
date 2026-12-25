import { ApiError, fileForm, get, post, postRaw, upload, type JsonResult } from '../../shared/http'
import type { ServerDetail, ServerPageData } from './types'

export const SERVER_BASE = '/adminPage/server'

export function fetchPage({ curr, limit }: { curr: number; limit?: number }, keywords: string): Promise<ServerPageData> {
  return get(SERVER_BASE + '/pageData', limit === undefined ? { curr, keywords } : { curr, limit, keywords })
}

/** 遠端模式下 server/pageData 回的是節點帳號的角色，本機帳號的角色要另外讀 */
export async function fetchLocalSuperAdmin(): Promise<boolean> {
  const role = await get<{ superAdmin?: boolean } | null>('/adminPage/export/pageData')
  return role?.superAdmin === true
}

export function removeServers(ids: string[]): Promise<void> {
  return post(SERVER_BASE + '/del', { id: ids.join(',') })
}

export function setEnable(id: string, enable: boolean): Promise<void> {
  return post(SERVER_BASE + '/setEnable', { id, enable: enable ? 1 : 0 })
}

export function importServer(nginxPath: string): Promise<string> {
  return post(SERVER_BASE + '/importServer', { nginxPath })
}

export function testPorts(): Promise<JsonResult<unknown>> {
  return postRaw(SERVER_BASE + '/testPort')
}

export function isMissingEndpoint(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

export function fetchDetail(id: string): Promise<ServerDetail> {
  return get(SERVER_BASE + '/detail', { id })
}

export function saveServer(serverJson: string, serverParamJson: string, locationJson: string): Promise<void> {
  return post(SERVER_BASE + '/addOver', { serverJson, serverParamJson, locationJson })
}

export async function fetchCertPaths(id: string): Promise<{ pem: string; key: string }> {
  const cert = await get<{ pem?: string | null; key?: string | null }>('/adminPage/cert/detail', { id })
  return { pem: cert.pem ?? '', key: cert.key ?? '' }
}

export function uploadCertFile(file: File): Promise<string> {
  return upload<string>('/adminPage/main/upload', fileForm(file))
}
