<script lang="ts">
import { use } from 'echarts/core'
import geoUrl from './assets/countries-110m.geo.json?url'

type Ring = [number, number][]
interface CountryFeature {
  properties: { ISO_A2: string }
  geometry: { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] }
}

// 以下為模組層快取，所有 GlobePanel 實例共用

let webglProbe: boolean | undefined
let boundaries: Promise<CountryFeature[]> | null = null

/** 瀏覽器能否建立 WebGL；只探測一次，探測用的 context 立即釋放 */
function webglSupported(): boolean {
  if (webglProbe === undefined) {
    webglProbe = false
    if (typeof WebGLRenderingContext !== 'undefined') {
      const gl = document.createElement('canvas').getContext('webgl')
      webglProbe = !!gl
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }
  return webglProbe
}

async function fetchBoundaries(): Promise<CountryFeature[]> {
  const response = await fetch(geoUrl)
  if (!response.ok) throw new Error(`geo ${response.status}`)
  return ((await response.json()) as { features: CountryFeature[] }).features
}

/** 國界資料只抓一次；失敗時清掉快取，下次掛載可重試 */
function loadBoundaries(): Promise<CountryFeature[]> {
  if (!boundaries) {
    boundaries = fetchBoundaries()
    boundaries.catch(() => {
      boundaries = null
    })
  }
  return boundaries
}

/**
 * 地球元件與國界資料都在需要時才載入，主儀表板不帶 echarts-gl。
 * 只引入 globe 的 install（等同 echarts-gl/components 的 GlobeComponent），不帶 mapbox3D／maptalks3D 等元件。
 */
async function loadGlobe(): Promise<CountryFeature[]> {
  const [gl, features] = await Promise.all([
    // @ts-expect-error echarts-gl 未附型別宣告
    import('echarts-gl/lib/component/globe/install') as Promise<{ install: Parameters<typeof use>[0] }>,
    loadBoundaries(),
  ])
  use(gl.install)
  return features
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { init, type EChartsType } from 'echarts/core'
import { t } from '../../shared/i18n'
import { countryText, polygonsCenter, rankCountries, shareOf, type SectionStatus } from './model'
import textureUrl from './assets/world-equirect.png'

interface Country {
  code: string
  count: number
}

/** loading：還沒有第一份 snapshot（首次載入或切換篩選等待中），此時不當作不可用 */
const props = withDefaults(defineProps<{ countries: Country[]; status: SectionStatus; loading?: boolean }>(), { loading: false })

// 資料層與 world-equirect.png 同為 2:1 等距柱狀投影；資料層只需塗國家，用一半解析度
const LAYER_W = 1024
const LAYER_H = 512
const LAYER_ID = 'requests'
const DATA_RGB = '255, 87, 34'
const LABEL_TOP = 5

const chartEl = ref<HTMLElement | null>(null)
// 退回排行後不再重試（同一個元件實例內）；重新掛載時才會再試
const fallback = ref(false)
let chart: EChartsType | null = null
let chartHost: HTMLElement | null = null
let layerCanvas: HTMLCanvasElement | null = null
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

function reduceMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 依各國請求量在透明畫布上塗色（對數比例），疊在底圖上。畫布在同一個實例內重複使用。
 * echarts-gl 以 canvas 上的 __textureid__ 快取貼圖，快取命中時不會重新上傳內容；
 * 重畫後刪掉這個標記，讓它為新內容建立一份新的貼圖。
 */
function paintCountries(features: CountryFeature[], countries: Country[]): HTMLCanvasElement {
  let canvas = layerCanvas
  if (!canvas) {
    canvas = document.createElement('canvas')
    canvas.width = LAYER_W
    canvas.height = LAYER_H
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d canvas unavailable')
  layerCanvas = canvas
  delete (canvas as HTMLCanvasElement & { __textureid__?: string }).__textureid__
  ctx.clearRect(0, 0, LAYER_W, LAYER_H)
  const counts = new Map(countries.filter((c) => c.code !== 'unknown').map((c) => [c.code, c.count]))
  const max = Math.max(1, ...counts.values())
  for (const feature of features) {
    const count = counts.get(feature.properties.ISO_A2)
    if (!count) continue
    const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates
    ctx.beginPath()
    for (const ring of polygons.flat()) {
      ring.forEach(([lon, lat], i) => {
        const x = ((lon + 180) / 360) * LAYER_W
        const y = ((90 - lat) / 180) * LAYER_H
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.closePath()
    }
    ctx.fillStyle = `rgba(${DATA_RGB}, ${(0.35 + (0.6 * Math.log1p(count)) / Math.log1p(max)).toFixed(3)})`
    ctx.fill('evenodd')
  }
  return canvas
}

/** 請求量第一名（排除 unknown）國家的中心點，地球初始視角對準它 */
function topCountryCenter(features: CountryFeature[]): [number, number] | null {
  const top = ranked.value.find((c) => c.code !== 'unknown')
  const feature = top && features.find((f) => f.properties.ISO_A2 === top.code)
  if (!feature) return null
  return polygonsCenter(feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates)
}

/** 第一次建立地球用的完整設定 */
function globeOption(layer: HTMLCanvasElement, target: [number, number] | null): Record<string, unknown> {
  return {
    globe: {
      baseTexture: textureUrl,
      shading: 'color',
      environment: 'none',
      viewControl: { autoRotate: !reduceMotion(), autoRotateSpeed: 6, ...(target ? { targetCoord: target } : {}) },
      layers: [{ id: LAYER_ID, type: 'blend', blendTo: 'albedo', texture: layer }],
    },
  }
}

function disposeChart(): void {
  const current = chart
  chart = null
  chartHost?.removeEventListener('webglcontextlost', onContextLost, true)
  chartHost = null
  current?.dispose()
}

/** 只留文字排行並顯示退回說明；釋放圖表時再出錯也不影響退回 */
function toFallback(): void {
  fallback.value = true
  try {
    disposeChart()
  } catch (error) {
    console.error(error)
  }
}

function onContextLost(): void {
  toFallback()
}

/** 畫地球；任何一步失敗只留文字排行並顯示退回說明 */
async function draw(): Promise<void> {
  const seq = ++drawSeq
  if (!ranked.value.length || fallback.value) {
    disposeChart()
    return
  }
  if (!webglSupported()) {
    fallback.value = true
    return
  }
  try {
    const features = await loadGlobe()
    await nextTick()
    const el = chartEl.value
    if (!alive || seq !== drawSeq || !el) return
    const layer = paintCountries(features, ranked.value)
    if (chart) {
      // 合併模式只換資料層（以 id 對應），保留使用者拖曳後的視角
      chart.setOption({ globe: { layers: [{ id: LAYER_ID, texture: layer }] } })
    } else {
      chart = init(el)
      chartHost = el
      // context 遺失事件不冒泡，在容器上用捕獲階段接住
      el.addEventListener('webglcontextlost', onContextLost, true)
      chart.setOption(globeOption(layer, topCountryCenter(features)), true)
    }
    // echarts-gl 建不起 WebGL 時不丟例外，只放一個提示元素
    if (el.querySelector('.ecgl-nowebgl')) throw new Error('WebGL renderer unavailable')
  } catch (error) {
    console.error(error)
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
    <div v-else class="globe-body">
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
            <span class="rank-name">{{ countryText(c.code, t) }}</span>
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
.globe-visual {
  min-width: 0;
}
.globe-chart {
  width: 100%;
  height: 320px;
}
.globe-note {
  margin: 4px 0 0;
  color: #666;
  font-size: 12px;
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
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  background: rgb(255, 87, 34);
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
  .globe-chart {
    height: 240px;
  }
}
</style>
