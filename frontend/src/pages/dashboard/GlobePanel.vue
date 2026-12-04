<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { init, use, type EChartsType } from 'echarts/core'
import { t } from '../../shared/i18n'
import { countryText, rankCountries, shareOf, type SectionStatus } from './model'
import geoUrl from './assets/countries-110m.geo.json?url'
import textureUrl from './assets/world-equirect.png'

interface Country {
  code: string
  count: number
}

type Ring = [number, number][]
interface CountryFeature {
  properties: { ISO_A2: string }
  geometry: { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] }
}

const props = defineProps<{ countries: Country[]; status: SectionStatus }>()

// 貼圖與 world-equirect.png 同為 2:1 等距柱狀投影
const TEXTURE_W = 2048
const TEXTURE_H = 1024
const DATA_RGB = '255, 87, 34'
const LABEL_TOP = 5

const chartEl = ref<HTMLElement | null>(null)
const fallback = ref(false)
let chart: EChartsType | null = null
let alive = true
let drawSeq = 0

const ranked = computed(() => (props.status === 'unavailable' ? [] : rankCountries(props.countries)))
const total = computed(() => ranked.value.reduce((sum, c) => sum + c.count, 0))
const rankKey = computed(() => ranked.value.map((c) => `${c.code}:${c.count}`).join(','))

const formatNumber = (n: number) => n.toLocaleString('en-US')
const shareText = (count: number) => `${shareOf(count, total.value).toFixed(1)}%`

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

function webglSupported(): boolean {
  if (typeof WebGLRenderingContext === 'undefined') return false
  return !!document.createElement('canvas').getContext('webgl')
}

function reduceMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 地球元件與國界資料都在需要時才載入，主儀表板不帶 echarts-gl。
 * 只引入 globe 的 install（等同 echarts-gl/components 的 GlobeComponent），不帶 mapbox3D／maptalks3D 等元件。
 */
async function loadGlobe(): Promise<CountryFeature[]> {
  const [gl, response] = await Promise.all([
    // @ts-expect-error echarts-gl 未附型別宣告
    import('echarts-gl/lib/component/globe/install') as Promise<{ install: Parameters<typeof use>[0] }>,
    fetch(geoUrl),
  ])
  if (!response.ok) throw new Error(`geo ${response.status}`)
  use(gl.install)
  const geo = (await response.json()) as { features: CountryFeature[] }
  return geo.features
}

/** 依各國請求量在透明畫布上塗色（對數比例），疊在底圖上 */
function paintCountries(features: CountryFeature[], countries: Country[]): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = TEXTURE_W
  canvas.height = TEXTURE_H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d canvas unavailable')
  const counts = new Map(countries.filter((c) => c.code !== 'unknown').map((c) => [c.code, c.count]))
  const max = Math.max(1, ...counts.values())
  for (const feature of features) {
    const count = counts.get(feature.properties.ISO_A2)
    if (!count) continue
    const polygons = feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates
    ctx.beginPath()
    for (const ring of polygons.flat()) {
      ring.forEach(([lon, lat], i) => {
        const x = ((lon + 180) / 360) * TEXTURE_W
        const y = ((90 - lat) / 180) * TEXTURE_H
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

function globeOption(layer: HTMLCanvasElement): Record<string, unknown> {
  return {
    globe: {
      baseTexture: textureUrl,
      shading: 'color',
      environment: 'none',
      viewControl: { autoRotate: !reduceMotion(), autoRotateSpeed: 6 },
      layers: [{ type: 'blend', blendTo: 'albedo', texture: layer }],
    },
  }
}

function disposeChart(): void {
  chart?.dispose()
  chart = null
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
    if (!alive || seq !== drawSeq || !chartEl.value) return
    const layer = paintCountries(features, ranked.value)
    chart ??= init(chartEl.value)
    chart.setOption(globeOption(layer), true)
    // echarts-gl 建不起 WebGL 時不丟例外，只放一個提示元素
    if (chartEl.value.querySelector('.ecgl-nowebgl')) throw new Error('WebGL renderer unavailable')
  } catch (error) {
    console.error(error)
    disposeChart()
    fallback.value = true
  }
}

function onResize(): void {
  chart?.resize()
}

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
    <p v-if="status === 'unavailable'" data-testid="globe-unavailable" class="globe-empty">{{ t('dashboardStr.globeUnavailable') }}</p>
    <p v-else-if="!ranked.length" data-testid="globe-empty" class="globe-empty">{{ t('dashboardStr.noData') }}</p>
    <div v-else class="globe-body">
      <div class="globe-visual">
        <div v-if="!fallback" ref="chartEl" data-testid="globe-chart" class="globe-chart" role="img" :aria-label="summary" />
        <p v-if="!fallback" class="globe-note">{{ t('dashboardStr.globeLegend') }}</p>
        <p v-else data-testid="globe-fallback" class="globe-note" role="status">{{ t('dashboardStr.globeFallback') }}</p>
      </div>
      <div class="globe-rank">
        <h3 id="dash-country-rank" class="rank-title">{{ t('dashboardStr.countryRank') }}</h3>
        <ol data-testid="country-rank" class="rank-list" aria-labelledby="dash-country-rank">
          <li v-for="c in ranked" :key="c.code" tabindex="0">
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
}
.rank-list li {
  display: grid;
  grid-template-columns: minmax(64px, 30%) 1fr auto 56px;
  align-items: center;
  gap: 8px;
  padding: 2px 4px;
  border-radius: 4px;
}
.rank-list li:focus-visible {
  outline: 2px solid #1e9fff;
  outline-offset: -2px;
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
