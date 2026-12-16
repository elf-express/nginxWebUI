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
