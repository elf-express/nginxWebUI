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

/** ha/status 的回應；沒有啟用時主備欄位都是 null */
export interface HaStatus {
  enabled: boolean
  role: 'master' | 'backup' | null
  vip: string | null
  /** 主機記備機的節點 id；備機是空字串，沒有啟用才是 null */
  peerId: string | null
  peerIp: string | null
  selfIp: string | null
  mailMissing: boolean
  state: HaState | null
  /** false 代表 keepalived 服務的回報過期，state 不能當真 */
  hostFresh: boolean | null
  vipHere: boolean | null
  superAdmin: boolean
  /** 只有主機有值；unknown 是問不到備機 */
  configSame: 'same' | 'different' | 'unknown' | null
  certPushPending: boolean
  firstCertPending: boolean
  /** 類別代號 */
  applyPending: string[]
  /** 類別代號 */
  changed: string[]
  localChanged: boolean
  /** 只有主機有 */
  peer?: HaPeer
}

export type HaState = 'MASTER' | 'BACKUP' | 'FAULT'

/** 備機的狀態；reachable 是 false 時沒有其他欄位，備機已解除時主備欄位是 null */
export interface HaPeer {
  reachable: boolean
  enabled?: boolean
  state?: HaState | null
  vipHere?: boolean | null
  hostFresh?: boolean
}
