import type { NetworkSample } from './types'

/** 只畫最後 10 點（同舊頁） */
export const NET_POINTS = 10
/** 發送：紫（Spec〈網速圖的提示、顏色與縮放〉） */
export const SEND_COLOR = 'rgba(108,80,243)'
/** 接收：綠 */
export const RECEIVE_COLOR = 'rgba(0,202,149)'
const FILL_OPACITY = 0.3

/**
 * 網速圖上方三列（px，echarts 6.1.0 預設字級）：
 * 標題一列：padding 5 + 字級 18 + padding 5 = 28，從 TITLE_TOP 起
 * 圖例一列：padding 5 + max(itemHeight 14, pageIconSize 15) + padding 5 = 25，從 LEGEND_TOP 起；
 *   type 'scroll' 不換行，窄畫面或長字串只會出現翻頁鈕，高度固定一列
 * grid：y 軸頂端刻度（字級 12）一半高出 grid 上緣，留 GRID_TOP − 圖例底 ≥ 6 的空間
 */
export const NET_CHART_LAYOUT = { titleTop: 4, legendTop: 40, gridTop: 80 } as const

/** 圖上的一點；time 是瀏覽器收到回應時的本地時間 */
export interface NetPoint {
  time: string
  send: number
  receive: number
}

export interface NetChartLabels {
  title: string
  send: string
  receive: string
  time: string
}

/** echarts axis tooltip 傳進 formatter 的每一列（只用到這兩個欄位） */
export interface NetTooltipParam {
  seriesName?: string
  value?: unknown
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 瀏覽器時區的 HH:mm:ss */
export function localTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 加一點並只留最後 NET_POINTS 點；x 軸用瀏覽器時間，不用伺服器回的 time；不改動傳入的陣列 */
export function appendPoint(points: NetPoint[], sample: NetworkSample, now: Date): NetPoint[] {
  return [...points, { time: localTime(now), send: sample.send, receive: sample.receive }].slice(-NET_POINTS)
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c])
}

/** 依顯示中的 series 逐列列出；echarts 以 HTML 呈現 tooltip，名稱與值先跳脫 */
export function netTooltip(params: NetTooltipParam[]): string {
  return params
    .map((p) => `${escapeHtml(String(p.seriesName ?? ''))}: ${escapeHtml(String(p.value ?? ''))} kB/s`)
    .join('<br>')
}

function lineSeries(name: string, data: number[], color: string): Record<string, unknown> {
  return {
    name,
    type: 'line',
    data,
    itemStyle: { color },
    lineStyle: { color },
    areaStyle: { color, opacity: FILL_OPACITY },
  }
}

/** 網速圖的 echarts 設定：標題、圖例、x 軸時間、y 軸 kB/s */
export function netChartOption(points: NetPoint[], labels: NetChartLabels): Record<string, unknown> {
  return {
    // 標題第一列、圖例第二列，兩者都明寫 top，任何寬度都不重疊（echarts 6 的圖例預設在底部）
    title: { text: labels.title, left: 'left', top: NET_CHART_LAYOUT.titleTop },
    tooltip: { trigger: 'axis', formatter: (params: NetTooltipParam[]) => netTooltip(params) },
    legend: { type: 'scroll', data: [labels.send, labels.receive], top: NET_CHART_LAYOUT.legendTop },
    grid: { left: 64, right: 24, top: NET_CHART_LAYOUT.gridTop, bottom: 40 },
    xAxis: { type: 'category', name: labels.time, data: points.map((p) => p.time) },
    yAxis: { type: 'value', axisLabel: { formatter: '{value} kB/s' } },
    series: [
      lineSeries(labels.send, points.map((p) => p.send), SEND_COLOR),
      lineSeries(labels.receive, points.map((p) => p.receive), RECEIVE_COLOR),
    ],
  }
}
