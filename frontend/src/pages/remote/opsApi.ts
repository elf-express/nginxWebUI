import { get, post, postRaw, type JsonResult, type Params } from '../../shared/http'
import type { TreeNode } from '../../shared/tree'

export interface FailedNode {
  id: string
  ip: string
  port: number | null
  descr: string | null
}

export type AsycResult = { ok: true } | { ok: false; msg: string; failed: FailedNode[] }

export const ASYC_DATA = ['basic', 'http', 'stream', 'server', 'upstream', 'password', 'param', 'cert', 'denyAllow'] as const
export type AsycData = typeof ASYC_DATA[number]
export const ASYC_DATA_LABEL: Record<AsycData, string> = {
  basic: 'remoteStr.dataBasic',
  http: 'remoteStr.dataHttp',
  stream: 'remoteStr.dataStream',
  server: 'remoteStr.dataServer',
  upstream: 'remoteStr.dataUpstream',
  password: 'remoteStr.dataPassword',
  param: 'remoteStr.dataParam',
  cert: 'remoteStr.dataCert',
  denyAllow: 'remoteStr.dataDenyAllow',
}

export function fetchCmdTree(): Promise<TreeNode[]> {
  return get('/adminPage/remote/getCmdRemote')
}

export async function runAsyc(fromId: string, remoteIds: string[], data: string[]): Promise<AsycResult> {
  const result = await postRaw<JsonResult<{ failed?: FailedNode[] }>>('/adminPage/remote/asyc', {
    fromId, remoteId: remoteIds, asycData: data,
  })
  return result.success ? { ok: true } : { ok: false, msg: result.msg ?? '', failed: result.obj?.failed ?? [] }
}

export function runCmd(remoteIds: string[], cmd: string, interval?: string): Promise<string> {
  const params: Params = { remoteId: remoteIds, cmd }
  if (interval !== undefined) params.interval = interval
  return post<string>('/adminPage/remote/cmdOver', params)
}

export async function fetchNginxStatus(): Promise<{ mail: string; monitor: boolean }> {
  const data = await post<{ mail: string | null; nginxMonitor: string }>('/adminPage/remote/nginxStatus')
  return { mail: data.mail ?? '', monitor: data.nginxMonitor === 'true' }
}

export function saveNginxStatus(mail: string, monitor: boolean): Promise<void> {
  return post('/adminPage/remote/nginxOver', { mail, nginxMonitor: monitor ? 'true' : 'false' })
}
