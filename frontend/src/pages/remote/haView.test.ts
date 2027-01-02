import { afterEach, describe, expect, it } from 'vitest'
import { setMessages } from '../../shared/i18n'
import { haView } from './haView'
import {
  confirmedStatus, dualStatus, enabledStatus, enablingStatus, incomingStatus, lostNode, MEASURED_AT, offStatus, pendingStatus,
  primaryNode, PRIMARY_IP, STANDBY_IP, standbyDownStatus, standbyNode, VIP,
} from './haStatus.fixture'
import type { HaStatus, HaSync } from './types'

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
    ['enabling', enablingStatus, 'remoteStr.haEnablingTitle', null],
    ['enabled', enabledStatus, null, null],
    // 只有超級管理員能確認，其他人看不到有要求在等
    ['incoming for others', { ...incomingStatus, superAdmin: false, request: null }, 'remoteStr.haOffTitle', { key: 'remoteStr.haOffHelp' }],
    // 要求的內容只給超級管理員
    ['pending without the request', { ...pendingStatus, request: null }, 'remoteStr.haPending', null],
    ['incoming without the request', { ...incomingStatus, request: null }, 'remoteStr.haIncoming', null],
  ])('%s', (_phase, status, title, hint) => {
    const view = haView(status)
    expect(view.title).toEqual(title && { key: title })
    expect(view.hint).toEqual(hint)
  })

  it.each<[string, HaStatus, string | null, string | null]>([
    ['off', offStatus, null, null],
    ['off for others', { ...offStatus, superAdmin: false }, null, 'remoteStr.haPermission'],
    ['incoming for others', { ...incomingStatus, superAdmin: false }, null, 'remoteStr.haPermission'],
    ['pending', pendingStatus, null, null],
    ['confirmed', confirmedStatus, 'remoteStr.haEnabling', null],
    ['enabling', enablingStatus, 'remoteStr.haEnabling', 'remoteStr.haFirstCert'],
    ['enabled for others', { ...enabledStatus, superAdmin: false }, null, null],
  ])('progress and note: %s', (_phase, status, progress, note) => {
    const view = haView(status)
    expect([view.progress, view.note]).toEqual([progress && { key: progress }, note && { key: note }])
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
      sync: { state: 'same', key: 'remoteStr.haSyncDone', mailKey: null },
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
    expect(sync(null, false)).toEqual({ state, key, mailKey: null })
    expect(sync('原因', true)).toEqual({ state, key, mailKey: 'remoteStr.haSmtpPending' })
  })
  it.each<[HaSync['state'], string | null, string[][]]>([
    ['same', null, []],
    // 每次套用都會出現而且很短，不加橫幅
    ['syncing', null, []],
    ['unknown', null, []],
    // 後端的原因已經是整句
    ['retrying', '重新載入失敗，系統會自動重試', [['warning', '重新載入失敗，系統會自動重試']]],
    ['retrying', null, []],
    ['paused', '兩台版本不同', [['warning', '兩台版本不同']]],
    ['pendingApply', '有未套用的修改', [['info', 'remoteStr.haSyncPendingApply']]],
  ])('sync state %s with reason %s', (state, reason, expected) => {
    const sync = { state, reason, mailPending: false }
    expect(notices({ ...enabledStatus, sync })).toEqual(expected)
    // 雙持有與連不到各自只有自己的警告
    expect(notices({ ...dualStatus, sync })).toEqual([['error', 'remoteStr.haDual']])
    expect(notices({ ...standbyDownStatus, sync })).toEqual([['warning', 'remoteStr.haStandbyDown']])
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
