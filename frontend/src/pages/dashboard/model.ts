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

/** 國家排行用介面語系解析名稱，保留其他國家欄的現行格式。 */
export function createCountryRankLabel(lang: string): (code: string | null | undefined) => string {
  let locale = 'zh-CN'
  if (lang === 'zh_TW') {
    locale = 'zh-TW'
  } else if (lang === 'en_US') {
    locale = 'en-US'
  }

  let displayNames: Intl.DisplayNames
  try {
    if (Intl.DisplayNames.supportedLocalesOf(locale).length === 0) return () => DASH
    displayNames = new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' })
  } catch {
    return () => DASH
  }

  return (code) => {
    if (!code || !/^[a-z]{2}$/i.test(code)) return DASH
    const region = code.toUpperCase()
    if (region === 'ZZ') return DASH

    try {
      const name = displayNames.of(region)
      return name ? `${region} ${name}` : DASH
    } catch {
      return DASH
    }
  }
}

/** 國家排行：count 降序、同數依代碼升序，unknown 一律排最後；不改動傳入的陣列 */
export function rankCountries(countries: { code: string; count: number }[]): { code: string; count: number }[] {
  const unknownLast = (c: { code: string }) => (c.code === 'unknown' ? 1 : 0)
  return [...countries].sort(
    (a, b) => unknownLast(a) - unknownLast(b) || b.count - a.count || a.code.localeCompare(b.code, 'en'),
  )
}

/** 國家多邊形中外框範圍最大的一塊的中心點 [經度, 緯度]；沒有座標時回傳 null */
export function polygonsCenter(polygons: [number, number][][][]): [number, number] | null {
  let best: [number, number] | null = null
  let bestArea = -1
  for (const outer of polygons.map((rings) => rings[0] ?? [])) {
    if (!outer.length) continue
    const lons = outer.map(([lon]) => lon)
    const lats = outer.map(([, lat]) => lat)
    const [minLon, maxLon, minLat, maxLat] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)]
    const area = (maxLon - minLon) * (maxLat - minLat)
    if (area > bestArea) {
      bestArea = area
      best = [(minLon + maxLon) / 2, (minLat + maxLat) / 2]
    }
  }
  return best
}

/** count 佔 total 的百分比，限制在 0～100 */
export function shareOf(count: number, total: number): number {
  return total > 0 ? Math.min(100, (count / total) * 100) : 0
}

/** 時間桶寬度（毫秒），與後端 DashboardService.bucketMs 相同：1 小時 → 1 分鐘、24 小時 → 1 小時、7 天 → 6 小時 */
export function bucketWidthOf(spanMs: number): number {
  if (spanMs <= 3_600_000) return 60_000
  if (spanMs <= 86_400_000) return 3_600_000
  return 21_600_000
}

/**
 * 趨勢曲線的 ECharts 設定；tooltip 用 richText 畫在 canvas，不插入 HTML。
 * x 軸固定在第一個到最後一個桶，不讓 ECharts 自動延伸；只有一個桶時畫出資料點，
 * 並在兩側各留一個桶寬，否則單點折線看不到、座標軸也會被擴張到查詢區間之外（E-502）。
 */
export function trendOption(buckets: Bucket[], name: string, color: string, widthMs: number): Record<string, unknown> {
  const single = buckets.length === 1
  const first = buckets[0]?.at
  const last = buckets[buckets.length - 1]?.at
  const xAxis: Record<string, unknown> = { type: 'time' }
  if (first !== undefined && last !== undefined) {
    xAxis.min = single ? first - widthMs : first
    xAxis.max = single ? last + widthMs : last
  }
  return {
    animation: false,
    grid: { left: 48, right: 16, top: 16, bottom: 32 },
    tooltip: { trigger: 'axis', renderMode: 'richText' },
    xAxis,
    yAxis: { type: 'value', minInterval: 1 },
    series: [
      {
        name,
        type: 'line',
        showSymbol: single,
        data: buckets.map((b) => [b.at, b.count]),
        lineStyle: { color },
        itemStyle: { color },
        areaStyle: { color, opacity: 0.12 },
      },
    ],
  }
}

// 首頁全站 QPS（E-485）；後端見 DashboardService.qpsSection、DashboardQpsCollector

/** 一個採樣點；與前一點不連續（斷段）時沒有 rate */
export interface QpsPoint {
  at: number
  rate?: number | null
}

/** scope 固定為 instance：本機 nginx 實例所有站台合計，含監控請求本身 */
export interface Qps {
  scope: 'instance'
  includesMonitorRequests: boolean
  windowSeconds: number
  rate: number
  series: QpsPoint[]
}

export type QpsSection = Section<Qps>

export const QPS_POLL_MS = 5_000

/** DashboardService.qpsSection 會回的原因代碼：QpsMonitorConf 的 10 個，加上 guarded 的 error */
export const QPS_REASON_CODES = [
  'pendingChanges', 'moduleMissing', 'portInUse', 'nginxNotRunning', 'applyFailed',
  'tokenMismatch', 'warmingUp', 'sampleGap', 'remoteNode', 'disabled', 'error',
] as const

/** 未知代碼用 error 的文案，不顯示內部代碼 */
export function qpsReasonKey(code: string | null | undefined): string {
  return (QPS_REASON_CODES as readonly string[]).includes(code ?? '') ? `dashboardStr.qpsReason_${code}` : 'dashboardStr.qpsReason_error'
}

/** 有限數字才算有值 */
function rateOf(point: QpsPoint | undefined): number | null {
  return point && typeof point.rate === 'number' && Number.isFinite(point.rate) ? point.rate : null
}

/** 區段 complete、rate 與 windowSeconds 是有限數字且 series 是陣列才算有數值；畸形回應當作不可用 */
export function qpsAvailable(section: QpsSection | null | undefined): section is QpsSection & { data: Qps } {
  return (
    section?.status === 'complete' &&
    section.data != null &&
    typeof section.data.rate === 'number' &&
    Number.isFinite(section.data.rate) &&
    typeof section.data.windowSeconds === 'number' &&
    Number.isFinite(section.data.windowSeconds) &&
    Array.isArray(section.data.series)
  )
}

/** 小數兩位、千分位；缺值（null、undefined、非有限數字）一律「—」，不顯示成 0 */
export function formatRate(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : DASH
}

/** 平均區間的實際秒數，最多兩位小數（60 → 60、61.25 → 61.25） */
export function formatSeconds(seconds: number): string {
  return String(Math.round(seconds * 100) / 100)
}

/** 大字的數值；不可用時「—」 */
export function qpsValue(section: QpsSection | null | undefined): string {
  return qpsAvailable(section) ? formatRate(section.data.rate) : DASH
}

/** 不可用時的原因文案；可用或還沒有回應時為空字串 */
export function qpsReasonText(section: QpsSection | null | undefined, t: Translate): string {
  const available = qpsAvailable(section)
  if (!section || available) {
    return ''
  }
  return t(qpsReasonKey(section.reason))
}

/** 最後一個點的 rate；最後一點是斷段時為 null */
export function qpsLatest(series: QpsPoint[]): number | null {
  return rateOf(series[series.length - 1])
}

/** 至少一個點帶 rate 才畫曲線 */
export function hasQpsTrend(section: QpsSection | null | undefined): boolean {
  return qpsAvailable(section) && section.data.series.some((point) => rateOf(point) !== null)
}

/** 重試：套用失敗或已停用時；停用：尚未停用時。看遠端節點時兩個都不提供 */
export function qpsActions(section: QpsSection | null | undefined): { retry: boolean; disable: boolean } {
  if (!section || section.reason === 'remoteNode') {
    return { retry: false, disable: false }
  }
  const available = qpsAvailable(section)
  const reason = available ? '' : section.reason
  return { retry: reason === 'applyFailed' || reason === 'disabled', disable: reason !== 'disabled' }
}

/** 近 15 分鐘曲線；斷段點的值用 '-'（ECharts 的空值），線在該處斷開，不補 0 */
export function qpsTrendOption(series: QpsPoint[], name: string, color: string): Record<string, unknown> {
  return {
    animation: false,
    grid: { left: 48, right: 16, top: 16, bottom: 32 },
    tooltip: { trigger: 'axis', renderMode: 'richText' },
    xAxis: { type: 'time' },
    yAxis: { type: 'value', min: 0 },
    series: [
      {
        name,
        type: 'line',
        showSymbol: false,
        connectNulls: false,
        data: series.map((point) => [point.at, rateOf(point) ?? '-']),
        lineStyle: { color },
        itemStyle: { color },
      },
    ],
  }
}
