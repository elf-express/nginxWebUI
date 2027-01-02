import { t } from '../../shared/i18n'
import { ASYC_DATA_LABEL, type AsycData } from './opsApi'
import type { HaLastResult, HaNode, HaPhase, HaStatus, HaSync } from './types'

/** 一行文字：字串鍵與參數，或後端已經翻譯好的文字 */
export type HaLine = { key: string; args?: (string | number)[] } | { text: string }

export interface HaNotice {
  type: 'success' | 'info' | 'warning' | 'error'
  lines: HaLine[]
}

export type HaAction = 'request' | 'cancelRequest' | 'confirm' | 'disable'

/** 一台節點的卡片；conn、nginx、keepalived 是字串鍵 */
export interface HaNodeView {
  role: 'primary' | 'standby'
  ip: string
  local: boolean
  holdsVip: boolean
  conn: string
  nginx: string
  keepalived: string
  /** 只有連不到而且曾經量到過才有 */
  updatedAt: string | null
}

export interface HaPairView {
  vip: string
  /** 「目前在」的字串鍵 */
  vipAt: string
  /** row 是狀態列的文字，center 是兩張卡中間的 */
  heartbeat: { connected: boolean; row: HaLine; center: HaLine } | null
  sync: { state: HaSync['state']; key: string; reason: string | null; mailKey: string | null } | null
  nodes: HaNodeView[]
}

/** 主備區要顯示的內容；讀取中與讀取失敗由元件處理 */
export interface HaView {
  /** 唯一的狀態按鈕；null 是沒有按鈕 */
  action: HaAction | null
  /** 已啟用時沒有標題與說明，改看 pair */
  title: HaLine | null
  hint: HaLine | null
  notices: HaNotice[]
  pair: HaPairView | null
}

/** 後端 HaRequestService 的 UNCONFIRMED_LIMIT_MS */
const CONFIRM_LIMIT_MINUTES = 30

const ACTION: Record<HaPhase, HaAction | null> = {
  off: 'request', pending: 'cancelRequest', incoming: 'confirm', confirmed: null, enabling: null, enabled: 'disable',
}
const TITLE: Record<HaPhase, string | null> = {
  off: 'remoteStr.haOffTitle',
  pending: 'remoteStr.haPending',
  incoming: 'remoteStr.haIncoming',
  confirmed: 'remoteStr.haConfirmed',
  enabling: 'remoteStr.haEnablingTitle',
  enabled: null,
}
const SYNC: Record<HaSync['state'], string> = {
  same: 'remoteStr.haSyncDone',
  syncing: 'remoteStr.haSyncSyncing',
  retrying: 'remoteStr.haSyncRetrying',
  pendingApply: 'remoteStr.haSyncPendingApply',
  paused: 'remoteStr.haSyncPausedRow',
  unknown: 'remoteStr.haUndetermined',
}

function hintOf({ phase, request }: HaStatus): HaLine | null {
  switch (phase) {
    case 'off': return { key: 'remoteStr.haOffHelp' }
    case 'pending': {
      if (!request?.standbyIp) return null
      const minutes = Math.max(1, Math.ceil(request.remainingSeconds / 60))
      return minutes === 1
        ? { key: 'remoteStr.haPendingHintOne', args: [request.standbyIp] }
        : { key: 'remoteStr.haPendingHint', args: [request.standbyIp, minutes] }
    }
    case 'incoming': return request?.requesterIp ? { key: 'remoteStr.haIncomingHint', args: [request.requesterIp] } : null
    case 'confirmed': return { key: 'remoteStr.haConfirmedHint' }
    case 'enabling': return { key: 'remoteStr.haEnabling' }
    case 'enabled': return null
  }
}

/** 上一次的結果；只用 type 與 cause 判斷，reason 只顯示 */
function resultOf({ type, cause, reason, standbyWritten }: HaLastResult): HaNotice {
  const because: HaLine[] = reason ? [{ text: reason }] : []
  switch (type) {
    case 'cancelled': return { type: 'info', lines: [{ key: 'remoteStr.haCancelled' }] }
    case 'expired': return { type: 'warning', lines: [{ key: 'remoteStr.haExpiredLocal', args: [CONFIRM_LIMIT_MINUTES] }] }
    case 'failed': return {
      type: 'error',
      lines: [{ key: 'remoteStr.haEnableFailed' }, ...because, ...(standbyWritten ? [{ key: 'remoteStr.haNoRestore' }] : [])],
    }
    case 'disabled': return { type: 'success', lines: [{ key: 'remoteStr.haDisabled' }] }
    // 連不到時 reason 帶有備節點的位址；這時 status 已經沒有 peerIp
    case 'disabledLocal': return {
      type: 'warning',
      lines: [...(cause === 'unconfirmed' ? [{ key: 'remoteStr.haPartial' }] : because), { key: 'remoteStr.haCancelledLocal' }],
    }
  }
}

/** 兩台節點的資料，用位址辨認；沒有就是還沒量到，或後端還沒有 nodes */
function nodesOf({ role, selfIp, peerIp, nodes }: HaStatus) {
  const [primaryIp, standbyIp] = role === 'backup' ? [peerIp, selfIp] : [selfIp, peerIp]
  const find = (ip: string | null) => nodes?.find(node => node.ip === ip)
  return { primaryIp, standbyIp, self: find(selfIp), peer: find(peerIp) }
}

/** 兩台各自是否持有 VIP、對方是否連不到；後端還沒有 nodes 時用原有的欄位，過期的回報不算 */
function readings(status: HaStatus) {
  const { nodes, peer } = status
  const found = nodesOf(status)
  return nodes
    ? { selfHolds: found.self?.vipHere === true, peerHolds: found.peer?.vipHere === true, down: found.peer?.reachable === false }
    : {
        selfHolds: status.hostFresh === true && status.vipHere === true,
        peerHolds: peer?.hostFresh === true && peer.vipHere === true,
        down: peer?.reachable === false,
      }
}

function warningsOf(status: HaStatus): HaNotice[] {
  const { hostFresh, peer } = status
  const { selfHolds, peerHolds, down } = readings(status)
  // 兩台都持有時只警告這一件，不說失聯或沒有備援
  if (selfHolds && peerHolds) return [{ type: 'error', lines: [{ key: 'remoteStr.haDual' }] }]

  const notices: HaNotice[] = []
  const detached = peer?.reachable === true && peer.enabled === false
  if (down) {
    notices.push(selfHolds
      ? { type: 'warning', lines: [{ key: 'remoteStr.haStandbyDown', args: [status.peerIp ?? ''] }] }
      : { type: 'error', lines: [{ key: 'remoteStr.haLost' }, { key: 'remoteStr.haNoProtection' }] })
  } else if (detached) {
    notices.push({ type: 'warning', lines: [{ key: 'remoteStr.haDetached' }] })
  }
  // 備節點連不到或已經解除時，它的回報不算
  const peerStale = !down && !detached && peer?.hostFresh === false
  if (hostFresh === false && peerStale) notices.push({ type: 'warning', lines: [{ key: 'remoteStr.haEmpty' }] })
  else if (hostFresh === false || peerStale) notices.push({ type: 'warning', lines: [{ key: 'remoteStr.haExpired' }] })

  if (detached) return notices
  if (status.certPushPending) notices.push({ type: 'warning', lines: [{ key: 'remoteStr.haCertPending' }] })
  // 問不到備節點時 applyPending 只有本機的，不能拿來判斷
  if (status.configSame === 'different') {
    if (status.applyPending.length > 0) {
      const names = status.applyPending.map(code => code in ASYC_DATA_LABEL ? t(ASYC_DATA_LABEL[code as AsycData]) : code)
      notices.push({ type: 'warning', lines: [{ key: 'remoteStr.haApplyPending', args: [names.join(', ')] }] })
    }
    if (status.firstCertPending) notices.push({ type: 'info', lines: [{ key: 'remoteStr.haFirstCert' }] })
  }
  return notices
}

const serviceKey = (on: boolean | null | undefined) => (
  on === true ? 'remoteStr.running' : on === false ? 'remoteStr.stopped' : 'remoteStr.unknown')

function nodeView(role: HaNodeView['role'], ip: string | null, local: boolean, node: HaNode | undefined): HaNodeView {
  return {
    role, ip: ip ?? '', local,
    holdsVip: node?.vipHere === true,
    conn: !node ? 'remoteStr.unknown' : node.reachable ? 'remoteStr.online' : 'remoteStr.haUnreachableShort',
    nginx: serviceKey(node?.nginx),
    keepalived: serviceKey(node?.keepalived),
    updatedAt: node?.reachable === false ? node.updatedAt : null,
  }
}

function heartbeatView({ heartbeat }: HaStatus): HaPairView['heartbeat'] {
  if (!heartbeat) return null
  if (heartbeat.connected) {
    const args = [heartbeat.ms]
    return { connected: true, row: { key: 'remoteStr.haHeartbeatOn', args }, center: { key: 'remoteStr.haHeartbeatCenterOn', args } }
  }
  const { downSeconds } = heartbeat
  const args = [downSeconds === 1 ? t('remoteStr.haSecondsOne') : t('remoteStr.haSeconds', downSeconds)]
  return { connected: false, row: { key: 'remoteStr.haHeartbeatOff', args }, center: { key: 'remoteStr.haHeartbeatCenterOff', args } }
}

function pairOf(status: HaStatus): HaPairView {
  const { sync, vipAt } = status
  const { primaryIp, standbyIp, self, peer } = nodesOf(status)
  const { selfHolds, peerHolds } = readings(status)
  const isStandby = status.role === 'backup'
  const holder = selfHolds && peerHolds ? undefined : vipAt
  return {
    vip: status.vip ?? '',
    vipAt: holder === 'primary' ? 'remoteStr.haPrimary' : holder === 'standby' ? 'remoteStr.haStandby' : 'remoteStr.unknown',
    heartbeat: heartbeatView(status),
    sync: sync
      ? {
          state: sync.state,
          key: SYNC[sync.state],
          // 待套用的原因和這一格的文字是同一句
          reason: sync.state === 'pendingApply' ? null : sync.reason,
          mailKey: sync.mailPending ? 'remoteStr.haSmtpPending' : null,
        }
      : null,
    nodes: [
      nodeView('primary', primaryIp, !isStandby, isStandby ? peer : self),
      nodeView('standby', standbyIp, isStandby, isStandby ? self : peer),
    ],
  }
}

/** 把 ha/status 轉成主備區要顯示的狀態與字串鍵 */
export function haView(status: HaStatus): HaView {
  const { phase, lastResult } = status
  const title = TITLE[phase]
  return {
    action: status.superAdmin ? ACTION[phase] : null,
    title: title ? { key: title } : null,
    hint: hintOf(status),
    // 上一次的結果會一直留著，開始下一步之後就不再顯示
    notices: phase === 'enabled' ? warningsOf(status) : phase === 'off' && lastResult ? [resultOf(lastResult)] : [],
    pair: phase === 'enabled' ? pairOf(status) : null,
  }
}

// 以下是舊面板用的，步驟 2.2 一起刪

/** 狀態區要顯示的字串鍵；備機模式只有 show 與 mode，本機資訊由元件從 HaStatus 顯示 */
export interface LegacyHaView {
  show: boolean
  mode: 'primary' | 'standby'
  holderKey?: string
  configKey?: string
  hintKeys: string[]
  warningKeys: string[]
}

type Holder = Required<Pick<LegacyHaView, 'holderKey' | 'warningKeys'>>
type Config = Required<Pick<LegacyHaView, 'configKey' | 'hintKeys'>>

const isDetached = ({ peer }: HaStatus) => peer?.reachable === true && peer.enabled === false

/** VIP 在哪一台；任一端的回報不可信就是未知，過期那端可能還握著 VIP */
function holderOf(status: HaStatus): Holder {
  const { hostFresh, vipHere, peer } = status
  const expired = hostFresh ? [] : ['remoteStr.haExpired']
  const unknown = (...warningKeys: string[]): Holder => ({ holderKey: 'remoteStr.haUnknown', warningKeys })

  if (isDetached(status)) {
    // 備機已經不在這一組，它的 hostFresh、vipHere 不算
    const warningKeys = ['remoteStr.haDetached', ...expired]
    return hostFresh && vipHere ? { holderKey: 'remoteStr.haPrimary', warningKeys } : unknown(...warningKeys)
  }
  if (!peer?.reachable) return unknown('remoteStr.haLost', ...expired)
  if (!hostFresh && !peer.hostFresh) return unknown('remoteStr.haEmpty')
  if (!hostFresh || !peer.hostFresh) return unknown('remoteStr.haExpired')
  if (vipHere && peer.vipHere) return unknown('remoteStr.haDual')
  if (vipHere) return { holderKey: 'remoteStr.haPrimary', warningKeys: [] }
  if (peer.vipHere) return { holderKey: 'remoteStr.haStandby', warningKeys: [] }
  return unknown()
}

/** 設定是否一致；prev 是同一組配對上一次的狀態 */
function configOf(status: HaStatus, prev: HaStatus | undefined, afterSync: boolean): Config {
  if (isDetached(status)) return { configKey: 'remoteStr.haNotPaired', hintKeys: [] }
  if (status.certPushPending) return { configKey: 'remoteStr.haDifferent', hintKeys: ['remoteStr.haCertPending'] }
  // 備機連得到也可能問不到同步狀態（unknown），這時 applyPending 只有本機的，不能拿來判斷
  if (!status.peer?.reachable || status.configSame === 'unknown' || status.configSame === null) {
    return { configKey: 'remoteStr.haUndetermined', hintKeys: ['remoteStr.haPeerOffline'] }
  }
  if (status.applyPending.length > 0) return { configKey: 'remoteStr.haDifferent', hintKeys: ['remoteStr.haApplyPending'] }

  if (status.configSame === 'same') {
    const wasDifferent = prev && (prev.certPushPending || prev.applyPending.length > 0 || prev.configSame === 'different')
    return { configKey: 'remoteStr.haMatch', hintKeys: wasDifferent ? ['remoteStr.haRestored'] : [] }
  }

  const hintKeys: string[] = []
  if (status.firstCertPending) hintKeys.push('remoteStr.haFirstCert')
  if (prev?.certPushPending) hintKeys.push('remoteStr.haRetryDiff')
  else if (afterSync) hintKeys.push('remoteStr.haPartialSync')
  return { configKey: 'remoteStr.haDifferent', hintKeys: hintKeys.length > 0 ? hintKeys : ['remoteStr.haSync'] }
}

/** 把 ha/status 轉成要顯示的字串鍵；prev 是上一次的狀態，afterSync 是剛同步完 */
export function legacyHaView(status: HaStatus, prev?: HaStatus, afterSync = false): LegacyHaView {
  const mode = status.role === 'backup' ? 'standby' : 'primary'
  if (!status.enabled || mode === 'standby') return { show: status.enabled, mode, hintKeys: [], warningKeys: [] }

  // 換了配對或角色就不是同一組，不能拿來比
  const samePair = prev?.enabled && prev.role === 'master' && prev.peerId === status.peerId
  return { show: true, mode, ...holderOf(status), ...configOf(status, samePair ? prev : undefined, afterSync) }
}
