import { describe, expect, it } from 'vitest'
import { NET_POINTS, RECEIVE_COLOR, SEND_COLOR, appendPoint, localTime, netChartOption, netTooltip } from './netChart'

const labels = { title: 'Network statistics', send: 'Send', receive: 'Receive', time: 'Time' }
const at = (h: number, m: number, s: number) => new Date(2026, 11, 25, h, m, s)

describe('netChart constants', () => {
  it('keeps ten points and uses the spec colours', () => {
    expect(NET_POINTS).toBe(10)
    expect(SEND_COLOR).toBe('rgba(108,80,243)')
    expect(RECEIVE_COLOR).toBe('rgba(0,202,149)')
  })
})

describe('localTime', () => {
  it('formats the browser local time as HH:mm:ss with zero padding', () => {
    expect(localTime(at(3, 4, 5))).toBe('03:04:05')
    expect(localTime(at(23, 59, 0))).toBe('23:59:00')
  })
})

describe('appendPoint', () => {
  it('uses the browser time instead of the server time', () => {
    const points = appendPoint([], { send: 1.5, receive: 2, time: '00:00:00' }, at(13, 14, 15))

    expect(points).toEqual([{ time: '13:14:15', send: 1.5, receive: 2 }])
  })

  it('keeps only the last ten points without changing the input', () => {
    let points: ReturnType<typeof appendPoint> = []
    for (let i = 0; i < 12; i++) {
      points = appendPoint(points, { send: i, receive: i * 10, time: '00:00:00' }, at(10, 0, i))
    }

    expect(points).toHaveLength(NET_POINTS)
    expect(points[0]).toEqual({ time: '10:00:02', send: 2, receive: 20 })
    expect(points[9]).toEqual({ time: '10:00:11', send: 11, receive: 110 })

    const before = points.slice()
    const next = appendPoint(points, { send: 99, receive: 99, time: '00:00:00' }, at(10, 0, 12))
    expect(points).toEqual(before)
    expect(next).toHaveLength(NET_POINTS)
    expect(next[9].send).toBe(99)
  })
})

describe('netTooltip', () => {
  it('lists every visible series in order', () => {
    expect(netTooltip([
      { seriesName: 'Send', value: 1.5 },
      { seriesName: 'Receive', value: 2 },
    ])).toBe('Send: 1.5 kB/s<br>Receive: 2 kB/s')
  })

  it('lists only the series that is still shown', () => {
    expect(netTooltip([{ seriesName: 'Receive', value: 3.25 }])).toBe('Receive: 3.25 kB/s')
    expect(netTooltip([])).toBe('')
  })

  it('tooltip escapes names', () => {
    const text = netTooltip([{ seriesName: '<img src=x onerror=alert(1)>&"\'', value: 1 }])

    expect(text).toBe('&lt;img src=x onerror=alert(1)&gt;&amp;&quot;&#39;: 1 kB/s')
    expect(text).not.toContain('<img')
  })
})

describe('netChartOption', () => {
  const points = [
    { time: '10:00:00', send: 1, receive: 2 },
    { time: '10:00:02', send: 3, receive: 4 },
  ]

  it('has the title, legend, axes and both series', () => {
    const option = netChartOption(points, labels) as Record<string, any>

    expect(option.title).toMatchObject({ text: 'Network statistics' })
    expect(option.legend).toMatchObject({ data: ['Send', 'Receive'] })
    expect(option.xAxis).toMatchObject({ type: 'category', name: 'Time', data: ['10:00:00', '10:00:02'] })
    expect(option.yAxis).toMatchObject({ type: 'value', axisLabel: { formatter: '{value} kB/s' } })
    expect(option.series).toHaveLength(2)
    expect(option.series[0]).toMatchObject({ name: 'Send', type: 'line', data: [1, 3] })
    expect(option.series[1]).toMatchObject({ name: 'Receive', type: 'line', data: [2, 4] })
  })

  // 高度來源：echarts 6.1.0 預設值（TitleModel／LegendModel／ScrollableLegendModel 的 defaultOption、globalDefault 的字級）
  /** 標題：padding 5 + textStyle.fontSize 18 + padding 5 */
  const TITLE_HEIGHT = 5 + 18 + 5
  /** 圖例一列：padding 5 + max(itemHeight 14, pageIconSize 15) + padding 5 */
  const LEGEND_HEIGHT = 5 + Math.max(14, 15) + 5
  /** y 軸頂端刻度（字級 12）置中在 grid 上緣，高出一半 */
  const Y_LABEL_HALF = 12 / 2

  it('keeps the legend at the top like the legacy page', () => {
    const option = netChartOption(points, labels) as Record<string, any>

    expect(option.legend.top).toBe(40)
  })

  it('stacks title, legend and grid without overlap at any width', () => {
    const option = netChartOption(points, labels) as Record<string, any>

    // 標題第一列、圖例第二列；scroll 圖例不換行，高度固定一列
    expect(option.legend.type).toBe('scroll')
    expect(option.title.top + TITLE_HEIGHT).toBeLessThanOrEqual(option.legend.top)
    expect(option.legend.top + LEGEND_HEIGHT + Y_LABEL_HALF).toBeLessThanOrEqual(option.grid.top)
  })

  it('colours each line and fills it at 0.3 opacity', () => {
    const option = netChartOption(points, labels) as Record<string, any>

    for (const [series, color] of [[option.series[0], SEND_COLOR], [option.series[1], RECEIVE_COLOR]]) {
      expect(series.itemStyle).toMatchObject({ color })
      expect(series.lineStyle).toMatchObject({ color })
      expect(series.areaStyle).toMatchObject({ color, opacity: 0.3 })
    }
  })

  it('uses the per-series tooltip on the axis', () => {
    const option = netChartOption(points, labels) as Record<string, any>
    const params = [{ seriesName: 'Receive', value: 4 }]

    expect(option.tooltip.trigger).toBe('axis')
    expect(option.tooltip.formatter(params)).toBe(netTooltip(params))
  })

  it('draws an empty chart before the first sample', () => {
    const option = netChartOption([], labels) as Record<string, any>

    expect(option.xAxis.data).toEqual([])
    expect(option.series[0].data).toEqual([])
    expect(option.series[1].data).toEqual([])
  })
})
