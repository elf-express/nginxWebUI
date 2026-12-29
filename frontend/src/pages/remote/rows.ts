import type { RemoteRow } from './types'

interface State {
  key: string
  tone?: 'success' | 'danger'
}

export function nginxState(row: RemoteRow): State | null {
  switch (row.nginx) {
    case 2: return { key: 'remoteStr.unknown' }
    case 1: return { key: 'remoteStr.running', tone: 'success' }
    case 0: return { key: 'remoteStr.stopped', tone: 'danger' }
    default: return null
  }
}

export function statusState(row: RemoteRow): State | null {
  switch (row.status) {
    case 1: return { key: 'remoteStr.online', tone: 'success' }
    case 0: return { key: 'remoteStr.offline', tone: 'danger' }
    default: return null
  }
}

export function rowActions(row: RemoteRow, ctx: { projectVersion: string; superAdmin: boolean }) {
  const online = row.type === 0 && row.status === 1
  const editable = row.type === 1 ? ctx.superAdmin : row.id !== 'local'
  return { change: online && row.version === ctx.projectVersion, seeConf: online, edit: editable, del: editable }
}

/** 主備的列狀態；haPeerId 是空字串代表沒有備機可標 */
export function haRowState(row: RemoteRow, ctx: { superAdmin: boolean; haEnabled: boolean; haPeerId: string }) {
  return {
    ha: ctx.superAdmin && row.type === 0 && row.id !== 'local',
    haDisabled: ctx.haEnabled,
    haStandby: ctx.haPeerId !== '' && row.id === ctx.haPeerId,
  }
}

export function directCounts(rows: RemoteRow[], groupId: string) {
  let servers = 0
  let groups = 0
  for (const row of rows) {
    if (row.parentId !== groupId) continue
    if (row.type === 0) servers++
    else groups++
  }
  return { servers, groups }
}
