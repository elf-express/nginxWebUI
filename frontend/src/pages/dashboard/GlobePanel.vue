<script lang="ts">
import { registerMap, use } from 'echarts/core'
import { MapChart } from 'echarts/charts'
import { VisualMapContinuousComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import geoUrl from './assets/countries-110m.geo.json?url'

const MAP_NAME = 'dashboard-countries'
let boundaries: Promise<Set<string>> | null = null

async function registerBoundaries(): Promise<Set<string>> {
  const response = await fetch(geoUrl)
  if (!response.ok) throw new Error('Boundary asset unavailable')
  const geo = await response.json()
  if (geo?.type !== 'FeatureCollection' || !Array.isArray(geo.features) || !geo.features.length) {
    throw new Error('Invalid boundary asset')
  }
  const codes = new Set<string>()
  for (const feature of geo.features) {
    const code = feature?.properties?.ISO_A2
    if (typeof code === 'string' && code !== 'unknown') codes.add(code)
  }
  use([MapChart, VisualMapContinuousComponent, CanvasRenderer])
  registerMap(MAP_NAME, geo)
  return codes
}

function loadBoundaries(): Promise<Set<string>> {
  if (!boundaries) {
    boundaries = registerBoundaries().catch(error => {
      boundaries = null
      throw error
    })
  }
  return boundaries
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { init, type EChartsType } from 'echarts/core'
import { getLang, t } from '../../shared/i18n'
import { countryText, createCountryRankLabel, rankCountries, shareOf, type SectionStatus } from './model'

interface Country {
  code: string
  count: number
}

/** loading：還沒有第一份 snapshot（首次載入或切換篩選等待中），此時不當作不可用 */
const props = withDefaults(defineProps<{ countries: Country[]; status: SectionStatus; loading?: boolean }>(), { loading: false })

const LABEL_TOP = 5
const countryRankLabel = createCountryRankLabel(getLang())

const chartEl = ref<HTMLElement | null>(null)
// 退回排行後不再重試（同一個元件實例內）；重新掛載時才會再試
const fallback = ref(false)
let chart: EChartsType | null = null
let sizeObserver: ResizeObserver | null = null
let alive = true
let drawSeq = 0

const ranked = computed(() => (props.loading || props.status === 'unavailable' ? [] : rankCountries(props.countries)))
const total = computed(() => ranked.value.reduce((sum, c) => sum + c.count, 0))
const rankKey = computed(() => ranked.value.map((c) => `${c.code}:${c.count}`).join(','))

const formatNumber = (n: number) => n.toLocaleString('en-US')

/** 佔比取到小數一位；大於 0 但不到 0.1% 時顯示 <0.1%，不顯示成 0 */
function shareText(count: number): string {
  const share = shareOf(count, total.value)
  const text = share.toFixed(1)
  return share > 0 && text === '0.0' ? '<0.1%' : `${text}%`
}

/** 圖表的文字等價說明：前幾名國家、請求數與佔比 */
const summary = computed(() =>
  t(
    'dashboardStr.globeLabel',
    ranked.value
      .slice(0, LABEL_TOP)
      .map((c) => `${countryText(c.code, t)} ${formatNumber(c.count)} (${shareText(c.count)})`)
      .join(', '),
  ),
)

function disposeChart(): void {
  sizeObserver?.disconnect()
  sizeObserver = null
  const current = chart
  chart = null
  current?.dispose()
}

function toFallback(): void {
  fallback.value = true
  try {
    disposeChart()
  } catch {
    console.error('Dashboard map disposal failed')
  }
}

async function draw(): Promise<void> {
  const seq = ++drawSeq
  if (!ranked.value.length || fallback.value) {
    disposeChart()
    return
  }
  try {
    const codes = await loadBoundaries().catch(() => null)
    if (!codes) {
      if (alive && seq === drawSeq) toFallback()
      return
    }
    await nextTick()
    const el = chartEl.value
    if (!alive || seq !== drawSeq || !el) return
    if (!chart) {
      if (!document.createElement('canvas').getContext('2d')) throw new Error('Canvas unavailable')
      chart = init(el, undefined, { renderer: 'canvas' })
      if (typeof ResizeObserver !== 'undefined') {
        sizeObserver = new ResizeObserver(onResize)
        sizeObserver.observe(el)
      }
    }
    // 色階用對數：流量集中在少數國家時，次要國家仍分得出深淺（地圖不顯示數值，清單才是原始請求量）
    const data = ranked.value.filter(c => codes.has(c.code)).map(c => ({ name: c.code, value: Math.log1p(c.count) }))
    chart.setOption({
      animation: false,
      visualMap: {
        show: false, min: 0, max: Math.max(1, ...data.map(c => c.value)),
        inRange: { color: ['#a8dedb', '#075456'] }, outOfRange: { color: '#d5dfe1' },
      },
      series: [{
        type: 'map', map: MAP_NAME, nameProperty: 'ISO_A2', data,
        left: '2%', right: '2%', top: 'center', aspectScale: 1,
        silent: true, selectedMode: false, emphasis: { disabled: true },
        itemStyle: { areaColor: '#d5dfe1', borderColor: '#fff', borderWidth: 0.6 },
      }],
    })
  } catch {
    if (!alive || seq !== drawSeq) return
    console.error('Dashboard map loading or rendering failed')
    toFallback()
  }
}

function onResize(): void {
  chart?.resize()
}

// 只有國碼與數量的對應改變時才重畫；資料相同的輪詢不動圖表
watch(rankKey, () => void draw())

onMounted(() => {
  window.addEventListener('resize', onResize)
  void draw()
})

onBeforeUnmount(() => {
  alive = false
  window.removeEventListener('resize', onResize)
  disposeChart()
})
</script>

<template>
  <section class="globe-panel" data-testid="globe-panel" aria-labelledby="dash-globe-title">
    <h2 id="dash-globe-title" class="globe-title">{{ t('dashboardStr.globeTitle') }}</h2>
    <p v-if="loading" data-testid="globe-loading" class="globe-empty" role="status">{{ t('dashboardStr.loading') }}</p>
    <p v-else-if="status === 'unavailable'" data-testid="globe-unavailable" class="globe-empty">{{ t('dashboardStr.globeUnavailable') }}</p>
    <p v-else-if="!ranked.length" data-testid="globe-empty" class="globe-empty">{{ t('dashboardStr.noData') }}</p>
    <div v-else class="globe-body" :class="{ fallback }">
      <div class="globe-visual">
        <div v-if="!fallback" ref="chartEl" data-testid="globe-chart" class="globe-chart" role="img" :aria-label="summary" />
        <p v-if="!fallback" class="globe-note">{{ t('dashboardStr.globeLegend') }}</p>
        <p v-else data-testid="globe-fallback" class="globe-note" role="status">{{ t('dashboardStr.globeFallback') }}</p>
      </div>
      <div class="globe-rank">
        <h3 id="dash-country-rank" class="rank-title">{{ t('dashboardStr.countryRank') }}</h3>
        <!-- 清單可捲動，整份清單一個 Tab 停駐點，用方向鍵捲動 -->
        <ol data-testid="country-rank" class="rank-list" tabindex="0" aria-labelledby="dash-country-rank">
          <li v-for="c in ranked" :key="c.code">
            <span class="rank-name">{{ countryRankLabel(c.code) }}</span>
            <span class="rank-track"><span class="rank-fill" :style="{ width: `${shareOf(c.count, total)}%` }" /></span>
            <span class="rank-count">{{ formatNumber(c.count) }}</span>
            <span class="rank-share">{{ shareText(c.count) }}</span>
          </li>
        </ol>
      </div>
    </div>
  </section>
</template>

<style scoped>
.globe-panel {
  min-width: 0;
  margin-bottom: 12px;
  padding: 12px 16px;
  border: 1px solid #f0f0f0;
  border-radius: 8px;
  background: #fff;
}
.globe-title {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
}
.globe-empty {
  margin: 8px 0 0;
  color: #999;
}
.globe-body {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  gap: 12px;
  margin-top: 8px;
}
.globe-body.fallback { grid-template-columns: 1fr; }
.globe-visual {
  min-width: 0;
}
.globe-chart {
  width: 100%;
  aspect-ratio: 2 / 1;
  background: #f4f8f8;
  border-radius: 4px;
}
.globe-note {
  margin: 4px 0 0;
  color: #666;
  font-size: 12px;
}
.globe-note:not([role])::before {
  content: '';
  display: inline-block;
  width: 42px;
  height: 8px;
  margin-inline-end: 6px;
  border-radius: 2px;
  background: linear-gradient(to right, #a8dedb, #075456);
}
.globe-rank {
  min-width: 0;
}
.rank-title {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 500;
}
.rank-list {
  max-height: 320px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
  border-radius: 4px;
}
/* The shell inspector occupies the last 48px of the viewport when scrolled. */
:global(body[data-admin-shell=active] .globe-panel .rank-list) {
  padding-inline-end: max(0px, calc(48px - var(--admin-shell-right, 0px)));
}
.rank-list:focus-visible {
  outline: 2px solid #1e9fff;
  outline-offset: 2px;
}
.rank-list li {
  display: grid;
  grid-template-columns: minmax(64px, 30%) 1fr auto 56px;
  align-items: center;
  gap: 8px;
  padding: 2px 4px;
}
.rank-name {
  overflow-wrap: anywhere;
  white-space: normal;
}
.rank-track {
  height: 8px;
  border-radius: 4px;
  background: #f0f0f0;
  overflow: hidden;
}
.rank-fill {
  display: block;
  height: 100%;
  background: #18807f;
}
.rank-count,
.rank-share {
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.rank-share {
  color: #666;
}
@media (max-width: 480px) {
  .globe-panel {
    padding: 8px 12px;
  }
}
</style>
