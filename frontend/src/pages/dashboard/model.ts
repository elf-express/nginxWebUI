// 首頁儀表板（E-381）的資料型別與純函式；後端見 DashboardController／DashboardService

export type SectionStatus = 'complete' | 'partial' | 'unavailable'

/** 一個區段：status 是完整度，reason 是逗號分隔的固定代碼；unavailable 時不帶 data */
export interface Section<T> {
  status: SectionStatus
  reason: string
  observedFrom?: number | null
  observedTo?: number | null
  data?: T | null
}

export interface Bucket {
  at: number
  count: number
}

export interface Traffic {
  requests: number
  uniqueIps: number
  status4xx: number
  status5xx: number
  statuses: { code: number; count: number }[]
  buckets: Bucket[]
  countries: { code: string; count: number }[]
}

export interface Waf {
  blocks: number
  attackIps: number
  buckets: Bucket[]
  categories: { key: string; count: number }[]
  recent: { time: number; ip: string; country?: string | null }[]
  lastSyncAt?: number | null
  syncedUntil?: number | null
  retentionDays: number
  gapFrom?: number | null
  gapTo?: number | null
}

/** 時間皆為 epoch 毫秒；serverId 空字串表示全部站台 */
export interface DashboardSnapshot {
  generatedAt: number
  from: number
  to: number
  serverId: string
  traffic: Section<Traffic>
  waf: Section<Waf>
}

export type Span = 3600 | 86400 | 604800
export const SPANS: Span[] = [3600, 86400, 604800]
export const DEFAULT_SPAN: Span = 86400
export const POLL_MS = 30_000
export const RECENT_LIMIT = 10
export const DASH = '—'

/** DashboardService 與 DashboardTrafficReader 會回的原因代碼 */
export const REASON_CODES = [
  'bounded', 'truncated', 'missing', 'read_error', 'invalid_lines', 'ambiguous_host', 'geo_unavailable',
  'not_configured', 'never_synced', 'sync_gap', 'sync_behind', 'sync_error', 'retention', 'limit', 'error',
] as const

/** DashboardController 失敗時 msg 的固定代碼 */
export const ERROR_CODES = ['invalid_seconds', 'invalid_server'] as const

export type Translate = (key: string, ...args: (string | number)[]) => string

/** 連續發請求時只採用最後一次：發請求前 next()，回來時 isCurrent(id) 為 false 就丟棄 */
export function makeLatest(): { next(): number; isCurrent(id: number): boolean } {
  let seq = 0
  return {
    next: () => ++seq,
    isCurrent: (id) => id === seq,
  }
}

export function reasonCodes(section: Section<unknown> | null | undefined): string[] {
  return (section?.reason ?? '').split(',').map((code) => code.trim()).filter((code) => code !== '')
}

export function reasonKey(code: string): string {
  return `dashboardStr.reason_${code}`
}

export function statusKey(status: SectionStatus): string {
  return `dashboardStr.status_${status}`
}

const STATUS_COLOR: Record<SectionStatus, string> = { complete: 'success', partial: 'warning', unavailable: 'error' }

export function statusColor(status: SectionStatus): string {
  return STATUS_COLOR[status]
}

/** 區段的原因文案；沒有字典的代碼用通用文案，不顯示內部代碼 */
export function sectionText(section: Section<unknown> | null | undefined, t: Translate): string {
  return reasonCodes(section)
    .map((code) => {
      const key = reasonKey(code)
      const text = t(key)
      return text === key ? t(reasonKey('other')) : text
    })
    .join('；')
}

/** 缺 data（或區段不可用）一律顯示「—」，與數值 0 區分 */
export function formatCount<T>(section: Section<T> | null | undefined, pick: (data: T) => number | null | undefined): string {
  if (!section || section.status === 'unavailable' || section.data == null) {
    return DASH
  }
  const value = pick(section.data)
  return value == null ? DASH : value.toLocaleString('en-US')
}

/** 被中止的請求丟出的錯誤（fetch 的 AbortError），不是載入失敗 */
export function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
}

/** 錯誤訊息只對應固定代碼，其他（含例外文字）一律用通用文案 */
export function errorKey(code: string | null | undefined): string {
  return (ERROR_CODES as readonly string[]).includes(code ?? '') ? `dashboardStr.error_${code}` : 'dashboardStr.error_load'
}

export function countryText(code: string | null | undefined, t: Translate): string {
  if (!code) {
    return DASH
  }
  return code === 'unknown' ? t('dashboardStr.countryUnknown') : code.toUpperCase()
}

/** 國家排行：count 降序、同數依代碼升序，unknown 一律排最後；不改動傳入的陣列 */
export function rankCountries(countries: { code: string; count: number }[]): { code: string; count: number }[] {
  const unknownLast = (c: { code: string }) => (c.code === 'unknown' ? 1 : 0)
  return [...countries].sort(
    (a, b) => unknownLast(a) - unknownLast(b) || b.count - a.count || a.code.localeCompare(b.code, 'en'),
  )
}

/** count 佔 total 的百分比，限制在 0～100 */
export function shareOf(count: number, total: number): number {
  return total > 0 ? Math.min(100, (count / total) * 100) : 0
}

/** 趨勢曲線的 ECharts 設定；tooltip 用 richText 畫在 canvas，不插入 HTML */
export function trendOption(buckets: Bucket[], name: string, color: string): Record<string, unknown> {
  return {
    animation: false,
    grid: { left: 48, right: 16, top: 16, bottom: 32 },
    tooltip: { trigger: 'axis', renderMode: 'richText' },
    xAxis: { type: 'time' },
    yAxis: { type: 'value', minInterval: 1 },
    series: [
      {
        name,
        type: 'line',
        showSymbol: false,
        data: buckets.map((b) => [b.at, b.count]),
        lineStyle: { color },
        itemStyle: { color },
        areaStyle: { color, opacity: 0.12 },
      },
    ],
  }
}
