export interface RemoteRow {
  id: string
  parentId: string
  type: 0 | 1
  descr: string
  protocol: string
  ip: string
  port: number | null
  status: 0 | 1 | null
  version: string | null
  system: string | null
  nginx: 0 | 1 | 2 | null
  monitor: 0 | 1 | null
  select: boolean | null
}

export interface RemotePageData {
  projectVersion: string
  startCmds: string[]
  stopCmds: string[]
  superAdmin: boolean
}

export interface ServerForm {
  id: string
  descr: string
  protocol: 'http' | 'https'
  parentId: string | null
  ip: string
  port: string
  name: string
  pass: string
}

export interface GroupForm {
  id: string
  name: string
  parentId: string | null
}
