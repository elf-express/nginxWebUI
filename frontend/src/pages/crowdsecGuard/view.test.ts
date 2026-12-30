import { describe, expect, it } from 'vitest'
import {
  ambiguousSiteText,
  blockedByKey,
  createLatest,
  crowdsecErrorKey,
  geoSiteKeys,
  formatMinute,
  formatTime,
  ipHash,
  layerColor,
  layerStateKey,
  parseHash,
  reasonKeysOf,
  retentionValid,
  rulesHash,
  shouldLookup,
  sourceKeyOf,
  TABS,
  targetResultMessage,
  uniqueIps,
  verdictType,
  wafActionColor,
  wafActionKey,
  wafCategoryKey,
  wafErrorKey,
  wafHintHelpKey,
  wafHintKey,
  wafRuleLabel,
  wafStatusNotices,
  wafSyncMessage,
  whitelistMessage,
  type Outcome,
} from './view'
import type { TargetApplied, WafStatus, WhitelistOutcome } from './api'

// 測試用的翻譯：key 加參數，方便斷言用到哪一句
const tr = (key: string, ...args: (string | number)[]) => (args.length ? `${key}(${args.join(',')})` : key)

function outcome(patch: Partial<WhitelistOutcome> = {}): WhitelistOutcome {
  return { denyAllow: 'added', crowdsec: 'ok', deleted: 2, rangesKept: 0, allowExact: true, ...patch }
}

describe('parseHash', () => {
  it('分頁與 IP', () => {
    expect(parseHash('#ip=203.0.113.5')).toEqual({ tab: 'ip', ip: '203.0.113.5', rule: '' })
    expect(parseHash('#waf')).toEqual({ tab: 'waf', ip: '', rule: '' })
    expect(parseHash('#bans')).toEqual({ tab: 'bans', ip: '', rule: '' })
    expect(parseHash('#conn')).toEqual({ tab: 'conn', ip: '', rule: '' })
    expect(parseHash('')).toEqual({ tab: 'ip', ip: '', rule: '' })
    expect(parseHash('#unknown')).toEqual({ tab: 'ip', ip: '', rule: '' })
    expect(parseHash('#ip=2001%3Adb8%3A%3A1')).toEqual({ tab: 'ip', ip: '2001:db8::1', rule: '' })
  })
  it('壞掉的百分比編碼當作沒有值，不丟例外', () => {
    expect(parseHash('#ip=%')).toEqual({ tab: 'ip', ip: '', rule: '' })
    expect(parseHash('#ip=203.0.113.5%E0%A4%A')).toEqual({ tab: 'ip', ip: '', rule: '' })
    expect(parseHash('#rules=%zz')).toEqual({ tab: 'rules', ip: '', rule: '' })
  })
  it('WAF 規則分頁與規則編號', () => {
    expect(TABS).toEqual(['ip', 'bans', 'waf', 'rules', 'conn'])
    expect(parseHash('#rules=942100')).toEqual({ tab: 'rules', ip: '', rule: '942100' })
    expect(parseHash('#rules=crowdsecurity%2Fvpatch-env-access').rule).toBe('crowdsecurity/vpatch-env-access')
    expect(parseHash('#rules')).toEqual({ tab: 'rules', ip: '', rule: '' })
  })
})

describe('IP 查詢分頁何時要發查詢', () => {
  it('IP 變了才查；其他分頁的「查這個 IP」即使是同一個 IP 也要重查', () => {
    expect(shouldLookup('203.0.113.5', '', false)).toBe(true)
    expect(shouldLookup('203.0.113.5', '203.0.113.9', false)).toBe(true)
    expect(shouldLookup('203.0.113.5', '203.0.113.5', false)).toBe(false)
    expect(shouldLookup('203.0.113.5', '203.0.113.5', true)).toBe(true)
    expect(shouldLookup('', '203.0.113.5', true)).toBe(false)
  })
})

describe('IP 查詢的網址 hash', () => {
  it('#ip=<encodeURIComponent(ip)>，與 parseHash 互為反向', () => {
    expect(ipHash('203.0.113.5')).toBe('#ip=203.0.113.5')
    expect(ipHash('2001:db8::1')).toBe('#ip=2001%3Adb8%3A%3A1')
    expect(parseHash(ipHash('2001:db8::1'))).toEqual({ tab: 'ip', ip: '2001:db8::1', rule: '' })
    expect(ipHash('')).toBe('#ip')
  })
})

describe('WAF 規則分頁的網址 hash', () => {
  it('#rules=<encodeURIComponent(規則)>，沒有規則時只有分頁', () => {
    expect(rulesHash('a/b')).toBe('#rules=a%2Fb')
    expect(rulesHash('')).toBe('#rules')
    expect(parseHash(rulesHash('crowdsecurity/vpatch-env-access')).rule).toBe('crowdsecurity/vpatch-env-access')
  })
})

describe('狀態碼對應原因', () => {
  it('444、403、503', () => {
    expect(reasonKeysOf({ 444: 2, 403: 1 })).toEqual(['crowdsecGuardStr.reason444', 'crowdsecGuardStr.reason403'])
    expect(reasonKeysOf({ 503: 1 })).toEqual(['crowdsecGuardStr.reason503'])
  })
})

describe('封鎖來源', () => {
  it('ASN 推送、WAF、手動、行為偵測', () => {
    expect(sourceKeyOf({ origin: 'cscli', scenario: 'nginxwebui:as-ban:AS4134' })).toBe('crowdsecGuardStr.sourceAsn')
    expect(sourceKeyOf({ origin: 'crowdsec', scenario: 'crowdsecurity/appsec-vpatch' })).toBe('crowdsecGuardStr.sourceWaf')
    expect(sourceKeyOf({ origin: 'crowdsec', scenario: 'crowdsecurity/crowdsec-appsec-outofband' })).toBe('crowdsecGuardStr.sourceWaf')
    expect(sourceKeyOf({ origin: 'cscli', scenario: 'nginxwebui:manual' })).toBe('crowdsecGuardStr.sourceManual')
    expect(sourceKeyOf({ origin: 'cscli', scenario: "manual 'ban' from 'localhost'" })).toBe('crowdsecGuardStr.sourceManual')
    expect(sourceKeyOf({ origin: 'crowdsec', scenario: 'crowdsecurity/http-probing' })).toBe('crowdsecGuardStr.sourceBehavior')
    expect(sourceKeyOf({ origin: 'CAPI', scenario: 'http:scan' })).toBe('crowdsecGuardStr.sourceCommunity')
  })
  it('sourceKeyOf marks waf auto-ban', () => {
    expect(sourceKeyOf({ origin: 'cscli', scenario: 'nginxwebui:waf-auto-ban' })).toBe('crowdsecGuardStr.wafAutoBanSource')
  })
  it('sourceKeyOf keeps existing order', () => {
    expect(sourceKeyOf({ origin: 'cscli', scenario: 'nginxwebui:as-ban:123' })).toBe('crowdsecGuardStr.sourceAsn')
    expect(sourceKeyOf({ origin: 'cscli', scenario: 'nginxwebui:manual:appsec' })).toBe('crowdsecGuardStr.sourceWaf')
    expect(sourceKeyOf({ origin: 'cscli', scenario: 'nginxwebui:manual' })).toBe('crowdsecGuardStr.sourceManual')
    expect(sourceKeyOf({ origin: 'cscli', scenario: 'nginxwebui:waf-auto-ban:x' })).toBe('crowdsecGuardStr.sourceManual')
    expect(sourceKeyOf({ origin: 'CAPI', scenario: 'nginxwebui:waf-auto-ban' })).toBe('crowdsecGuardStr.sourceCommunity')
  })
})

describe('層狀態文字', () => {
  it('每層每種狀態都有 key', () => {
    expect(layerStateKey('allowlist', 'match')).toBe('crowdsecGuardStr.allowlistMatch')
    expect(layerStateKey('geo', 'blocked')).toBe('crowdsecGuardStr.geoBlocked')
    expect(layerStateKey('geo', 'unknown')).toBe('crowdsecGuardStr.geoUnknown')
    expect(layerStateKey('denylist', 'skipped')).toBe('crowdsecGuardStr.skipped')
    expect(layerStateKey('crowdsec', 'unavailable')).toBe('crowdsecGuardStr.crowdsecUnavailable')
    expect(layerStateKey('crowdsec', 'notEnforced')).toBe('crowdsecGuardStr.crowdsecNotEnforced')
  })
  it('層狀態的標籤顏色：有封鎖紀錄但 nginx 不會擋是警告色', () => {
    expect(layerColor('crowdsec', 'notEnforced')).toBe('warning')
    expect(layerColor('crowdsec', 'blocked')).toBe('error')
    expect(layerColor('crowdsec', 'unavailable')).toBe('warning')
    expect(layerColor('crowdsec', 'none')).toBe('default')
    expect(layerColor('geo', 'unknown')).toBe('warning')
    expect(layerColor('denylist', 'match')).toBe('error')
    expect(layerColor('allowlist', 'match')).toBe('success')
    expect(layerColor('geo', 'skipped')).toBe('default')
    expect(layerColor('geo', 'allowed')).toBe('default')
  })
  it('結論', () => {
    expect(blockedByKey('none')).toBe('crowdsecGuardStr.verdictNone')
    expect(blockedByKey('allowlist')).toBe('crowdsecGuardStr.verdictAllowlist')
    expect(blockedByKey('crowdsec')).toBe('crowdsecGuardStr.verdictCrowdsec')
    expect(blockedByKey('undetermined')).toBe('crowdsecGuardStr.verdictUndetermined')
  })
  it('總結的提示樣式：沒被擋與白名單是綠色，無法完整判斷是警告，被擋是紅色', () => {
    expect(verdictType('none')).toBe('success')
    expect(verdictType('allowlist')).toBe('success')
    expect(verdictType('undetermined')).toBe('warning')
    expect(verdictType('geo')).toBe('error')
    expect(verdictType('denylist')).toBe('error')
    expect(verdictType('crowdsec')).toBe('error')
  })
})

describe('加入白名單的結果訊息', () => {
  it('新增＋CrowdSec 刪除成功：成功樣式，列出刪除筆數與要套用設定', () => {
    expect(whitelistMessage(outcome(), tr)).toEqual({
      type: 'success',
      text: 'crowdsecGuardStr.wlAdded crowdsecGuardStr.wlDeleted(2) crowdsecGuardStr.wlNeedApply',
    })
  })
  it('已在白名單內、有網段封鎖保留', () => {
    const m = whitelistMessage(outcome({ denyAllow: 'exists', deleted: 0, rangesKept: 3 }), tr)
    expect(m.type).toBe('success')
    expect(m.text).toBe('crowdsecGuardStr.wlExists crowdsecGuardStr.wlDeleted(0) crowdsecGuardStr.wlRangesKept(3) crowdsecGuardStr.wlNeedApply')
  })
  it('CrowdSec 未設定', () => {
    const m = whitelistMessage(outcome({ crowdsec: 'notConfigured', deleted: 0 }), tr)
    expect(m.type).toBe('success')
    expect(m.text).toBe('crowdsecGuardStr.wlAdded crowdsecGuardStr.wlCrowdsecNotConfigured crowdsecGuardStr.wlNeedApply')
  })
  it('CrowdSec 刪除失敗：一律帶「刪除失敗」的句子，已知原因放進句子裡，樣式是警告', () => {
    const m = whitelistMessage(outcome({ crowdsec: 'failed', deleted: 0, error: 'crowdsec_machine_unauthorized' }), tr)
    expect(m.type).toBe('warning')
    expect(m.text).toBe('crowdsecGuardStr.wlAdded crowdsecGuardStr.wlCrowdsecFailedReason(crowdsecStr.machineInvalid) crowdsecGuardStr.wlNeedApply')
    expect(whitelistMessage(outcome({ crowdsec: 'failed', deleted: 0, error: 'crowdsec_lapi_unavailable' }), tr).text).toContain(
      'crowdsecGuardStr.wlCrowdsecFailedReason(crowdsecStr.statusUnreachable)',
    )
    const generic = 'crowdsecGuardStr.wlAdded crowdsecGuardStr.wlCrowdsecFailed crowdsecGuardStr.wlNeedApply'
    expect(whitelistMessage(outcome({ crowdsec: 'failed', deleted: 0, error: 'crowdsec_error' }), tr).text).toBe(generic)
    expect(whitelistMessage(outcome({ crowdsec: 'failed', deleted: 0 }), tr).text).toBe(generic)
  })
  it('CrowdSec 刪到一半失敗：另外列出失敗前已刪除的筆數', () => {
    const m = whitelistMessage(outcome({ crowdsec: 'failed', deleted: 3, error: 'crowdsec_lapi_unavailable' }), tr)
    expect(m.type).toBe('warning')
    expect(m.text).toBe(
      'crowdsecGuardStr.wlAdded crowdsecGuardStr.wlCrowdsecFailedReason(crowdsecStr.statusUnreachable) crowdsecGuardStr.wlPartialDeleted(3) crowdsecGuardStr.wlNeedApply',
    )
  })
  it('黑名單有這個 IP 的精確行：警告樣式並列出名單名稱，名稱之間用語系的分隔符號', () => {
    const m = whitelistMessage(outcome({ denyConflicts: ['bad ips', 'other'] }), tr)
    expect(m.type).toBe('warning')
    expect(m.text).toBe(
      'crowdsecGuardStr.wlAdded crowdsecGuardStr.wlDeleted(2) crowdsecGuardStr.wlDenyConflict(bad ipscrowdsecGuardStr.listSeparatorother) crowdsecGuardStr.wlNeedApply',
    )
    const en = (key: string, ...args: (string | number)[]) => (key === 'crowdsecGuardStr.listSeparator' ? ', ' : tr(key, ...args))
    expect(whitelistMessage(outcome({ denyConflicts: ['bad ips', 'other'] }), en).text).toContain('wlDenyConflict(bad ips, other)')
  })
  it('IP 只被白名單網段涵蓋：提示黑名單也有這個 IP，但不說之後編輯黑名單會被擋', () => {
    const m = whitelistMessage(outcome({ denyAllow: 'exists', deleted: 0, denyConflicts: ['bad ips'], allowExact: false }), tr)
    expect(m.type).toBe('warning')
    expect(m.text).toContain('crowdsecGuardStr.wlDenyOverlap(bad ips)')
    expect(m.text).not.toContain('wlDenyConflict')
  })
  it('沒有 denyConflicts 欄位（後端省略空值）當作沒有衝突', () => {
    expect(whitelistMessage(outcome({ denyConflicts: null }), tr).type).toBe('success')
    expect(whitelistMessage(outcome({ denyConflicts: [] }), tr).text).not.toContain('wlDenyConflict')
  })
})

describe('CrowdSec 錯誤碼對應文案', () => {
  it('管理憑證無效、連不上、其他', () => {
    expect(crowdsecErrorKey('crowdsec_machine_unauthorized')).toBe('crowdsecStr.machineInvalid')
    expect(crowdsecErrorKey('crowdsec_lapi_unavailable')).toBe('crowdsecStr.statusUnreachable')
    expect(crowdsecErrorKey('crowdsec_error')).toBe('crowdsecGuardStr.wlCrowdsecFailed')
    expect(crowdsecErrorKey(undefined)).toBe('crowdsecGuardStr.wlCrowdsecFailed')
    expect(crowdsecErrorKey(null)).toBe('crowdsecGuardStr.wlCrowdsecFailed')
  })
})

/** 可以從外部決定何時成功或失敗的 Promise，用來模擬回應先後順序 */
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('只採用最後一次請求的結果', () => {
  it('較早發出、較晚回來的成功回應不覆蓋新結果', async () => {
    const latest = createLatest()
    const applied: Outcome<string>[] = []
    const first = deferred<string>()
    const second = deferred<string>()
    const p1 = latest(() => first.promise, (o) => applied.push(o))
    const p2 = latest(() => second.promise, (o) => applied.push(o))
    second.resolve('new')
    expect(await p2).toBe(true)
    first.resolve('old')
    expect(await p1).toBe(false)
    expect(applied).toEqual([{ ok: true, value: 'new' }])
  })

  it('新請求失敗時，較晚回來的舊成功回應也不覆蓋', async () => {
    const latest = createLatest()
    const applied: Outcome<string>[] = []
    const first = deferred<string>()
    const second = deferred<string>()
    const p1 = latest(() => first.promise, (o) => applied.push(o))
    const p2 = latest(() => second.promise, (o) => applied.push(o))
    const boom = new Error('boom')
    second.reject(boom)
    await p2
    first.resolve('old')
    await p1
    expect(applied).toEqual([{ ok: false, error: boom }])
  })

  it('較早請求的失敗晚到時也丟棄', async () => {
    const latest = createLatest()
    const applied: Outcome<string>[] = []
    const first = deferred<string>()
    const second = deferred<string>()
    const p1 = latest(() => first.promise, (o) => applied.push(o))
    const p2 = latest(() => second.promise, (o) => applied.push(o))
    second.resolve('new')
    await p2
    first.reject(new Error('late'))
    expect(await p1).toBe(false)
    expect(applied).toEqual([{ ok: true, value: 'new' }])
  })

  it('依序完成的請求各自採用；請求本身同步丟例外也當成失敗', async () => {
    const latest = createLatest()
    const applied: Outcome<number>[] = []
    await latest(() => Promise.resolve(1), (o) => applied.push(o))
    await latest(() => Promise.resolve(2), (o) => applied.push(o))
    const err = new Error('sync')
    await latest<number>(
      () => {
        throw err
      },
      (o) => applied.push(o),
    )
    expect(applied).toEqual([
      { ok: true, value: 1 },
      { ok: true, value: 2 },
      { ok: false, error: err },
    ])
  })

  it('不同元件各自建立，互不影響', async () => {
    const a = createLatest()
    const b = createLatest()
    const applied: string[] = []
    const pa = a(() => Promise.resolve('a'), (o) => o.ok && applied.push(o.value))
    const pb = b(() => Promise.resolve('b'), (o) => o.ok && applied.push(o.value))
    await Promise.all([pa, pb])
    expect(applied.sort()).toEqual(['a', 'b'])
  })
})

describe('最近被擋下的 IP：分不出站台的行', () => {
  const base = { ip: '203.0.113.5', host: 'a.example.com', count: 1, lastTime: 1, statuses: {} }
  it('有多個候選站台：列出候選站台名稱', () => {
    expect(ambiguousSiteText({ ...base, ambiguous: true, candidates: ['a.example.com (80)', 'a.example.com (8080)'] }, tr)).toBe(
      'crowdsecGuardStr.ambiguousSite(a.example.com (80)、a.example.com (8080))',
    )
  })
  it('只有一個候選或後端省略欄位：不顯示', () => {
    expect(ambiguousSiteText({ ...base, ambiguous: false }, tr)).toBe('')
    expect(ambiguousSiteText(base, tr)).toBe('')
    expect(ambiguousSiteText({ ...base, ambiguous: true, candidates: null }, tr)).toBe('')
  })
})

describe('國家層每個站台的說明文字', () => {
  it('沒有套用規則', () => {
    expect(geoSiteKeys({ scope: '1', source: 'none', hasCountries: false, blocked: false })).toEqual(['crowdsecGuardStr.geoSourceNone'])
  })
  it('規則沒有國家：不做國家封鎖', () => {
    expect(geoSiteKeys({ scope: '1', source: 'server', mode: 0, hasCountries: false, blocked: false })).toEqual([
      'crowdsecGuardStr.geoSourceServer',
      'crowdsecGuardStr.geoNoCountries',
    ])
  })
  it('套用規則：來源、模式、結果', () => {
    expect(geoSiteKeys({ scope: '1', source: 'global', mode: 0, hasCountries: true, blocked: true })).toEqual([
      'crowdsecGuardStr.geoSourceGlobal',
      'crowdsecGuardStr.geoModeAllow',
      'crowdsecGuardStr.geoBlocked',
    ])
    expect(geoSiteKeys({ scope: '1', source: 'server', mode: 1, hasCountries: true, blocked: false })).toEqual([
      'crowdsecGuardStr.geoSourceServer',
      'crowdsecGuardStr.geoModeDeny',
      'crowdsecGuardStr.geoAllowed',
    ])
  })
  it('GeoIP 資料庫不可用：後端省略 blocked，顯示查不到國家', () => {
    expect(geoSiteKeys({ scope: '1', source: 'global', mode: 0, hasCountries: true })).toEqual([
      'crowdsecGuardStr.geoSourceGlobal',
      'crowdsecGuardStr.geoModeAllow',
      'crowdsecGuardStr.geoUnknown',
    ])
  })
})

function wafStatus(patch: Partial<WafStatus> = {}): WafStatus {
  return { configured: true, retentionDays: 30, categories: [], ...patch }
}

describe('WAF 事件', () => {
  it('類別與結果的文案 key、結果顏色', () => {
    expect(wafCategoryKey('crs-sqli')).toBe('crowdsecGuardStr.wafCat_crs_sqli')
    expect(wafCategoryKey('vpatch')).toBe('crowdsecGuardStr.wafCat_vpatch')
    expect(wafActionKey('block')).toBe('crowdsecGuardStr.wafActionBlock')
    expect(wafActionKey('log')).toBe('crowdsecGuardStr.wafActionLog')
    expect(wafActionColor('block')).toBe('error')
    expect(wafActionColor('log')).toBe('default')
  })

  it('規則名稱：CRS 前面加 CRS，vpatch 去掉 crowdsecurity/', () => {
    expect(wafRuleLabel({ ruleName: '942100', ruleSource: 'crs' })).toBe('CRS 942100')
    expect(wafRuleLabel({ ruleName: 'crowdsecurity/vpatch-env-access', ruleSource: 'vpatch' })).toBe('vpatch-env-access')
  })

  it('保留天數只接受 1–365 的整數', () => {
    expect(retentionValid(1)).toBe(true)
    expect(retentionValid(365)).toBe(true)
    for (const bad of [0, 366, 7.5, null, undefined]) {
      expect(retentionValid(bad)).toBe(false)
    }
  })

  it('同步失敗的錯誤碼對應文案', () => {
    expect(wafErrorKey('crowdsec_machine_unauthorized')).toBe('crowdsecStr.machineInvalid')
    expect(wafErrorKey('crowdsec_lapi_unavailable')).toBe('crowdsecStr.statusUnreachable')
    expect(wafErrorKey('notConfigured.machine')).toBe('crowdsecGuardStr.wafNotConfigured')
    expect(wafErrorKey('crowdsec_error')).toBe('crowdsecGuardStr.wafSyncFailed')
    expect(wafErrorKey(null)).toBe('crowdsecGuardStr.wafSyncFailed')
  })

  it('立即同步的訊息', () => {
    expect(wafSyncMessage({ outcome: 'ok', added: 3 }, tr)).toEqual({ type: 'success', text: 'crowdsecGuardStr.wafSynced(3)' })
    expect(wafSyncMessage({ outcome: 'busy', added: 0 }, tr)).toEqual({ type: 'warning', text: 'crowdsecGuardStr.wafSyncBusy' })
    expect(wafSyncMessage({ outcome: 'notConfigured', added: 0 }, tr).text).toBe('crowdsecGuardStr.wafNotConfigured')
    expect(wafSyncMessage({ outcome: 'failed', added: 0, error: 'crowdsec_lapi_unavailable' }, tr).text).toBe(
      'crowdsecStr.statusUnreachable',
    )
  })

  it('狀態提示：沒有 machine 憑證、上次同步失敗、缺口', () => {
    expect(wafStatusNotices(wafStatus(), tr)).toEqual([])
    const notConfigured = wafStatusNotices(wafStatus({ configured: false, lastError: 'crowdsec_error' }), tr)
    expect(notConfigured.map((n) => n.key)).toEqual(['notConfigured'])
    const failed = wafStatusNotices(wafStatus({ lastError: 'crowdsec_machine_unauthorized', lastErrorAt: 1 }), tr)
    expect(failed.map((n) => [n.key, n.type])).toEqual([['error', 'error']])
    expect(failed[0].text).toContain('crowdsecStr.machineInvalid')
    const gap = wafStatusNotices(wafStatus({ gapFrom: 1, gapTo: 2 }), tr)
    expect(gap.map((n) => [n.key, n.kind, n.type])).toEqual([['gap-1', 'gap', 'warning']])
    expect(gap[0].text.startsWith('crowdsecGuardStr.wafGap(')).toBe(true)
  })
})

describe('wafStatusNotices 缺口與上次失敗', () => {
  const g1 = { from: 1_700_000_000_000, to: 1_700_000_600_000 }
  const g2 = { from: 1_700_003_600_000, to: 1_700_004_200_000 }
  const gapsOf = (s: WafStatus) => wafStatusNotices(s, tr).filter((n) => n.type === 'warning')
  const textOf = (g: { from: number; to: number }) => `crowdsecGuardStr.wafGap(${formatTime(g.from)},${formatTime(g.to)})`

  it('one gap notice per segment', () => {
    const list = gapsOf(wafStatus({ gaps: [g1, g2] }))
    expect(list.map((n) => [n.key, n.type])).toEqual([
      [`gap-${g1.from}`, 'warning'],
      [`gap-${g2.from}`, 'warning'],
    ])
    expect(list.map((n) => n.text)).toEqual([textOf(g1), textOf(g2)])
  })

  it('gaps wins over legacy fields', () => {
    const list = gapsOf(wafStatus({ gaps: [g1, g2], gapFrom: g2.from, gapTo: g2.to }))
    expect(list.map((n) => n.text)).toEqual([textOf(g1), textOf(g2)])
  })

  it('empty gaps means no gap notice', () => {
    expect(gapsOf(wafStatus({ gaps: [], gapFrom: g2.from, gapTo: g2.to }))).toEqual([])
  })

  it('legacy fields when gaps missing', () => {
    const list = gapsOf(wafStatus({ gapFrom: g2.from, gapTo: g2.to }))
    expect(list.map((n) => [n.key, n.text])).toEqual([[`gap-${g2.from}`, textOf(g2)]])
  })

  it('lapi unavailable reason text', () => {
    const unreachable = wafStatusNotices(wafStatus({ lastError: 'crowdsec_lapi_unavailable', lastErrorAt: 1 }), tr)
    expect(unreachable.map((n) => n.kind)).toEqual(['error'])
    expect(unreachable[0].text).toContain('crowdsecStr.statusUnreachable')
    const failed = wafStatusNotices(wafStatus({ lastError: 'crowdsec_error', lastErrorAt: 1 }), tr)
    expect(failed[0].text).toContain('crowdsecGuardStr.wafSyncFailed')
    const notConfigured = wafStatusNotices(wafStatus({ configured: false, lastError: 'crowdsec_lapi_unavailable' }), tr)
    expect(notConfigured.map((n) => n.kind)).toEqual(['notConfigured'])
  })
})

describe('WAF 事件的時間與處理提示', () => {
  it('formats to the minute without rounding', () => {
    // 用本地時間建構，結果不受執行環境的時區影響
    expect(formatMinute(new Date(2026, 0, 2, 23, 59, 59).getTime())).toBe('2026-01-02 23:59')
    expect(formatMinute(new Date(2026, 10, 12, 3, 4, 0).getTime())).toBe('2026-11-12 03:04')
  })

  it.each([null, undefined, 0])('shows a dash for an empty time (%s)', (ms) => {
    expect(formatMinute(ms)).toBe('—')
  })

  it.each([
    ['suggestBan', 'crowdsecGuardStr.wafSuggestBan', 'crowdsecGuardStr.wafSuggestBanHint'],
    ['falsePositive', 'crowdsecGuardStr.wafFalsePositive', 'crowdsecGuardStr.wafFalsePositiveHint'],
    ['alreadyBanned', 'crowdsecGuardStr.wafAlreadyBanned', 'crowdsecGuardStr.wafAlreadyBannedHint'],
    ['noAction', 'crowdsecGuardStr.wafNoAction', 'crowdsecGuardStr.wafNoActionHint'],
    ['logged', 'crowdsecGuardStr.wafLogged', 'crowdsecGuardStr.wafLoggedHint'],
  ])('maps each hint code to its keys (%s)', (code, label, help) => {
    expect(wafHintKey(code)).toBe(label)
    expect(wafHintHelpKey(code)).toBe(help)
  })
})

describe('WAF 事件的批次封鎖與放行', () => {
  const done = (value: string, patch: Partial<TargetApplied['done'][number]> = {}) => ({ value, skipped: false, allowExact: true, ...patch })
  const failed = (value: string) => ({ value, msg: 'CrowdSec' })

  it('uniqueIps keeps first order and drops duplicates', () => {
    expect(uniqueIps(['a', 'b', 'a'])).toEqual(['a', 'b'])
    expect(uniqueIps(['b', 'a', 'b', 'c'])).toEqual(['b', 'a', 'c'])
    expect(uniqueIps([])).toEqual([])
  })

  it('targetResultMessage reports all, partial and none', () => {
    const need = 'crowdsecGuardStr.wlNeedApply'
    // 封鎖：只有結果句，不提白名單
    expect(targetResultMessage({ done: [done('a'), done('b', { skipped: true })], failed: [] }, 'ban', tr)).toEqual({
      type: 'success',
      text: 'crowdsecGuardStr.wafAppliedTargets(2)',
    })
    expect(targetResultMessage({ done: [done('a'), done('b')], failed: [failed('c')] }, 'ban', tr)).toEqual({
      type: 'error',
      text: 'crowdsecGuardStr.wafApplyPartial(2,1)',
    })
    expect(targetResultMessage({ done: [], failed: [failed('a')] }, 'ban', tr)).toEqual({ type: 'error', text: 'crowdsecGuardStr.wafApplyError' })
    expect(targetResultMessage({ done: [], failed: [] }, 'ban', tr)).toEqual({ type: 'error', text: 'crowdsecGuardStr.wafApplyError' })

    // 放行：有成功的項目時最後一句是「要套用設定」，全失敗時沒有
    expect(targetResultMessage({ done: [done('a'), done('b')], failed: [] }, 'allow', tr)).toEqual({
      type: 'success',
      text: `crowdsecGuardStr.wafAppliedTargets(2) ${need}`,
    })
    expect(targetResultMessage({ done: [done('a')], failed: [failed('b')] }, 'allow', tr)).toEqual({
      type: 'error',
      text: `crowdsecGuardStr.wafApplyPartial(1,1) ${need}`,
    })
    expect(targetResultMessage({ done: [], failed: [failed('a')] }, 'allow', tr)).toEqual({ type: 'error', text: 'crowdsecGuardStr.wafApplyError' })

    // 放行的黑名單衝突：名單合併去重，精確行與只被網段涵蓋的各一句，樣式是警告
    const conflicts: TargetApplied = {
      done: [
        done('a', { denyConflicts: ['x', 'y'] }),
        done('b', { denyConflicts: ['y'] }),
        done('c', { denyConflicts: ['z'], allowExact: false }),
        done('d', { denyConflicts: ['z'], allowExact: false }),
        done('e', { denyConflicts: null }),
      ],
      failed: [],
    }
    expect(targetResultMessage(conflicts, 'allow', tr)).toEqual({
      type: 'warning',
      text: `crowdsecGuardStr.wafAppliedTargets(5) crowdsecGuardStr.wlDenyConflict(xcrowdsecGuardStr.listSeparatory) crowdsecGuardStr.wlDenyOverlap(z) ${need}`,
    })
    // 部分失敗又有衝突：仍是錯誤樣式
    expect(targetResultMessage({ done: [done('a', { denyConflicts: ['x'] })], failed: [failed('b')] }, 'allow', tr)).toEqual({
      type: 'error',
      text: `crowdsecGuardStr.wafApplyPartial(1,1) crowdsecGuardStr.wlDenyConflict(x) ${need}`,
    })
  })
})
