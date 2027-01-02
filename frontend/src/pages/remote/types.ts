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
  phase: HaPhase
  /** pending 有 standbyIp，incoming 有 requesterIp；其他階段與非超級管理員是 null */
  request: { standbyIp?: string; requesterIp?: string; remainingSeconds: number } | null
  /** 本機網卡的 IPv4 位址，非超級管理員是空陣列 */
  candidates: { address: string; prefix: number }[]
  /** 上一次的結果，下次成功送出要求才清掉；非超級管理員是 null */
  lastResult: HaLastResult | null
  // 以下由 E-1010、E-1018 的後端提供，之前的版本沒有這些欄位
  vipAt?: 'primary' | 'standby' | 'unknown'
  /** null 是還沒量到備節點 */
  heartbeat?: { connected: true; ms: number; downSeconds: number } | { connected: false; ms: null; downSeconds: number } | null
  /** 用 ip 對 selfIp、peerIp 認節點，不看順序；還沒量到備節點時只有自己 */
  nodes?: HaNode[]
  sync?: HaSync | null
}

/** 第一台是 off → pending → enabling → enabled，第二台是 off → incoming → confirmed → enabled */
export type HaPhase = 'off' | 'pending' | 'incoming' | 'confirmed' | 'enabling' | 'enabled'

/** cause 是代碼，用來判斷；reason 是翻譯後的文字，只顯示 */
export interface HaLastResult {
  type: 'cancelled' | 'expired' | 'failed' | 'disabled' | 'disabledLocal'
  cause: 'enable' | 'restart' | 'unreachable' | 'unconfirmed' | null
  reason: string | null
  /** 只用在 failed：備節點已經寫入的內容不會還原 */
  standbyWritten: boolean
}

/** 連不到的節點只有 ip、reachable、updatedAt；null 是無法確定，不是 false */
export interface HaNode {
  ip: string
  local?: boolean
  reachable: boolean
  nginx?: boolean | null
  keepalived?: boolean | null
  vipHere?: boolean | null
  /** 最後一次量到的時間（UTC 的 ISO 8601）；從沒量到過是 null */
  updatedAt: string | null
}

export interface HaSync {
  state: 'same' | 'syncing' | 'retrying' | 'pendingApply' | 'paused' | 'unknown'
  /** 翻譯後的文字 */
  reason: string | null
  mailPending: boolean
}

/** 兩台都要輸入的三個位址 */
export interface HaIps {
  primaryIp: string
  standbyIp: string
  vip: string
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
