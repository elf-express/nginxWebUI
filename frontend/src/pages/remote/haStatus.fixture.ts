import type { HaStatus } from './types'

/** ha/status 的假資料（只給測試用），欄位照 E-1003 留言 94a34695 與補充 b8e771e0 */
export const PRIMARY_IP = '192.0.2.10'
export const STANDBY_IP = '192.0.2.11'
export const VIP = '192.0.2.100'
export const MEASURED_AT = '2027-01-02T05:00:00Z'

/** 單機、沒有啟用 */
export const offStatus: HaStatus = {
  enabled: false, role: null, vip: null, peerId: null, peerIp: null, selfIp: null, mailMissing: false, state: null,
  hostFresh: null, vipHere: null, superAdmin: true, configSame: null, certPushPending: false, firstCertPending: false,
  applyPending: [], changed: [], localChanged: false,
  phase: 'off', request: null, candidates: [{ address: PRIMARY_IP, prefix: 24 }], lastResult: null,
  vipAt: 'unknown', heartbeat: null, nodes: [], sync: null,
}

/** 第一台：等待備節點確認 */
export const pendingStatus: HaStatus = {
  ...offStatus, phase: 'pending', request: { standbyIp: STANDBY_IP, remainingSeconds: 1750 },
}
/** 第二台：有一筆要求等待確認 */
export const incomingStatus: HaStatus = {
  ...offStatus, phase: 'incoming', request: { requesterIp: PRIMARY_IP, remainingSeconds: 1750 },
  candidates: [{ address: STANDBY_IP, prefix: 24 }],
}
/** 第二台：已確認，等主節點完成 */
export const confirmedStatus: HaStatus = { ...incomingStatus, phase: 'confirmed', request: null }
/** 第一台：正在啟用 */
export const enablingStatus: HaStatus = { ...offStatus, phase: 'enabling' }

export const primaryNode = {
  ip: PRIMARY_IP, local: true, reachable: true, nginx: true, keepalived: true, vipHere: true, updatedAt: MEASURED_AT,
}
export const standbyNode = {
  ip: STANDBY_IP, local: false, reachable: true, nginx: true, keepalived: true, vipHere: false, updatedAt: MEASURED_AT,
}
/** 連不到的節點只有這三個欄位 */
export const lostNode = { ip: STANDBY_IP, reachable: false, updatedAt: MEASURED_AT }

/** 已啟用的主節點：VIP 在主節點、兩台相通、已同步 */
export const enabledStatus: HaStatus = {
  ...offStatus, enabled: true, role: 'master', vip: VIP, peerId: 'n2', peerIp: STANDBY_IP, selfIp: PRIMARY_IP,
  state: 'MASTER', hostFresh: true, vipHere: true, configSame: 'same',
  peer: { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: true },
  phase: 'enabled', vipAt: 'primary', heartbeat: { connected: true, ms: 2.4, downSeconds: 0 },
  nodes: [primaryNode, standbyNode], sync: { state: 'same', reason: null, mailPending: false },
}
/** 備節點連不到，主節點仍持有 VIP */
export const standbyDownStatus: HaStatus = {
  ...enabledStatus, configSame: 'unknown', peer: { reachable: false },
  heartbeat: { connected: false, ms: null, downSeconds: 17 }, nodes: [primaryNode, lostNode],
  sync: { state: 'retrying', reason: null, mailPending: false },
}
/** 兩台都說自己持有 VIP */
export const dualStatus: HaStatus = {
  ...enabledStatus, vipAt: 'unknown', peer: { reachable: true, enabled: true, state: 'MASTER', vipHere: true, hostFresh: true },
  nodes: [primaryNode, { ...standbyNode, vipHere: true }],
}
