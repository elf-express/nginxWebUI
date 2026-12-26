<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Alert, Button } from 'ant-design-vue'
import { LineChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components'
import { init, use, type EChartsType } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { t } from '../../shared/i18n'
import { fetchNetwork } from './api'
import { appendPoint, netChartOption, type NetChartLabels, type NetPoint } from './netChart'
import { NETWORK_DELAY_MS, createPoller } from './poller'
import type { NetworkSample } from './types'

use([LineChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, CanvasRenderer])

const chartEl = ref<HTMLElement | null>(null)
const points = ref<NetPoint[]>([])
/** 失敗停止後才為 true：重新載入鈕只在這時出現，輪詢中不會另外送請求 */
const failed = ref(false)
let chart: EChartsType | null = null
let observer: ResizeObserver | null = null

const latest = computed(() => points.value.at(-1))
const pointCount = computed(() => points.value.length)
const lastTime = computed(() => latest.value?.time ?? '')
const ariaLabel = computed(() => t('monitorStr.netChartLabel', latest.value?.send ?? 0, latest.value?.receive ?? 0))

function labels(): NetChartLabels {
  return {
    title: t('monitorStr.netStatistics'),
    send: t('monitorStr.send'),
    receive: t('monitorStr.receive'),
    time: t('monitorStr.time'),
  }
}

/** 預設合併模式：使用者在圖例關掉的系列，下一次更新後仍維持關閉 */
function render(): void {
  chart?.setOption(netChartOption(points.value, labels()))
}

const poller = createPoller<NetworkSample>({
  request: fetchNetwork,
  delayMs: NETWORK_DELAY_MS,
  onData: (sample) => {
    points.value = appendPoint(points.value, sample, new Date())
    render()
  },
  onError: () => {
    failed.value = true
  },
})

function reload(): void {
  // 連按時第二下已不是失敗狀態，不會再送
  if (!failed.value) return
  failed.value = false
  poller.restart()
}

const onVisibilityChange = (): void => poller.onVisibilityChange()

onMounted(() => {
  if (chartEl.value) {
    chart = init(chartEl.value)
    observer = new ResizeObserver(() => chart?.resize())
    observer.observe(chartEl.value)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  poller.start()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  poller.stop()
  observer?.disconnect()
  observer = null
  chart?.dispose()
  chart = null
})
</script>

<template>
  <section class="net-card" data-testid="net-card">
    <Alert
      v-if="failed"
      class="net-error"
      data-testid="network-error"
      role="alert"
      type="error"
      show-icon
      :message="t('spaStr.loadFailed')"
    >
      <template #action>
        <Button size="small" data-testid="network-reload" @click="reload">{{ t('spaStr.reload') }}</Button>
      </template>
    </Alert>
    <div
      ref="chartEl"
      class="net-chart"
      data-testid="net-chart"
      role="img"
      :aria-label="ariaLabel"
      :data-point-count="pointCount"
      :data-last-time="lastTime"
      style="height: 500px"
    ></div>
  </section>
</template>

<style scoped>
.net-card {
  min-width: 0;
  padding: 16px;
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  background: #fff;
}
.net-error {
  margin-bottom: 12px;
}
.net-chart {
  width: 100%;
}
</style>
