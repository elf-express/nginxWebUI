import { ApiError, get, post, postRaw, type JsonResult } from '../../shared/http'
import type { ServerPageData } from './types'

export const SERVER_BASE = '/adminPage/server'

export function fetchPage({ curr, limit }: { curr: number; limit?: number }, keywords: string): Promise<ServerPageData> {
  return get(SERVER_BASE + '/pageData', limit === undefined ? { curr, keywords } : { curr, limit, keywords })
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
