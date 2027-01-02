import { afterEach, describe, expect, it } from 'vitest'
import { setMessages } from '../../shared/i18n'
import { haView, legacyHaView } from './haView'
import {
  confirmedStatus, dualStatus, enabledStatus, enablingStatus, incomingStatus, lostNode, MEASURED_AT, offStatus, pendingStatus,
  primaryNode, PRIMARY_IP, STANDBY_IP, standbyDownStatus, standbyNode, VIP,
} from './haStatus.fixture'
import type { HaStatus } from './types'

afterEach(() => setMessages({}))

/** 看得到的警告與結果；每一則是語氣加上各行的鍵或文字 */
const notices = (status: HaStatus) => haView(status).notices
  .map(({ type, lines }) => [type, ...lines.map(line => 'text' in line ? line.text : line.key)])

describe('haView button', () => {
  it.each([
    ['off', offStatus, 'request'],
    ['pending', pendingStatus, 'cancelRequest'],
    ['incoming', incomingStatus, 'confirm'],
    ['confirmed', confirmedStatus, null],
    ['enabling', enablingStatus, null],
    ['enabled', enabledStatus, 'disable'],
  ] as const)('%s', (_phase, status, action) => {
    expect(haView(status).action).toBe(action)
    expect(haView({ ...status, superAdmin: false, request: null }).action).toBeNull()
  })
})

describe('haView title and hint', () => {
  it.each<[string, HaStatus, string | null, { key: string; args?: (string | number)[] } | null]>([
    ['off', offStatus, 'remoteStr.haOffTitle', { key: 'remoteStr.haOffHelp' }],
    ['pending', pendingStatus, 'remoteStr.haPending', { key: 'remoteStr.haPendingHint', args: [STANDBY_IP, 30] }],
    ['incoming', incomingStatus, 'remoteStr.haIncoming', { key: 'remoteStr.haIncomingHint', args: [PRIMARY_IP] }],
    ['confirmed', confirmedStatus, 'remoteStr.haConfirmed', { key: 'remoteStr.haConfirmedHint' }],
    ['enabling', enablingStatus, 'remoteStr.haEnablingTitle', { key: 'remoteStr.haEnabling' }],
    ['enabled', enabledStatus, null, null],
    // 要求的內容只給超級管理員
    ['pending without the request', { ...pendingStatus, request: null }, 'remoteStr.haPending', null],
    ['incoming without the request', { ...incomingStatus, request: null }, 'remoteStr.haIncoming', null],
  ])('%s', (_phase, status, title, hint) => {
    const view = haView(status)
    expect(view.title).toEqual(title && { key: title })
    expect(view.hint).toEqual(hint)
  })

  it.each([
    [1800, 'remoteStr.haPendingHint', [STANDBY_IP, 30]],
    [121, 'remoteStr.haPendingHint', [STANDBY_IP, 3]],
    [120, 'remoteStr.haPendingHint', [STANDBY_IP, 2]],
    [61, 'remoteStr.haPendingHint', [STANDBY_IP, 2]],
    [60, 'remoteStr.haPendingHintOne', [STANDBY_IP]],
    [1, 'remoteStr.haPendingHintOne', [STANDBY_IP]],
    [0, 'remoteStr.haPendingHintOne', [STANDBY_IP]],
  ])('%s seconds left is counted in minutes', (remainingSeconds, key, args) => {
    expect(haView({ ...pendingStatus, request: { standbyIp: STANDBY_IP, remainingSeconds } }).hint).toEqual({ key, args })
  })
})

describe('haView pair', () => {
  it('shows nothing about a pair until failover is enabled', () => {
    for (const status of [offStatus, pendingStatus, incomingStatus, confirmedStatus, enablingStatus]) {
      expect(haView(status).pair).toBeNull()
    }
  })

  it('shows a healthy pair without warnings', () => {
    const view = haView(enabledStatus)
    expect(view.notices).toEqual([])
    expect(view.pair).toEqual({
      vip: VIP,
      vipAt: 'remoteStr.haPrimary',
      heartbeat: {
        connected: true,
        row: { key: 'remoteStr.haHeartbeatOn', args: [2.4] },
        center: { key: 'remoteStr.haHeartbeatCenterOn', args: [2.4] },
      },
      sync: { state: 'same', key: 'remoteStr.haSyncDone', reason: null, mailKey: null },
      nodes: [
        { role: 'primary', ip: PRIMARY_IP, local: true, holdsVip: true, updatedAt: null,
          conn: 'remoteStr.online', nginx: 'remoteStr.running', keepalived: 'remoteStr.running' },
        { role: 'standby', ip: STANDBY_IP, local: false, holdsVip: false, updatedAt: null,
          conn: 'remoteStr.online', nginx: 'remoteStr.running', keepalived: 'remoteStr.running' },
      ],
    })
  })

  it.each([
    ['primary', 'remoteStr.haPrimary'],
    ['standby', 'remoteStr.haStandby'],
    ['unknown', 'remoteStr.unknown'],
    // E-1018 之前的後端沒有這個欄位
    [undefined, 'remoteStr.unknown'],
  ] as const)('VIP at %s', (vipAt, key) => {
    expect(haView({ ...enabledStatus, vipAt }).pair!.vipAt).toBe(key)
  })

  it('finds the nodes by address, not by order', () => {
    const view = haView({ ...enabledStatus, nodes: [standbyNode, primaryNode] })
    expect(view).toEqual(haView(enabledStatus))
  })
  it('on the standby itself the other node is the primary', () => {
    const view = haView({ ...enabledStatus, role: 'backup', selfIp: STANDBY_IP, peerIp: PRIMARY_IP, peer: undefined, nodes: [] })
    expect(view.pair!.nodes.map(({ role, ip, local }) => [role, ip, local]))
      .toEqual([['primary', PRIMARY_IP, false], ['standby', STANDBY_IP, true]])
  })
  it.each([
    ['not measured yet', [primaryNode]],
    ['backend without nodes', undefined],
  ])('a standby without data is unknown, not unreachable: %s', (_case, nodes) => {
    const view = haView({ ...enabledStatus, nodes, heartbeat: null })
    expect(view.pair!.heartbeat).toBeNull()
    expect(view.pair!.nodes[1]).toMatchObject({
      conn: 'remoteStr.unknown', nginx: 'remoteStr.unknown', keepalived: 'remoteStr.unknown', holdsVip: false, updatedAt: null,
    })
    expect(view.notices).toEqual([])
  })
  it('null service states are unknown and false ones are stopped', () => {
    const nodes = [{ ...primaryNode, nginx: false, keepalived: false }, { ...standbyNode, nginx: null, keepalived: null, vipHere: null }]
    const [primary, standby] = haView({ ...enabledStatus, nodes }).pair!.nodes
    expect([primary.nginx, primary.keepalived]).toEqual(['remoteStr.stopped', 'remoteStr.stopped'])
    expect([standby.conn, standby.nginx, standby.keepalived]).toEqual(['remoteStr.online', 'remoteStr.unknown', 'remoteStr.unknown'])
  })

  it.each([
    [1, '1 second'],
    [0, '0 seconds'],
    [17, '17 seconds'],
    [3700, '3700 seconds'],
  ])('a heartbeat down for %s seconds is counted in seconds without ms', (downSeconds, text) => {
    setMessages({ 'remoteStr.haSecondsOne': '1 second', 'remoteStr.haSeconds': '{0} seconds' })
    expect(haView({ ...standbyDownStatus, heartbeat: { connected: false, ms: null, downSeconds } }).pair!.heartbeat).toEqual({
      connected: false,
      row: { key: 'remoteStr.haHeartbeatOff', args: [text] },
      center: { key: 'remoteStr.haHeartbeatCenterOff', args: [text] },
    })
  })

  it.each([
    ['same', 'remoteStr.haSyncDone'],
    ['syncing', 'remoteStr.haSyncSyncing'],
    ['retrying', 'remoteStr.haSyncRetrying'],
    ['pendingApply', 'remoteStr.haSyncPendingApply'],
    ['paused', 'remoteStr.haSyncPausedRow'],
    ['unknown', 'remoteStr.haUndetermined'],
  ] as const)('sync state %s', (state, key) => {
    const sync = (reason: string | null, mailPending: boolean) =>
      haView({ ...enabledStatus, sync: { state, reason, mailPending } }).pair!.sync
    expect(sync(null, false)).toEqual({ state, key, reason: null, mailKey: null })
    // 待套用的原因和這一格的文字是同一句
    expect(sync('原因', true)).toEqual({ state, key, reason: state === 'pendingApply' ? null : '原因', mailKey: 'remoteStr.haSmtpPending' })
  })
  it('has no sync line before the backend reports it', () => {
    expect(haView({ ...enabledStatus, sync: undefined }).pair!.sync).toBeNull()
  })
})

describe('haView warnings', () => {
  it('warns only about two holders when both report the VIP', () => {
    expect(notices(dualStatus)).toEqual([['error', 'remoteStr.haDual']])
    expect(haView(dualStatus).pair!.vipAt).toBe('remoteStr.unknown')
    // 後端說 VIP 在主節點也不採信，中斷時也只警告雙持有
    const broken: HaStatus = { ...dualStatus, vipAt: 'primary', heartbeat: { connected: false, ms: null, downSeconds: 17 } }
    expect(notices(broken)).toEqual([['error', 'remoteStr.haDual']])
    expect(haView(broken).pair!.vipAt).toBe('remoteStr.unknown')
    // E-1018 之前的後端沒有 nodes
    expect(notices({ ...dualStatus, nodes: undefined })).toEqual([['error', 'remoteStr.haDual']])
  })
  it('an unreachable standby shows unknown and the last update', () => {
    const view = haView(standbyDownStatus)
    expect(view.pair!.nodes[1]).toEqual({
      role: 'standby', ip: STANDBY_IP, local: false, holdsVip: false, updatedAt: MEASURED_AT,
      conn: 'remoteStr.haUnreachableShort', nginx: 'remoteStr.unknown', keepalived: 'remoteStr.unknown',
    })
    expect(view.notices).toEqual([{ type: 'warning', lines: [{ key: 'remoteStr.haStandbyDown', args: [STANDBY_IP] }] }])
    const never = haView({ ...standbyDownStatus, nodes: [primaryNode, { ...lostNode, updatedAt: null }] })
    expect(never.pair!.nodes[1].updatedAt).toBeNull()
  })
  it('an unreachable standby may hold the VIP when the primary does not', () => {
    const nodes = [{ ...primaryNode, vipHere: false }, lostNode]
    const lost = [['error', 'remoteStr.haLost', 'remoteStr.haNoProtection']]
    expect(notices({ ...standbyDownStatus, vipAt: 'unknown', vipHere: false, state: 'BACKUP', nodes })).toEqual(lost)
    expect(notices({ ...standbyDownStatus, vipHere: false, state: 'BACKUP', nodes: undefined })).toEqual(lost)
  })
  it.each<[string, Partial<HaStatus>, string[][]]>([
    ['standby left the pair', { peer: { reachable: true, enabled: false, state: null, vipHere: null, hostFresh: true } },
      [['warning', 'remoteStr.haDetached']]],
    ['primary report expired', { hostFresh: false }, [['warning', 'remoteStr.haExpired']]],
    ['standby report expired', { peer: { ...enabledStatus.peer!, hostFresh: false } }, [['warning', 'remoteStr.haExpired']]],
    ['both reports expired', { hostFresh: false, peer: { ...enabledStatus.peer!, hostFresh: false } }, [['warning', 'remoteStr.haEmpty']]],
    ['certificate waiting', { certPushPending: true }, [['warning', 'remoteStr.haCertPending']]],
    ['first certificate waiting', { configSame: 'different', firstCertPending: true }, [['info', 'remoteStr.haFirstCert']]],
    ['first certificate already in sync', { firstCertPending: true }, []],
    ['changes not confirmed', { configSame: 'different', applyPending: ['http'] }, [['warning', 'remoteStr.haApplyPending']]],
    ['changes not comparable', { configSame: 'unknown', applyPending: ['http'] }, []],
  ])('keeps the warning: %s', (_case, change, expected) => {
    expect(notices({ ...enabledStatus, ...change })).toEqual(expected)
  })
  it('names the items the standby has not confirmed', () => {
    setMessages({ 'remoteStr.dataServer': 'Server', 'remoteStr.dataBasic': 'Basic' })
    expect(haView({ ...enabledStatus, configSame: 'different', applyPending: ['server', 'mystery', 'basic'] }).notices)
      .toEqual([{ type: 'warning', lines: [{ key: 'remoteStr.haApplyPending', args: ['Server, mystery, Basic'] }] }])
  })
})

describe('haView last result', () => {
  const last = (result: Partial<NonNullable<HaStatus['lastResult']>>): HaStatus => (
    { ...offStatus, lastResult: { type: 'failed', cause: null, reason: null, standbyWritten: false, ...result } })

  it.each<[string, HaStatus, string[][]]>([
    ['none', offStatus, []],
    ['cancelled', last({ type: 'cancelled' }), [['info', 'remoteStr.haCancelled']]],
    ['expired', last({ type: 'expired' }), [['warning', 'remoteStr.haExpiredLocal']]],
    ['failed', last({ cause: 'enable', reason: '備節點檢查失敗' }), [['error', 'remoteStr.haEnableFailed', '備節點檢查失敗']]],
    ['failed after the standby was written', last({ cause: 'restart', reason: '無法確認', standbyWritten: true }),
      [['error', 'remoteStr.haEnableFailed', '無法確認', 'remoteStr.haNoRestore']]],
    ['disabled on both', last({ type: 'disabled' }), [['success', 'remoteStr.haDisabled']]],
    ['disabled here, standby unreachable', last({ type: 'disabledLocal', cause: 'unreachable', reason: `連不到 ${STANDBY_IP}` }),
      [['warning', `連不到 ${STANDBY_IP}`, 'remoteStr.haCancelledLocal']]],
    ['disabled here, standby not confirmed', last({ type: 'disabledLocal', cause: 'unconfirmed', reason: '沒收到確認' }),
      [['warning', 'remoteStr.haPartial', 'remoteStr.haCancelledLocal']]],
  ])('%s', (_case, status, expected) => {
    expect(notices(status)).toEqual(expected)
  })
  it('says how long an expired request waited', () => {
    expect(haView(last({ type: 'expired' })).notices[0].lines).toEqual([{ key: 'remoteStr.haExpiredLocal', args: [30] }])
  })
  it.each([pendingStatus, incomingStatus, enablingStatus, enabledStatus])('is over once another step begins: $phase', status => {
    expect(notices({ ...status, lastResult: last({ type: 'cancelled' }).lastResult })).toEqual([])
  })
})

// 以下是舊面板用的 legacyHaView，步驟 2.2 一起刪

/** 主機、VIP 在主機、備機正常、設定一致；各案例只改自己要測的欄位 */
const base: HaStatus = {
  ...offStatus, phase: 'enabled',
  enabled: true, role: 'master', vip: '192.168.1.100', peerId: 'node-1', peerIp: '192.168.1.11', selfIp: '192.168.1.10',
  mailMissing: false, state: 'MASTER', hostFresh: true, vipHere: true, superAdmin: true,
  configSame: 'same', certPushPending: false, firstCertPending: false, applyPending: [], changed: [], localChanged: false,
  peer: { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: true },
}
const disabled: HaStatus = {
  ...base, enabled: false, role: null, vip: null, peerId: null, peerIp: null, selfIp: null,
  state: null, hostFresh: null, vipHere: null, configSame: null, peer: undefined,
}
const backup: HaStatus = { ...base, role: 'backup', peerId: '', state: 'BACKUP', vipHere: false, configSame: null, peer: undefined }

type Case = [name: string, change: Partial<HaStatus>]

// 主機與備機的 VIP 狀態
const hostIdle = { state: 'BACKUP', vipHere: false } as const
const hostStale = { hostFresh: false, vipHere: false } as const
const peerIdle = { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: true } as const
const peerHolds = { reachable: true, enabled: true, state: 'MASTER', vipHere: true, hostFresh: true } as const
const peerStale = { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: false } as const
const peerDetached = { reachable: true, enabled: false, state: null, vipHere: null, hostFresh: true } as const
const peerLost = { reachable: false } as const

describe('legacyHaView visibility and mode', () => {
  it('shows a healthy primary without hints or warnings', () => {
    expect(legacyHaView(base)).toEqual({
      show: true, mode: 'primary', holderKey: 'remoteStr.haPrimary', configKey: 'remoteStr.haMatch', hintKeys: [], warningKeys: [],
    })
  })

  it('hides everything when not enabled', () => {
    expect(legacyHaView(disabled)).toMatchObject({ show: false, hintKeys: [], warningKeys: [] })
  })

  it('stays hidden right after disabling a pair that was different', () => {
    expect(legacyHaView(disabled, { ...base, configSame: 'different' }, true)).toMatchObject({ show: false, hintKeys: [], warningKeys: [] })
  })

  it.each<Case>([
    ['healthy', {}],
    ['holding the VIP', { state: 'MASTER', vipHere: true }],
    ['host report expired', { hostFresh: false }],
    ['changes waiting', { applyPending: ['http'], changed: ['http'], localChanged: true }],
    ['certificate flags set', { certPushPending: true, firstCertPending: true }],
  ])('standby shows local information only: %s', (_name, change) => {
    // toEqual 也會擋下 holderKey、configKey：有值就不相等
    expect(legacyHaView({ ...backup, ...change },{ ...base, configSame: 'different' }, true))
      .toEqual({ show: true, mode: 'standby', hintKeys: [], warningKeys: [] })
  })
})

describe('haView holder and warnings', () => {
  it.each<[...Case, holderKey: string, warningKeys: string[]]>([
    // 備機已解除：不看備機的 hostFresh、vipHere
    ['detached, host holds', { peer: peerDetached }, 'remoteStr.haPrimary', ['remoteStr.haDetached']],
    ['detached, host does not hold', { ...hostIdle, peer: peerDetached }, 'remoteStr.haUnknown', ['remoteStr.haDetached']],
    ['detached, host expired', { ...hostStale, peer: peerDetached }, 'remoteStr.haUnknown',
      ['remoteStr.haDetached', 'remoteStr.haExpired']],
    ['detached with an expired peer', { peer: { ...peerDetached, hostFresh: false } }, 'remoteStr.haPrimary', ['remoteStr.haDetached']],
    ['detached, both expired', { ...hostStale, peer: { ...peerDetached, hostFresh: false } }, 'remoteStr.haUnknown',
      ['remoteStr.haDetached', 'remoteStr.haExpired']],
    ['detached peer still claims the VIP', { peer: { ...peerDetached, vipHere: true } }, 'remoteStr.haPrimary', ['remoteStr.haDetached']],
    // 備機連不到
    ['peer lost, host holds', { peer: peerLost }, 'remoteStr.haUnknown', ['remoteStr.haLost']],
    ['peer lost, host does not hold', { ...hostIdle, peer: peerLost }, 'remoteStr.haUnknown', ['remoteStr.haLost']],
    ['peer lost, host expired', { ...hostStale, peer: peerLost }, 'remoteStr.haUnknown', ['remoteStr.haLost', 'remoteStr.haExpired']],
    // 回報過期
    ['both expired', { ...hostStale, peer: peerStale }, 'remoteStr.haUnknown', ['remoteStr.haEmpty']],
    ['host expired', { ...hostStale }, 'remoteStr.haUnknown', ['remoteStr.haExpired']],
    ['host expired, peer holds', { ...hostStale, peer: peerHolds }, 'remoteStr.haUnknown', ['remoteStr.haExpired']],
    ['peer expired, host holds', { peer: peerStale }, 'remoteStr.haUnknown', ['remoteStr.haExpired']],
    ['peer expired, host does not hold', { ...hostIdle, peer: peerStale }, 'remoteStr.haUnknown', ['remoteStr.haExpired']],
    // 兩端都有可信的回報
    ['both hold', { peer: peerHolds }, 'remoteStr.haUnknown', ['remoteStr.haDual']],
    ['host holds', { peer: peerIdle }, 'remoteStr.haPrimary', []],
    ['peer holds', { ...hostIdle, peer: peerHolds }, 'remoteStr.haStandby', []],
    ['nobody holds', { ...hostIdle, peer: peerIdle }, 'remoteStr.haUnknown', []],
  ])('%s', (_name, change, holderKey, warningKeys) => {
    const view = legacyHaView({ ...base, ...change })

    expect(view.holderKey).toBe(holderKey)
    expect(view.warningKeys).toEqual(warningKeys)
  })
})

describe('haView config comparison', () => {
  it.each<[...Case, configKey: string, hintKeys: string[]]>([
    ['same', {}, 'remoteStr.haMatch', []],
    ['different', { configSame: 'different' }, 'remoteStr.haDifferent', ['remoteStr.haSync']],
    ['unknown', { configSame: 'unknown' }, 'remoteStr.haUndetermined', ['remoteStr.haPeerOffline']],
    ['no result', { configSame: null }, 'remoteStr.haUndetermined', ['remoteStr.haPeerOffline']],
    ['peer lost', { configSame: 'unknown', peer: peerLost }, 'remoteStr.haUndetermined', ['remoteStr.haPeerOffline']],
    ['certificate waiting', { configSame: 'different', certPushPending: true }, 'remoteStr.haDifferent', ['remoteStr.haCertPending']],
    ['changes waiting', { configSame: 'different', applyPending: ['http'] }, 'remoteStr.haDifferent', ['remoteStr.haApplyPending']],
    // 優先順序
    ['certificate waiting beats peer lost', { configSame: 'different', certPushPending: true, peer: peerLost },
      'remoteStr.haDifferent', ['remoteStr.haCertPending']],
    ['certificate waiting beats changes waiting', { configSame: 'different', certPushPending: true, applyPending: ['http'] },
      'remoteStr.haDifferent', ['remoteStr.haCertPending']],
    ['certificate waiting beats first certificate', { configSame: 'different', certPushPending: true, firstCertPending: true },
      'remoteStr.haDifferent', ['remoteStr.haCertPending']],
    ['peer lost beats changes waiting', { configSame: 'unknown', applyPending: ['http'], peer: peerLost },
      'remoteStr.haUndetermined', ['remoteStr.haPeerOffline']],
    // 備機連得到，但問不到它的同步狀態；applyPending 只有本機的
    ['unknown beats changes waiting', { configSame: 'unknown', applyPending: ['http'], peer: peerIdle },
      'remoteStr.haUndetermined', ['remoteStr.haPeerOffline']],
    ['certificate waiting beats unknown', { configSame: 'unknown', certPushPending: true, peer: peerIdle },
      'remoteStr.haDifferent', ['remoteStr.haCertPending']],
    ['changes waiting beats first certificate', { configSame: 'different', applyPending: ['http'], firstCertPending: true },
      'remoteStr.haDifferent', ['remoteStr.haApplyPending']],
    ['detached beats different', { configSame: 'different', peer: peerDetached }, 'remoteStr.haNotPaired', []],
    ['detached beats certificate waiting', { configSame: 'different', certPushPending: true, peer: peerDetached },
      'remoteStr.haNotPaired', []],
    ['detached beats changes waiting', { configSame: 'different', applyPending: ['http'], peer: peerDetached },
      'remoteStr.haNotPaired', []],
    // changed 只有 cert：只有首次申請成功的旗標會換提示
    ['first certificate issued', { configSame: 'different', changed: ['cert'], firstCertPending: true },
      'remoteStr.haDifferent', ['remoteStr.haFirstCert']],
    ['certificate deleted', { configSame: 'different', changed: ['cert'], firstCertPending: false },
      'remoteStr.haDifferent', ['remoteStr.haSync']],
    ['auto renewal changed', { configSame: 'different', changed: ['cert'], firstCertPending: false },
      'remoteStr.haDifferent', ['remoteStr.haSync']],
    ['first certificate already in sync', { firstCertPending: true }, 'remoteStr.haMatch', []],
  ])('%s', (_name, change, configKey, hintKeys) => {
    const view = legacyHaView({ ...base, ...change })

    expect(view.configKey).toBe(configKey)
    expect(view.hintKeys).toEqual(hintKeys)
  })
})

describe('haView hints from the previous status', () => {
  const different: HaStatus = { ...base, configSame: 'different' }
  const certWaiting: HaStatus = { ...different, certPushPending: true }

  it.each<[name: string, prev: HaStatus, hintKeys: string[]]>([
    ['different', different, ['remoteStr.haRestored']],
    ['certificate waiting', { ...base, certPushPending: true }, ['remoteStr.haRestored']],
    ['changes waiting', { ...base, applyPending: ['http'] }, ['remoteStr.haRestored']],
    ['same', base, []],
    ['unknown', { ...base, configSame: 'unknown' }, []],
    ['different, was not enabled', { ...different, enabled: false }, []],
    ['different, was standby', { ...different, role: 'backup' }, []],
    ['different, other peer', { ...different, peerId: 'node-2' }, []],
  ])('now same, before: %s', (_name, prev, hintKeys) => {
    const view = legacyHaView(base, prev)

    expect(view.configKey).toBe('remoteStr.haMatch')
    expect(view.hintKeys).toEqual(hintKeys)
  })

  it.each<[name: string, prev: HaStatus, hintKeys: string[]]>([
    ['certificate waiting', certWaiting, ['remoteStr.haRetryDiff']],
    ['different', different, ['remoteStr.haSync']],
    ['same', base, ['remoteStr.haSync']],
    ['certificate waiting, was not enabled', { ...certWaiting, enabled: false }, ['remoteStr.haSync']],
    ['certificate waiting, was standby', { ...certWaiting, role: 'backup' }, ['remoteStr.haSync']],
    ['certificate waiting, other peer', { ...certWaiting, peerId: 'node-2' }, ['remoteStr.haSync']],
  ])('still different, before: %s', (_name, prev, hintKeys) => {
    const view = legacyHaView(different, prev)

    expect(view.configKey).toBe('remoteStr.haDifferent')
    expect(view.hintKeys).toEqual(hintKeys)
  })

  it('certificate still waiting keeps the waiting hint', () => {
    expect(legacyHaView(certWaiting, certWaiting, true).hintKeys).toEqual(['remoteStr.haCertPending'])
  })
})

describe('haView hints after a sync', () => {
  const different: HaStatus = { ...base, configSame: 'different' }
  const certWaiting: HaStatus = { ...different, certPushPending: true }

  it.each<[name: string, status: HaStatus, prev: HaStatus | undefined, hintKeys: string[]]>([
    ['still different', different, undefined, ['remoteStr.haPartialSync']],
    ['certificate push also finished', different, certWaiting, ['remoteStr.haRetryDiff']],
    ['first certificate', { ...different, firstCertPending: true }, undefined, ['remoteStr.haFirstCert', 'remoteStr.haPartialSync']],
    ['first certificate and certificate push finished', { ...different, firstCertPending: true }, certWaiting,
      ['remoteStr.haFirstCert', 'remoteStr.haRetryDiff']],
    ['changes waiting', { ...different, applyPending: ['http'] }, undefined, ['remoteStr.haApplyPending']],
    ['same', base, undefined, []],
    ['same after a difference', base, different, ['remoteStr.haRestored']],
    ['peer lost', { ...base, configSame: 'unknown', peer: peerLost }, different, ['remoteStr.haPeerOffline']],
    ['detached', { ...different, peer: peerDetached }, certWaiting, []],
  ])('%s', (_name, status, prev, hintKeys) => {
    expect(legacyHaView(status, prev, true).hintKeys).toEqual(hintKeys)
  })
})
