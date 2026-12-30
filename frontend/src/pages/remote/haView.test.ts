import { describe, expect, it } from 'vitest'
import { haView } from './haView'
import type { HaStatus } from './types'

/** 主機、VIP 在主機、備機正常、設定一致；各案例只改自己要測的欄位 */
const base: HaStatus = {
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

describe('haView visibility and mode', () => {
  it('shows a healthy primary without hints or warnings', () => {
    expect(haView(base)).toEqual({
      show: true, mode: 'primary', holderKey: 'remoteStr.haPrimary', configKey: 'remoteStr.haMatch', hintKeys: [], warningKeys: [],
    })
  })

  it('hides everything when not enabled', () => {
    expect(haView(disabled)).toMatchObject({ show: false, hintKeys: [], warningKeys: [] })
  })

  it('stays hidden right after disabling a pair that was different', () => {
    expect(haView(disabled, { ...base, configSame: 'different' }, true)).toMatchObject({ show: false, hintKeys: [], warningKeys: [] })
  })

  it.each<Case>([
    ['healthy', {}],
    ['holding the VIP', { state: 'MASTER', vipHere: true }],
    ['host report expired', { hostFresh: false }],
    ['changes waiting', { applyPending: ['http'], changed: ['http'], localChanged: true }],
    ['certificate flags set', { certPushPending: true, firstCertPending: true }],
  ])('standby shows local information only: %s', (_name, change) => {
    // toEqual 也會擋下 holderKey、configKey：有值就不相等
    expect(haView({ ...backup, ...change }, { ...base, configSame: 'different' }, true))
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
    const view = haView({ ...base, ...change })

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
    const view = haView({ ...base, ...change })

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
    const view = haView(base, prev)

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
    const view = haView(different, prev)

    expect(view.configKey).toBe('remoteStr.haDifferent')
    expect(view.hintKeys).toEqual(hintKeys)
  })

  it('certificate still waiting keeps the waiting hint', () => {
    expect(haView(certWaiting, certWaiting, true).hintKeys).toEqual(['remoteStr.haCertPending'])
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
    expect(haView(status, prev, true).hintKeys).toEqual(hintKeys)
  })
})
