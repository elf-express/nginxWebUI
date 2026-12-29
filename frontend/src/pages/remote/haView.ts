import type { HaStatus } from './types'

/** 狀態區要顯示的字串鍵；備機模式只有 show 與 mode，本機資訊由元件從 HaStatus 顯示 */
export interface HaView {
  show: boolean
  mode: 'primary' | 'standby'
  holderKey?: string
  configKey?: string
  hintKeys: string[]
  warningKeys: string[]
}

type Holder = Required<Pick<HaView, 'holderKey' | 'warningKeys'>>
type Config = Required<Pick<HaView, 'configKey' | 'hintKeys'>>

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
  // 後端只有問不到備機時才回 unknown
  const undetermined: Config = { configKey: 'remoteStr.haUndetermined', hintKeys: ['remoteStr.haPeerOffline'] }
  if (!status.peer?.reachable) return undetermined
  if (status.applyPending.length > 0) return { configKey: 'remoteStr.haDifferent', hintKeys: ['remoteStr.haApplyPending'] }

  if (status.configSame === 'same') {
    const wasDifferent = prev && (prev.certPushPending || prev.applyPending.length > 0 || prev.configSame === 'different')
    return { configKey: 'remoteStr.haMatch', hintKeys: wasDifferent ? ['remoteStr.haRestored'] : [] }
  }
  if (status.configSame === 'different') {
    const hintKeys: string[] = []
    if (status.firstCertPending) hintKeys.push('remoteStr.haFirstCert')
    if (prev?.certPushPending) hintKeys.push('remoteStr.haRetryDiff')
    else if (afterSync) hintKeys.push('remoteStr.haPartialSync')
    return { configKey: 'remoteStr.haDifferent', hintKeys: hintKeys.length > 0 ? hintKeys : ['remoteStr.haSync'] }
  }
  return undetermined
}

/** 把 ha/status 轉成要顯示的字串鍵；prev 是上一次的狀態，afterSync 是剛同步完 */
export function haView(status: HaStatus, prev?: HaStatus, afterSync = false): HaView {
  const mode = status.role === 'backup' ? 'standby' : 'primary'
  if (!status.enabled || mode === 'standby') return { show: status.enabled, mode, hintKeys: [], warningKeys: [] }

  // 換了配對或角色就不是同一組，不能拿來比
  const samePair = prev?.enabled && prev.role === 'master' && prev.peerId === status.peerId
  return { show: true, mode, ...holderOf(status), ...configOf(status, samePair ? prev : undefined, afterSync) }
}
