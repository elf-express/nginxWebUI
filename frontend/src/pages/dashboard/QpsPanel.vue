<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Button, Modal, Tag } from 'ant-design-vue'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { init, use, type EChartsType } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { formatTime } from '../crowdsecGuard/view'
import { abortQps, disableQps, fetchQps, retryQps } from './api'
import {
  QPS_POLL_MS,
  formatRate,
  formatSeconds,
  hasQpsTrend,
  isAbortError,
  makeLatest,
  qpsActions,
  qpsAvailable,
  qpsLatest,
  qpsReasonText,
  qpsTrendOption,
  qpsValue,
  type QpsSection,
} from './model'

/** canManage：超管才有重試與停用（E-624）；預設 false，讀不到角色時當成受限帳號 */
const props = withDefaults(defineProps<{ canManage?: boolean }>(), { canManage: false })

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])

const QPS_COLOR = '#16b777'

/**
 * 首頁全站 QPS（E-485）：本機 nginx 實例所有站台合計，不受儀表板的站台篩選影響。
 * 自己每 5 秒輪詢 GET qps，頁面在背景或上一個請求還沒回來時略過；重試與停用期間暫停輪詢，進行中的輪詢回應作廢。
 */
const section = ref<QpsSection | null>(null)
const busy = ref<'retry' | 'disable' | null>(null)
const actionError = ref('')
const chartEl = ref<HTMLElement | null>(null)
let chart: EChartsType | null = null
let chartObserver: ResizeObserver | undefined
const latest = makeLatest()
let timer: ReturnType<typeof setInterval> | undefined
let alive = true
/** 最近一次取得 QPS 的時間（毫秒） */
let lastLoadAt = 0
/** 尚未回來的輪詢請求編號；0 表示沒有 */
let pendingId = 0
/** 動作失敗當時的 QPS 狀態；之後成功取得的狀態與它不同時清掉失敗提示 */
let failedState: string | null = null

/** 可用時為 available，不可用時為 reason，用來判斷狀態是否改變 */
function stateKey(s: QpsSection | null): string {
  return qpsAvailable(s) ? 'available' : `reason:${s?.reason ?? ''}`
}

const value = computed(() => qpsValue(section.value))
const available = computed(() => qpsAvailable(section.value))
const windowText = computed(() => {
  const s = section.value
  return qpsAvailable(s) ? formatSeconds(s.data.windowSeconds) : ''
})
const reasonText = computed(() => qpsReasonText(section.value, t))
const actions = computed(() => {
  const allowed = qpsActions(section.value)
  return props.canManage ? allowed : { retry: false, disable: false }
})
const trend = computed(() => hasQpsTrend(section.value))
/** 曲線的文字替代：最新值與期間 */
const trendLabel = computed(() => {
  const s = section.value
  if (!qpsAvailable(s) || !s.data.series.length) {
    return t('dashboardStr.qpsTrend')
  }
  const points = s.data.series
  return t(
    'dashboardStr.qpsTrendLabel',
    formatRate(qpsLatest(points)),
    formatTime(points[0].at),
    formatTime(points[points.length - 1].at),
  )
})

/** 有曲線才畫；圖表在第一次有資料時才建立；出錯只記錄，不影響數值 */
function plot(): void {
  const s = section.value
  const el = chartEl.value
  if (!el || !qpsAvailable(s) || !hasQpsTrend(s)) return
  try {
    let current = chart
    if (current) {
      current.resize()
    } else {
      current = init(el)
      chart = current
      if (typeof ResizeObserver !== 'undefined') {
        chartObserver = new ResizeObserver(() => {
          if (alive && el.clientWidth && el.clientHeight) chart?.resize()
        })
        chartObserver.observe(el)
      }
    }
    current.setOption(qpsTrendOption(s.data.series, t('dashboardStr.qps'), QPS_COLOR), true)
  } catch (error) {
    console.error(error)
  }
}

async function load(): Promise<void> {
  const id = latest.next()
  pendingId = id
  lastLoadAt = Date.now()
  let result: QpsSection
  let fetched = true
  try {
    result = await fetchQps()
  } catch (error) {
    if (!alive || !latest.isCurrent(id) || isAbortError(error) || error instanceof SessionExpiredError) return
    // 讀取失敗時不留舊數字
    result = { status: 'unavailable', reason: 'error' }
    fetched = false
  } finally {
    if (pendingId === id) pendingId = 0
  }
  if (!alive || !latest.isCurrent(id)) return
  section.value = result
  if (fetched && failedState !== null && stateKey(result) !== failedState) {
    actionError.value = ''
    failedState = null
  }
  await nextTick()
  plot()
}

/** 輪詢：頁面在背景、動作進行中或上一個請求還沒回來時略過這一次 */
function poll(): void {
  if (!document.hidden && !busy.value && !pendingId) void load()
}

/** 分頁回到可見時，距上次載入已達一個輪詢週期且沒有進行中的請求就立刻更新 */
function onVisibilityChange(): void {
  if (!document.hidden && !busy.value && !pendingId && Date.now() - lastLoadAt >= QPS_POLL_MS) void load()
}

/** 重試或停用；進行中再按不會重送，回應是更新後的區段 */
async function act(kind: 'retry' | 'disable'): Promise<void> {
  if (busy.value) return
  busy.value = kind
  actionError.value = ''
  failedState = null
  // 進行中的輪詢作廢，回應不覆蓋動作的結果；作廢的請求不再擋下一次輪詢
  latest.next()
  abortQps()
  pendingId = 0
  try {
    const result = await (kind === 'retry' ? retryQps() : disableQps())
    if (!alive) return
    section.value = result
    lastLoadAt = Date.now()
  } catch (error) {
    if (!alive || error instanceof SessionExpiredError) return
    console.error(error)
    actionError.value = t('dashboardStr.qpsActionFailed')
    failedState = stateKey(section.value)
    return
  } finally {
    busy.value = null
  }
  await nextTick()
  plot()
}

function retry(): void {
  void act('retry')
}

/** 停用會改 nginx 主設定檔並 reload，先確認 */
function confirmDisable(): void {
  if (busy.value) return
  Modal.confirm({
    title: t('dashboardStr.qpsDisableConfirm'),
    okText: t('dashboardStr.qpsDisable'),
    cancelText: t('commonStr.close'),
    okButtonProps: { danger: true },
    onOk: () => act('disable'),
  })
}

function onResize(): void {
  chart?.resize()
}

onMounted(() => {
  void load()
  timer = setInterval(poll, QPS_POLL_MS)
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  alive = false
  clearInterval(timer)
  abortQps()
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  chartObserver?.disconnect()
  chart?.dispose()
  chart = null
})
</script>

<template>
  <section class="qps-panel" data-testid="qps-panel" aria-labelledby="dash-qps-title">
    <header class="qps-header">
      <h2 id="dash-qps-title" class="qps-title">{{ t('dashboardStr.qps') }}</h2>
      <Tag data-testid="qps-scope" color="blue">{{ t('dashboardStr.qpsScope') }}</Tag>
    </header>
    <p class="qps-meta">{{ t('dashboardStr.qpsScopeNote') }}</p>
    <div class="qps-body">
      <div class="qps-figure">
        <strong data-testid="qps-value" class="qps-value">{{ value }}</strong>
        <p v-if="available" data-testid="qps-note" class="qps-meta">{{ t('dashboardStr.qpsNote', windowText) }}</p>
        <p v-else-if="!section" data-testid="qps-loading" class="qps-meta" role="status">{{ t('dashboardStr.loading') }}</p>
        <p v-else data-testid="qps-reason" class="qps-reason">{{ reasonText }}</p>
        <p v-if="actionError" data-testid="qps-action-error" class="qps-reason" role="alert">{{ actionError }}</p>
        <div v-if="actions.retry || actions.disable" class="qps-actions">
          <Button v-if="actions.retry" data-testid="qps-retry" :loading="busy === 'retry'" :disabled="busy === 'disable'" @click="retry">{{ t('dashboardStr.qpsRetry') }}</Button>
          <Button v-if="actions.disable" data-testid="qps-disable" danger :loading="busy === 'disable'" :disabled="busy === 'retry'" @click="confirmDisable">{{ t('dashboardStr.qpsDisable') }}</Button>
        </div>
      </div>
      <div class="qps-trend-box">
        <h3 class="qps-trend-title">{{ t('dashboardStr.qpsTrend') }}</h3>
        <div v-show="trend" ref="chartEl" data-testid="qps-trend" class="qps-trend" role="img" :aria-label="trendLabel" />
        <p v-if="!trend" data-testid="qps-no-trend" class="qps-empty">{{ t('dashboardStr.noData') }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.qps-panel {
  min-width: 0;
  margin-bottom: 12px;
  padding: 12px 16px;
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  background: #fff;
}
.qps-header {
  display: flex;
  align-items: center;
  gap: 8px;
}
.qps-title {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
}
.qps-meta {
  margin: 4px 0 0;
  color: #666;
  overflow-wrap: anywhere;
}
.qps-body {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(0, 3fr);
  gap: 12px;
  margin-top: 8px;
}
.qps-figure {
  min-width: 0;
}
.qps-value {
  display: block;
  font-size: 32px;
  font-weight: 600;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.qps-reason {
  margin: 4px 0 0;
  color: #d46b08;
}
.qps-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.qps-trend-box {
  min-width: 0;
}
.qps-trend-title {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 500;
}
.qps-trend {
  width: 100%;
  height: 180px;
}
.qps-empty {
  margin: 4px 0;
  color: #999;
}
@media (max-width: 480px) {
  .qps-panel {
    padding: 8px 12px;
  }
  .qps-body {
    grid-template-columns: 1fr;
  }
}
</style>
