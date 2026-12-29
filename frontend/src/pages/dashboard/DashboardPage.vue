<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, watchPostEffect } from 'vue'
import { Alert, Button, ConfigProvider, Input, RadioButton, RadioGroup, Select, Spin, Tag } from 'ant-design-vue'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { init, use, type EChartsType } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { antLocaleOf } from '../../shared/antLocale'
import { SessionExpiredError } from '../../shared/http'
import { getLang, t, te } from '../../shared/i18n'
import { formatTime, wafCategoryKey } from '../crowdsecGuard/view'
import { abortDashboard, abortWafTrend, fetchDashboard, fetchServers, fetchWafTrend } from './api'
import GlobePanel from './GlobePanel.vue'
import QpsPanel from './QpsPanel.vue'
import {
  DEFAULT_SPAN,
  POLL_MS,
  RECENT_LIMIT,
  SPANS,
  bucketWidthOf,
  checkCustom,
  countryText,
  customLimit,
  customSeconds,
  errorKey,
  formatCount,
  isAbortError,
  makeLatest,
  sectionText,
  shareOf,
  statColumns,
  statusColor,
  statusKey,
  trendOption,
  type Bucket,
  type DashboardSnapshot,
  type Section,
  type Span,
  type StatCard,
  type Traffic,
  type TrendUnit,
  type Waf,
} from './model'

/**
 * canManage：超管才有 QPS 重試與停用（E-624），預設 false；
 * headingLevel：嵌在 Vue 監控首頁時是 2（整頁只有一個 h1），未指定時是 1；
 * extraCards：接在原有統計卡之後的卡片（E-833）；沒給時標記與樣式不變。
 */
const props = withDefaults(defineProps<{ canManage?: boolean; headingLevel?: 1 | 2; extraCards?: StatCard[] }>(), {
  canManage: false,
  headingLevel: 1,
  extraCards: undefined,
})
const titleTag = computed(() => (props.headingLevel === 2 ? 'h2' : 'h1'))

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])

// 主色對齊舊版 Layui 的 layui-btn-normal
const theme = { token: { colorPrimary: '#1e9fff' } }
const TRAFFIC_COLOR = '#1e9fff'
const WAF_COLOR = '#ff5722'
const locale = antLocaleOf(getLang())

const servers = ref<{ id: string; name: string }[]>([])
const serverId = ref('')
const span = ref<Span>(DEFAULT_SPAN)
const snapshot = ref<DashboardSnapshot | null>(null)
const errorText = ref('')
const loading = ref(false)
const trafficEl = ref<HTMLElement | null>(null)
const wafEl = ref<HTMLElement | null>(null)
const wafTitleEl = ref<HTMLElement | null>(null)
const rootEl = ref<HTMLElement | null>(null)
// 量不到寬度（沒有 ResizeObserver）時用 4 欄
const columns = ref<8 | 4 | 2>(4)
const hasExtraCards = computed(() => props.extraCards !== undefined)
const charts: { traffic: EChartsType | null; waf: EChartsType | null } = { traffic: null, waf: null }
const trendObservers: ResizeObserver[] = []
const latest = makeLatest()
let timer: ReturnType<typeof setInterval> | undefined
let alive = true
/** 最近一次發出 snapshot 請求的時間（毫秒） */
let lastLoadAt = 0

const siteOptions = computed(() => [
  { value: '', label: t('dashboardStr.allSites') },
  ...servers.value.map((s) => ({ value: s.id, label: s.name })),
])
const traffic = computed<Section<Traffic> | undefined>(() => snapshot.value?.traffic)
const waf = computed<Section<Waf> | undefined>(() => snapshot.value?.waf)
const trafficData = computed(() => (traffic.value?.status === 'unavailable' ? null : traffic.value?.data ?? null))
const wafData = computed(() => (waf.value?.status === 'unavailable' ? null : waf.value?.data ?? null))
// 還沒有 snapshot 時地球區塊當作不可用，不顯示 0；尚未失敗（首次載入或切換篩選等待中）時顯示載入中
const globeStatus = computed(() => traffic.value?.status ?? 'unavailable')
const globeLoading = computed(() => !snapshot.value && !errorText.value)

const cards = computed<StatCard[]>(() => [
  { name: 'requests', label: t('dashboardStr.requests'), value: formatCount(traffic.value, (d) => d.requests) },
  { name: 'uniqueIps', label: t('dashboardStr.uniqueIps'), value: formatCount(traffic.value, (d) => d.uniqueIps) },
  { name: 'status4xx', label: t('dashboardStr.status4xx'), value: formatCount(traffic.value, (d) => d.status4xx) },
  { name: 'status5xx', label: t('dashboardStr.status5xx'), value: formatCount(traffic.value, (d) => d.status5xx) },
  { name: 'wafBlocks', label: t('dashboardStr.wafBlocks'), value: formatCount(waf.value, (d) => d.blocks) },
  ...(props.extraCards ?? []),
])

// WAF 趨勢的區間：預設與頁首共用 span，自訂只留在這次瀏覽
const customRange = ref(false)
const amount = ref('')
const unit = ref<TrendUnit>('hour')
const unitOptions = computed<{ value: TrendUnit; label: string }[]>(() => [
  { value: 'hour', label: t('dashboardStr.wafTrendHours') },
  { value: 'day', label: t('dashboardStr.wafTrendDays') },
])
const retentionDays = computed(() => wafData.value?.retentionDays ?? null)
const rangeUnavailable = computed(() => snapshot.value !== null && !wafData.value)
const rangeNotice = computed(() => {
  if (rangeUnavailable.value) return t('dashboardStr.wafTrendUnavailable')
  return retentionDays.value === null ? t('dashboardStr.wafTrendRetentionUnknown') : ''
})
// 讀不到保留天數時不判斷上限，由 canApply 擋下套用
const customCheck = computed(() => checkCustom(amount.value, unit.value, retentionDays.value ?? Infinity))
const canApply = computed(() => retentionDays.value !== null && customCheck.value === null)
const customError = computed(() => {
  if (customCheck.value === 'invalid') return t('dashboardStr.wafTrendInvalid')
  if (customCheck.value !== 'tooLong' || retentionDays.value === null) return ''
  const unitText = t(unit.value === 'hour' ? 'dashboardStr.wafTrendHours' : 'dashboardStr.wafTrendDays')
  return t('dashboardStr.wafTrendTooLong', customLimit(unit.value, retentionDays.value), unitText)
})
const customHint = computed(() => (retentionDays.value === null ? '' : t('dashboardStr.wafTrendLimit', retentionDays.value)))
const amountNoteId = computed(() => {
  if (customError.value) return 'dashboard-waf-error'
  return customHint.value ? 'dashboard-waf-hint' : undefined
})

interface CustomRange {
  amount: number
  unit: TrendUnit
}
/** 已套用的自訂區間，重查都用它，不看欄位目前的值；沒套用過或已離開自訂時是 null */
const applied = ref<CustomRange | null>(null)
/** 畫面上的 WAF 圖：preset 是 snapshot 的桶，none 是沒有可留的圖，其餘是自訂查詢的結果 */
const trendView = ref<'preset' | 'none' | { range: CustomRange; buckets: Bucket[] }>('preset')
/** 自訂查詢的狀態；輪詢的重查不進 loading，避免閃爍 */
const trendState = ref<'' | 'loading' | 'empty' | 'unavailable' | 'failed'>('')
/** 讀屏訊息：只在使用者動作成功後更新 */
const trendLoadedText = ref('')
const trendLatest = makeLatest()
let trendPending = false

const rangeText = (range: CustomRange) =>
  t(range.unit === 'hour' ? 'dashboardStr.wafTrendHourSpan' : 'dashboardStr.wafTrendDaySpan', range.amount)
/** 畫面上那張圖的桶、桶寬與區間文字；沒有圖時是 null */
const wafTrend = computed(() => {
  const view = trendView.value
  if (view === 'none') return null
  if (view === 'preset') {
    const buckets = wafData.value?.buckets
    return buckets?.length ? { buckets, width: snapshotBucketWidth(), text: '' } : null
  }
  const seconds = customSeconds(view.range.amount, view.range.unit)
  return { buckets: view.buckets, width: bucketWidthOf(seconds * 1000), text: rangeText(view.range) }
})
const wafTrendLabel = computed(() =>
  wafTrend.value?.text ? t('dashboardStr.wafTrendChartLabel', wafTrend.value.text) : t('dashboardStr.wafTrend'),
)
const presetEmpty = computed(
  () => trendView.value === 'preset' && !trendState.value && !!wafData.value && !wafData.value.buckets.length,
)

/** 停用自訂查詢並換回 snapshot 的圖；之後才回來的回應不處理 */
function leaveCustom(): void {
  customRange.value = false
  applied.value = null
  trendState.value = ''
  trendLoadedText.value = ''
  cancelCustom()
  if (trendView.value === 'preset') return
  trendView.value = 'preset'
  void redrawWaf()
}

function cancelCustom(): void {
  trendLatest.next()
  if (!trendPending) return
  trendPending = false
  abortWafTrend()
}

/** 頁首與 WAF 趨勢共用：選預設就換整個儀表板並離開自訂 */
function selectRange(value: Span | 'custom'): void {
  if (value === 'custom') {
    customRange.value = true
    return
  }
  leaveCustom()
  span.value = value
}

function applyCustom(): void {
  if (!canApply.value) return
  applied.value = { amount: Number(amount.value), unit: unit.value }
  void loadCustom(true)
}

/** 重試鈕會跟著錯誤訊息消失，先把焦點移到一直存在的標題，鍵盤使用者才不會掉回頁首 */
function retryCustom(): void {
  const title = wafTitleEl.value
  if (title) {
    // 只在需要時加：-1 可用程式聚焦，但不進 Tab 順序
    title.tabIndex = -1
    title.focus()
  }
  void loadCustom(true)
}

/** 以已套用的區間查 WAF 趨勢；byUser 為 false 是背景重查，不顯示載入也不念讀屏訊息 */
async function loadCustom(byUser: boolean): Promise<void> {
  const range = applied.value
  if (!range) return
  const id = trendLatest.next()
  trendPending = true
  if (byUser) {
    trendState.value = 'loading'
    trendLoadedText.value = ''
  }
  let section: Section<Waf>
  try {
    section = (await fetchWafTrend(serverId.value, customSeconds(range.amount, range.unit))).waf
  } catch (error) {
    if (!trendLatest.isCurrent(id)) return
    trendPending = false
    if (!isAbortError(error) && !(error instanceof SessionExpiredError)) trendState.value = 'failed'
    else if (trendState.value === 'loading') trendState.value = ''
    return
  }
  if (!trendLatest.isCurrent(id)) return
  trendPending = false
  // 使用者的查詢可能被輪詢接手，所以看狀態，不看這次的 byUser
  const announce = trendState.value === 'loading'
  const buckets = section.status === 'unavailable' ? undefined : section.data?.buckets
  if (!buckets?.some((b) => b.count > 0)) {
    trendView.value = 'none'
    trendState.value = buckets ? 'empty' : 'unavailable'
    return
  }
  trendView.value = { range, buckets }
  trendState.value = ''
  if (announce) trendLoadedText.value = t('dashboardStr.wafTrendLoaded', rangeText(range))
  await redrawWaf()
}

const recent = computed(() => (wafData.value?.recent ?? []).slice(0, RECENT_LIMIT))

/** 觀測區間；不可用或後端沒給時不顯示 */
function observedText(section: Section<unknown> | undefined): string {
  if (!section || section.status === 'unavailable' || section.observedFrom == null || section.observedTo == null) {
    return ''
  }
  return t('dashboardStr.observed', formatTime(section.observedFrom), formatTime(section.observedTo))
}

/** 攻擊分類名稱：有字典用字典，沒有時顯示原始分類代碼 */
function categoryLabel(key: string): string {
  const dictKey = wafCategoryKey(key)
  return te(dictKey) ? t(dictKey) : key
}

const formatNumber = (n: number) => n.toLocaleString('en-US')

/** snapshot 的桶寬；還沒有 snapshot 時依所選區間 */
function snapshotBucketWidth(): number {
  const snap = snapshot.value
  return bucketWidthOf(snap ? snap.to - snap.from : span.value * 1000)
}

/** 有資料就畫；圖表在第一次有資料時才建立，避免在隱藏的容器上初始化 */
function plot(
  name: 'traffic' | 'waf',
  el: HTMLElement | null,
  buckets: Bucket[] | undefined,
  label: string,
  color: string,
  width: number,
): void {
  if (!el || !buckets?.length) return
  let chart = charts[name]
  if (chart) {
    chart.resize()
  } else {
    chart = init(el)
    charts[name] = chart
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        if (alive && el.clientWidth && el.clientHeight) charts[name]?.resize()
      })
      observer.observe(el)
      trendObservers.push(observer)
    }
  }
  chart.setOption(trendOption(buckets, label, color, width), true)
}

/** 畫一張趨勢圖；出錯只記錄，不影響另一張圖、數字與區段內容 */
function safePlot(...args: Parameters<typeof plot>): void {
  try {
    plot(...args)
  } catch (error) {
    console.error(error)
  }
}

function plotWaf(): void {
  const trend = wafTrend.value
  if (trend) safePlot('waf', wafEl.value, trend.buckets, t('dashboardStr.wafBlocks'), WAF_COLOR, trend.width)
}

function plotAll(): void {
  safePlot('traffic', trafficEl.value, trafficData.value?.buckets, t('dashboardStr.requests'), TRAFFIC_COLOR, snapshotBucketWidth())
  plotWaf()
}

/** 只換 WAF 圖；等容器顯示後再畫 */
async function redrawWaf(): Promise<void> {
  await nextTick()
  if (alive) plotWaf()
}

async function load(): Promise<void> {
  const id = latest.next()
  lastLoadAt = Date.now()
  loading.value = true
  let result: DashboardSnapshot
  try {
    result = await fetchDashboard(serverId.value, span.value)
  } catch (error) {
    if (!alive || !latest.isCurrent(id)) return
    loading.value = false
    if (isAbortError(error)) return
    snapshot.value = null
    if (error instanceof SessionExpiredError) return
    errorText.value = t(errorKey(error instanceof Error ? error.message : ''))
    return
  }
  if (!alive || !latest.isCurrent(id)) return
  snapshot.value = result
  errorText.value = ''
  loading.value = false
  await nextTick()
  plotAll()
}

/** snapshot 與已套用的自訂趨勢一起更新 */
function reload(byUser: boolean): void {
  void load()
  void loadCustom(byUser)
}

/** 輪詢：頁面在背景時略過這一次 */
function poll(): void {
  if (!document.hidden) reload(false)
}

/** 分頁回到可見時，距上次載入已達一個輪詢週期就立刻更新，不等下一次輪詢 */
function onVisibilityChange(): void {
  if (!document.hidden && Date.now() - lastLoadAt >= POLL_MS) reload(false)
}

async function loadServers(): Promise<void> {
  try {
    servers.value = await fetchServers()
  } catch {
    // 站台清單失敗時仍可用「全部站台」
  }
}

function onResize(): void {
  charts.traffic?.resize()
  charts.waf?.resize()
}

// 只在有外部卡片時量內容區寬度；失效或卸載時由 onCleanup 解除觀察
watchPostEffect((onCleanup) => {
  const el = rootEl.value
  if (!hasExtraCards.value || !el || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(() => {
    columns.value = statColumns(el.clientWidth)
  })
  observer.observe(el)
  onCleanup(() => observer.disconnect())
})

// 換篩選時先清掉舊資料，回應回來前不把舊篩選的數字掛在新篩選下；輪詢與重新整理不清，避免閃爍
watch([serverId, span], () => {
  snapshot.value = null
  errorText.value = ''
  if (applied.value) trendView.value = 'none'
  reload(true)
})

onMounted(() => {
  void loadServers()
  void load()
  timer = setInterval(poll, POLL_MS)
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  alive = false
  clearInterval(timer)
  abortDashboard()
  cancelCustom()
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  for (const observer of trendObservers) observer.disconnect()
  charts.traffic?.dispose()
  charts.waf?.dispose()
  charts.traffic = null
  charts.waf = null
})
</script>

<template>
  <ConfigProvider :theme="theme" :locale="locale">
    <section ref="rootEl" class="dashboard" aria-labelledby="dashboard-title">
      <header class="dash-header">
        <div class="dash-heading">
          <component :is="titleTag" id="dashboard-title" class="dash-title">{{ t('dashboardStr.title') }}</component>
          <p class="dash-meta">
            <span class="dash-local">{{ t('dashboardStr.localNode') }}</span>
            <span v-if="snapshot" class="dash-updated">{{ t('dashboardStr.updatedAt', formatTime(snapshot.generatedAt)) }}</span>
          </p>
        </div>
        <div class="dash-filters">
          <!-- Select 的 aria-label 不會落到 combobox input 上；id 會，所以用 label for 命名 -->
          <label for="dashboard-site" class="visually-hidden">{{ t('dashboardStr.site') }}</label>
          <Select id="dashboard-site" v-model:value="serverId" class="dash-site" :options="siteOptions" />
          <!-- 再點一次目前的預設不會觸發 change，用 click 離開自訂 -->
          <RadioGroup :value="span" class="dash-span" role="radiogroup" :aria-label="t('dashboardStr.span')" @update:value="selectRange">
            <RadioButton v-for="s in SPANS" :key="s" :value="s" @click="leaveCustom">{{ t(`dashboardStr.span_${s}`) }}</RadioButton>
          </RadioGroup>
          <Button data-testid="refresh" :loading="loading" @click="reload(true)">{{ t('dashboardStr.refresh') }}</Button>
        </div>
      </header>

      <div v-if="errorText" data-testid="load-error" class="dash-error">
        <Alert type="error" show-icon role="alert" :message="errorText" />
      </div>

      <ul class="dash-stats" :data-cols="hasExtraCards ? columns : undefined">
        <li
          v-for="c in cards"
          :key="c.name"
          class="stat"
          :data-testid="`stat-${c.name}`"
          :aria-busy="c.busy ? 'true' : undefined"
        >
          <span v-if="c.tag" class="stat-node" :title="c.tag">{{ c.tag }}</span>
          <span class="stat-label">{{ c.label }}</span>
          <strong class="stat-value">{{ c.value }}</strong>
          <span v-if="c.sub" class="stat-sub">{{ c.sub }}</span>
        </li>
      </ul>
      <slot name="below-stats" />

      <GlobePanel :countries="traffic?.data?.countries ?? []" :status="globeStatus" :loading="globeLoading" />

      <QpsPanel :can-manage="props.canManage" />

      <div class="dash-sections">
        <section class="dash-section" data-testid="section-traffic" aria-labelledby="dash-traffic-title">
          <header class="section-header">
            <h2 id="dash-traffic-title" class="section-title">{{ t('dashboardStr.trafficTitle') }}</h2>
            <Tag v-if="traffic" data-testid="badge" :color="statusColor(traffic.status)">{{ t(statusKey(traffic.status)) }}</Tag>
          </header>
          <p v-if="sectionText(traffic, t)" data-testid="reason" class="section-reason">{{ sectionText(traffic, t) }}</p>
          <p data-testid="source" class="section-meta">{{ t('dashboardStr.trafficSource') }}</p>
          <p v-if="observedText(traffic)" data-testid="observed" class="section-meta">{{ observedText(traffic) }}</p>

          <h3 class="block-title">{{ t('dashboardStr.trafficTrend') }}</h3>
          <div
            v-show="!!trafficData?.buckets.length"
            ref="trafficEl"
            data-testid="trend-traffic"
            class="trend"
            role="img"
            :aria-label="t('dashboardStr.trafficTrend')"
          />
          <p v-if="trafficData && !trafficData.buckets.length" class="empty">{{ t('dashboardStr.noData') }}</p>

          <template v-if="trafficData">
            <h3 class="block-title">{{ t('dashboardStr.statusCodes') }}</h3>
            <ul v-if="trafficData.statuses.length" data-testid="status-list" class="bar-list">
              <li v-for="s in trafficData.statuses" :key="s.code">
                <span class="bar-name">{{ s.code }}</span>
                <span class="bar-track"><span class="bar-fill" :style="{ width: `${shareOf(s.count, trafficData.requests)}%` }" /></span>
                <span class="bar-count">{{ formatNumber(s.count) }}</span>
              </li>
            </ul>
            <p v-else class="empty">{{ t('dashboardStr.noData') }}</p>
          </template>
        </section>

        <section class="dash-section" data-testid="section-waf" aria-labelledby="dash-waf-title">
          <header class="section-header">
            <h2 id="dash-waf-title" class="section-title">{{ t('dashboardStr.wafTitle') }}</h2>
            <Tag v-if="waf" data-testid="badge" :color="statusColor(waf.status)">{{ t(statusKey(waf.status)) }}</Tag>
          </header>
          <p v-if="sectionText(waf, t)" data-testid="reason" class="section-reason">{{ sectionText(waf, t) }}</p>
          <p data-testid="source" class="section-meta">{{ t('dashboardStr.wafSource') }}</p>
          <p v-if="observedText(waf)" data-testid="observed" class="section-meta">{{ observedText(waf) }}</p>
          <p v-if="wafData?.lastSyncAt" class="section-meta">{{ t('dashboardStr.lastSync', formatTime(wafData.lastSyncAt)) }}</p>
          <p class="section-note">{{ t('dashboardStr.wafNote') }}</p>
          <p v-if="wafData" class="section-meta">{{ t('dashboardStr.attackIps', formatNumber(wafData.attackIps)) }}</p>

          <div class="trend-header">
            <h3 ref="wafTitleEl" class="block-title">{{ t('dashboardStr.wafTrend') }}</h3>
            <RadioGroup
              :value="customRange ? 'custom' : span"
              data-testid="waf-trend-range"
              role="radiogroup"
              :aria-label="t('dashboardStr.wafTrendRange')"
              :disabled="rangeUnavailable"
              @update:value="selectRange"
            >
              <RadioButton v-for="s in SPANS" :key="s" :value="s">{{ t(`dashboardStr.span_${s}`) }}</RadioButton>
              <RadioButton value="custom" :disabled="retentionDays === null">{{ t('dashboardStr.wafTrendCustom') }}</RadioButton>
            </RadioGroup>
          </div>
          <div v-if="rangeNotice" data-testid="waf-trend-notice" class="range-notice">
            <Alert type="warning" show-icon role="status" :message="rangeNotice" />
          </div>
          <template v-if="customRange && !rangeUnavailable">
            <div class="range-form">
              <div class="range-field">
                <label for="dashboard-waf-amount">{{ t('dashboardStr.wafTrendAmount') }}</label>
                <!-- type="number" 遇到非數字會給空字串，分不出空白與打錯，所以用文字欄位 -->
                <Input
                  id="dashboard-waf-amount"
                  v-model:value="amount"
                  data-testid="waf-trend-amount"
                  inputmode="numeric"
                  autocomplete="off"
                  :aria-invalid="customError ? 'true' : undefined"
                  :aria-describedby="amountNoteId"
                />
              </div>
              <div class="range-field">
                <label for="dashboard-waf-unit">{{ t('dashboardStr.wafTrendUnit') }}</label>
                <Select id="dashboard-waf-unit" v-model:value="unit" data-testid="waf-trend-unit" :options="unitOptions" />
              </div>
              <Button type="primary" class="range-apply" data-testid="waf-trend-apply" :disabled="!canApply" @click="applyCustom">
                {{ t('dashboardStr.wafTrendApply') }}
              </Button>
            </div>
            <p v-if="customError" id="dashboard-waf-error" class="range-error" role="alert">{{ customError }}</p>
            <p v-else-if="customHint" id="dashboard-waf-hint" class="section-meta">{{ customHint }}</p>
          </template>
          <!-- 標籤描述畫面上的圖：載入或失敗而留著舊圖時，仍是舊圖的區間 -->
          <p v-if="wafTrend?.text" data-testid="waf-trend-active" class="section-meta" role="status">{{ wafTrend.text }}</p>
          <p class="visually-hidden" role="status">{{ trendLoadedText }}</p>
          <div v-if="trendState === 'loading'" class="trend-busy" aria-busy="true">
            <div aria-hidden="true"><Spin size="small" /></div>
            <span role="status">{{ t('dashboardStr.wafTrendLoading') }}</span>
          </div>
          <p v-else-if="trendState === 'empty'" class="empty">{{ t('dashboardStr.wafTrendEmpty') }}</p>
          <!-- snapshot 的 WAF 也不可用時，上面的提示已經說過同一句 -->
          <div v-else-if="trendState === 'unavailable' && !rangeUnavailable" class="range-notice">
            <Alert type="warning" show-icon role="status" :message="t('dashboardStr.wafTrendUnavailable')" />
          </div>
          <div v-else-if="trendState === 'failed'" class="range-notice">
            <Alert type="error" show-icon role="alert" :message="t('dashboardStr.wafTrendFailed')">
              <template #action>
                <Button size="small" @click="retryCustom">{{ t('commonStr.wafRetry') }}</Button>
              </template>
            </Alert>
          </div>
          <div
            v-show="!!wafTrend"
            ref="wafEl"
            data-testid="trend-waf"
            class="trend"
            role="img"
            :aria-label="wafTrendLabel"
          />
          <p v-if="presetEmpty" class="empty">{{ t('dashboardStr.noData') }}</p>

          <template v-if="wafData">
            <h3 class="block-title">{{ t('dashboardStr.categories') }}</h3>
            <ul v-if="wafData.categories.length" data-testid="category-list" class="bar-list">
              <li v-for="c in wafData.categories" :key="c.key">
                <span class="bar-name">{{ categoryLabel(c.key) }}</span>
                <span class="bar-track"><span class="bar-fill waf" :style="{ width: `${shareOf(c.count, wafData.blocks)}%` }" /></span>
                <span class="bar-count">{{ formatNumber(c.count) }}</span>
              </li>
            </ul>
            <p v-else class="empty">{{ t('dashboardStr.noData') }}</p>

            <h3 class="block-title">{{ t('dashboardStr.recent') }}</h3>
            <table v-if="recent.length" data-testid="recent" class="recent">
              <thead>
                <tr>
                  <th scope="col">{{ t('dashboardStr.colTime') }}</th>
                  <th scope="col">{{ t('dashboardStr.colIp') }}</th>
                  <th scope="col">{{ t('dashboardStr.colCountry') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, i) in recent" :key="i">
                  <td>{{ formatTime(r.time) }}</td>
                  <td class="recent-ip">{{ r.ip }}</td>
                  <td>{{ countryText(r.country, t) }}</td>
                </tr>
              </tbody>
            </table>
            <p v-else class="empty">{{ t('dashboardStr.noRecent') }}</p>
          </template>
        </section>
      </div>
    </section>
  </ConfigProvider>
</template>

<style scoped>
.dashboard {
  margin-bottom: 15px;
  color: rgba(0, 0, 0, 0.88);
}
.dash-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 16px;
  margin-bottom: 12px;
}
.dash-title {
  margin: 0 0 4px;
  font-size: 20px;
  font-weight: 500;
  line-height: 1.4;
}
.dash-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 0;
  color: #666;
}
.dash-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.dash-site {
  min-width: 200px;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.dash-error {
  margin-bottom: 12px;
}
.dash-stats {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
}
.stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 12px 16px;
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  background: #fff;
}
.stat-label {
  color: #666;
}
.stat-value {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.dash-stats[data-cols] {
  gap: 10px;
}
.dash-stats[data-cols='8'] {
  grid-template-columns: repeat(8, minmax(0, 1fr));
}
.dash-stats[data-cols='4'] {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.dash-stats[data-cols='2'] {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.dash-stats[data-cols] .stat {
  gap: 3px;
  padding: 10px 12px;
}
.dash-stats[data-cols] .stat-label {
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dash-stats[data-cols] .stat-value {
  font-size: 22px;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
}
.stat-sub {
  color: #8c8c8c;
  font-size: 11px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.stat-node {
  align-self: flex-start;
  box-sizing: border-box;
  max-width: 100%;
  overflow: hidden;
  padding: 0 5px;
  border: 1px solid #91caff;
  border-radius: 3px;
  background: #e6f4ff;
  color: #1677cc;
  font-size: 10px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dash-sections {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr));
  gap: 12px;
}
.dash-section {
  min-width: 0;
  padding: 12px 16px;
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  background: #fff;
}
.section-header {
  display: flex;
  align-items: center;
  gap: 8px;
}
.section-title {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
}
.section-reason {
  margin: 8px 0 0;
  color: #d46b08;
}
.section-meta,
.section-note {
  margin: 4px 0 0;
  color: #666;
  overflow-wrap: anywhere;
}
.section-note {
  font-size: 12px;
}
.block-title {
  margin: 12px 0 4px;
  font-size: 14px;
  font-weight: 500;
}
.trend-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  margin: 12px 0 4px;
}
.trend-header .block-title {
  margin: 0;
}
.range-notice {
  margin: 8px 0;
}
.range-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  align-items: end;
  gap: 8px;
  margin-top: 8px;
}
.range-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
}
.range-error {
  margin: 4px 0 0;
  color: #cf1322;
  overflow-wrap: anywhere;
}
.trend {
  width: 100%;
  height: 220px;
}
.empty {
  margin: 4px 0;
  color: #999;
}
.trend-busy {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px 0;
  color: #666;
}
.bar-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.bar-list li {
  display: grid;
  grid-template-columns: minmax(64px, 40%) 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
}
.bar-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bar-track {
  height: 8px;
  border-radius: 4px;
  background: #f0f0f0;
  overflow: hidden;
}
.bar-fill {
  display: block;
  height: 100%;
  background: #1e9fff;
}
.bar-fill.waf {
  background: #ff5722;
}
.bar-count {
  font-variant-numeric: tabular-nums;
}
.recent {
  width: 100%;
  border-collapse: collapse;
}
.recent th,
.recent td {
  padding: 4px 8px;
  border-bottom: 1px solid #f0f0f0;
  text-align: left;
}
.recent th {
  color: #666;
  font-weight: 500;
}
.recent-ip {
  overflow-wrap: anywhere;
}
@media (max-width: 480px) {
  .dash-site {
    min-width: 0;
    width: 100%;
  }
  .stat,
  .dash-section {
    padding: 8px 12px;
  }
  .range-form {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .range-apply {
    justify-self: start;
  }
}
</style>
