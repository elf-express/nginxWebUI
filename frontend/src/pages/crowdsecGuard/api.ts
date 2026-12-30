import { ApiError, get, getJson, post, postRaw, type JsonResult } from '../../shared/http'
import type { WafWebhookForm, WafWebhookTestParams } from './wafWebhook'

const BASE = '/adminPage/crowdsecGuard'

// 後端序列化會省略值為 null 的欄位，所以可能為 null 的欄位一律可選，判斷用 == null 或 ??

/** 國家層一個啟用的 HTTP 站台：scope 是站台 id，source 是實際套用的規則來源 */
export interface GeoSite {
  scope: string
  source: 'server' | 'global' | 'none'
  mode?: number | null
  hasCountries: boolean
  /** GeoIP 資料庫不可用、判斷不了時省略 */
  blocked?: boolean | null
}

export interface Layer {
  layer: 'allowlist' | 'geo' | 'denylist' | 'crowdsec'
  state: string
  lists: string[]
  details: GeoSite[]
  decisions: Decision[]
  reason?: string | null
}

export interface Decision {
  id: number
  type: string
  scope: string
  value: string
  origin: string
  scenario: string
  duration: string
  createdAt?: number | null
  /** 位置推算出的國家（大寫代碼）；Range／AS 或查不到時為 `null`（鍵一定存在） */
  country?: string | null
}

export interface LookupResult {
  result: {
    ip: string
    country?: string | null
    asn?: { number: number; org: string } | null
    layers: Layer[]
    blockedBy: string
  }
  serverNames: Record<string, string>
  /** 這個 IP 最近的 WAF 事件（最多 10 筆，新到舊） */
  wafEvents?: WafEvent[] | null
  /** 讀 WAF 事件失敗（wafEvents 為空）；舊版回應沒有這個欄位 */
  wafEventsFailed?: boolean
}

export interface BlockedRow {
  ip: string
  host?: string | null
  count: number
  lastTime: number
  statuses: Record<string, number>
  country?: string | null
  /** host 在同一優先層級有多個候選站台（例如不同埠的同名站台），分不出是哪一個 */
  ambiguous?: boolean
  /** 候選站台名稱；不是 ambiguous 時後端省略 */
  candidates?: string[] | null
}

export interface BlockedResult {
  rows: BlockedRow[]
  hostSupported: boolean
  coverFrom?: number | null
  coverTo?: number | null
  truncated: boolean
  /** access log 存在且讀得到；false 時 rows 為空 */
  readable: boolean
  /** 彙總結果超過 maxRows，rows 只有次數最多的 maxRows 列 */
  rowsTruncated: boolean
  maxRows: number
}

export interface BansPage {
  records: Decision[]
  count: number
  createdAvailable: boolean
}

export interface WhitelistOutcome {
  denyAllow: 'added' | 'exists'
  crowdsec: 'ok' | 'notConfigured' | 'failed'
  deleted: number
  rangesKept: number
  error?: string | null
  /** 有一行剛好是這個 IP 的黑名單名稱；沒有時後端省略 */
  denyConflicts?: string[] | null
  /** 白名單有一行剛好是這個 IP；false 表示只被白名單網段涵蓋，之後編輯 denyConflicts 的黑名單不會被擋 */
  allowExact: boolean
}

export const lookupIp = (ip: string) => get<LookupResult>(`${BASE}/ipLookup`, { ip })
export const fetchServers = () => get<{ id: string; name: string }[]>(`${BASE}/servers`)
/** 只列啟用的 HTTP 站台（「最近被擋下的 IP」的站台篩選） */
export const fetchActiveHttpServers = () => get<{ id: string; name: string }[]>(`${BASE}/servers`, { activeHttp: 'true' })
export const fetchBlocked = (serverId: string, minutes: number) => get<BlockedResult>(`${BASE}/blocked`, { serverId, minutes })
export const fetchBans = (scope: 'local' | 'community', q: string, page: number, limit: number) =>
  get<BansPage>(`${BASE}/bans`, { scope, q, page, limit })
export const banIp = (ip: string, duration: string, reason: string) => post(`${BASE}/ban`, { ip, duration, reason })
export const unban = (decisionId: number) => post(`${BASE}/unban`, { decisionId })
export const whitelistIp = (ip: string) => post<WhitelistOutcome>(`${BASE}/whitelist`, { ip })

export type TargetAction = 'ban' | 'allow'

/** 批次封鎖或放行的預覽：只列會變更的項目 */
export interface TargetPreview {
  items: { value: string; kind: 'ip' | 'range' }[]
  ips: number
  ranges: number
  /** 第一個無效行的行號（從 1 起算）；都有效時後端省略 */
  invalidLine?: number | null
}

export interface TargetApplied {
  done: {
    value: string
    /** 執行前已不需變更，沒有動作也沒有操作紀錄 */
    skipped: boolean
    /** 有一行剛好是這個項目的黑名單名稱；沒有時後端省略 */
    denyConflicts?: string[] | null
    /** 與 WhitelistOutcome.allowExact 相同 */
    allowExact: boolean
  }[]
  failed: { value: string; msg: string }[]
}

/** targets 一行一個 IP 或網段 */
export const previewTargets = (action: TargetAction, targets: string) => post<TargetPreview>(`${BASE}/targets/preview`, { action, targets })
export const applyTargets = (action: TargetAction, targets: string, duration: string, reason: string) =>
  post<TargetApplied>(`${BASE}/targets/apply`, { action, targets, duration, reason })

export interface WafEventRule {
  ruleName: string
  ruleSource: 'vpatch' | 'crs' | string
  category: string
  message?: string | null
  /** vpatch 規則的產品名稱；舊版回應沒有這個欄位 */
  product?: string | null
  /** vpatch 規則的 CVE 編號；舊版回應沒有這個欄位 */
  cves?: string[]
}

export interface WafEvent {
  id: string
  eventTime: number
  ip: string
  country?: string | null
  host?: string | null
  method?: string | null
  uri?: string | null
  userAgent?: string | null
  ruleSource: string
  action: 'block' | 'log' | string
  message?: string | null
  rules: WafEventRule[]
  /** 處理提示代碼，依後端給的順序顯示；舊版回應沒有這個欄位 */
  hints?: string[]
}

export interface WafPage {
  records: WafEvent[]
  count: number
  /** false 表示處理提示算不出來；舊版回應沒有這個欄位，一樣當作無法判斷 */
  hintsKnown?: boolean
  /** false 表示讀不到封鎖名單；舊版回應沒有這個欄位時視同 true */
  banStatusKnown?: boolean
}

export interface WafStatus {
  configured: boolean
  retentionDays: number
  lastSyncAt?: number | null
  syncedUntil?: number | null
  lastError?: string | null
  lastErrorAt?: number | null
  /** CrowdSec 已清掉、可能漏抄的期間；沒有缺口時省略 */
  gapFrom?: number | null
  gapTo?: number | null
  /** 保留期內的所有缺口，由舊到新；舊版回應沒有這個欄位 */
  gaps?: { from: number; to: number }[] | null
  categories: string[]
}

export interface WafSyncResult {
  outcome: 'ok' | 'notConfigured' | 'busy' | 'failed'
  added: number
  error?: string | null
}

/** days 為 0 表示保留期內全部 */
export type WafQuery = {
  serverId: string
  category: string
  action: string
  ip: string
  days: number
  page: number
  limit: number
}

const WAF = `${BASE}/waf`
export const fetchWafEvents = (q: WafQuery) => get<WafPage>(`${WAF}/events`, q)
export const fetchWafStatus = () => get<WafStatus>(`${WAF}/status`)
export const syncWaf = () => post<WafSyncResult>(`${WAF}/sync`)
export const saveWafRetention = (days: number) => post(`${WAF}/retention`, { days })

/** 依 WAF 事件自動封鎖的設定；`saved` 為 false 表示從沒存過，`available` 為 false 表示缺 CrowdSec 憑證、不能設定 */
export interface AutoBanSettings {
  enabled: boolean
  windowMinutes: number
  threshold: number
  hours: number
  saved: boolean
  available: boolean
}

export const fetchAutoBan = () => get<AutoBanSettings>(`${WAF}/autoBan`)
export const saveAutoBan = (s: Pick<AutoBanSettings, 'enabled' | 'windowMinutes' | 'threshold' | 'hours'>) =>
  post(`${WAF}/autoBanSave`, { enabled: String(s.enabled), windowMinutes: s.windowMinutes, threshold: s.threshold, hours: s.hours })

export type WafSource = 'vpatch' | 'crs'

/** WAF 規則分頁的一條規則 */
export interface WafRule {
  key: string
  source: WafSource
  category: string
  label: string
  description: string
  cves: string[]
  hits: number
  /** 有效處理方式 */
  action: string
  /** 存的設定；單條是 inherit 或沒存時省略 */
  setting?: string | null
  excludedServerIds: string[]
}

export interface WafCategory {
  key: string
  source: WafSource
  ruleCount: number
  hits: number
  action: string
  setting?: string | null
  excludedServerIds: string[]
}

/** 規則調整的套用狀態；timeout 只在前端使用：輪詢逾時仍是 pending */
export interface WafApplyStatus {
  state: 'none' | 'pending' | 'ok' | 'failed' | 'timeout'
  requestId?: string | null
  message?: string | null
  at?: string | null
}

export interface WafRules {
  available: boolean
  generatedAt?: string | null
  crowdsec?: string | null
  rules: WafRule[]
  categories: WafCategory[]
  skippedNames: Record<string, string[]>
  last: WafApplyStatus
  /** 資料庫設定產生的 YAML 與 CrowdSec 目前生效的設定一致；沒有規則目錄時不帶 */
  inSync?: boolean
}

const WAF_RULES = `${BASE}/wafRules`
export const fetchWafRules = () => get<WafRules>(`${WAF_RULES}/list`)
export const applyWaf = (changes: string) => post<{ requestId: string }>(`${WAF_RULES}/apply`, { changes })
export const fetchWafApplyStatus = (requestId: string) => get<WafApplyStatus>(`${WAF_RULES}/status`, { requestId })

/** Webhook 通知的設定與最近一次正式傳送失敗；lastFailure 是原因碼，只有 http 帶 httpStatus */
export interface WafWebhookSettings {
  enabled: boolean
  url?: string | null
  windowMinutes?: number | null
  threshold?: number | null
  lastFailureAt?: number | null
  lastFailure?: string | null
  httpStatus?: number | null
}

export interface WafWebhookTestResult {
  ok: boolean
  reason?: string
  httpStatus?: number
}

const WAF_WEBHOOK = `${BASE}/wafWebhook`

/** 非超管回 null（AppFilter 回 status "401"），畫面顯示設定不可用而不是讀取失敗 */
export async function fetchWafWebhook(): Promise<WafWebhookSettings | null> {
  const res = await getJson<JsonResult<WafWebhookSettings>>(`${WAF_WEBHOOK}/settings`)
  if (res.success) {
    return res.obj as WafWebhookSettings
  }
  if (res.status === '401') {
    return null
  }
  throw new ApiError(res.msg ?? '')
}

/** 照給的值送出，去空白由呼叫端做 */
export async function saveWafWebhook(form: WafWebhookForm): Promise<void> {
  const res = await postRaw<JsonResult<void>>(`${WAF_WEBHOOK}/save`, { ...form, enabled: String(form.enabled) })
  if (!res.success) {
    throw new ApiError(res.msg ?? '')
  }
}

/** 送不出去時 success 仍是 true、原因放在 obj；只有網址語法不合格是 success=false */
export async function testWafWebhook(params: WafWebhookTestParams): Promise<WafWebhookTestResult> {
  const res = await postRaw<JsonResult<WafWebhookTestResult>>(`${WAF_WEBHOOK}/test`, params)
  if (res.success) {
    return res.obj as WafWebhookTestResult
  }
  if (res.status === 'WAF_WEBHOOK_INVALID') {
    return { ok: false, reason: 'invalid' }
  }
  throw new ApiError(res.msg ?? '')
}
