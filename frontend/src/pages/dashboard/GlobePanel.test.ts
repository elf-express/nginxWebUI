/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 先在這裡載入 echarts，磁碟慢時載入時間才不會算進 beforeEach 的 10 秒上限
import 'echarts/charts'
import 'echarts/components'
import 'echarts/renderers'

// GlobePanel 在模組層快取 國界資料，每個測試重新載入模組（i18n 也要跟著重新取得同一份）
let GlobePanel: typeof import('./GlobePanel.vue').default
let setMessages: typeof import('../../shared/i18n').setMessages
// 模組重置後要從同一份註冊表取得符號，才會與元件拿到的是同一個
let echartsSymbols: { MapChart: unknown; VisualMapContinuousComponent: unknown; CanvasRenderer: unknown }

const { init, use, registerMap, setOption, dispose, resize } = vi.hoisted(() => {
  const setOption = vi.fn()
  const dispose = vi.fn()
  const resize = vi.fn()
  return {
    setOption,
    dispose,
    resize,
    use: vi.fn(),
    registerMap: vi.fn(),
    init: vi.fn((_el: HTMLElement, _theme?: unknown, _options?: unknown) => ({ setOption, dispose, resize })),
  }
})
vi.mock('echarts/core', () => ({ init, use, registerMap }))

const geo = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { ISO_A2: 'TW' }, geometry: { type: 'Polygon', coordinates: [[[120, 22], [122, 22], [122, 25], [120, 22]]] } },
    {
      type: 'Feature',
      properties: { ISO_A2: 'US' },
      geometry: { type: 'MultiPolygon', coordinates: [[[[-120, 30], [-100, 30], [-100, 45], [-120, 30]]], [[[-160, 20], [-155, 20], [-155, 22], [-160, 20]]]] },
    },
    { type: 'Feature', properties: { ISO_A2: 'JP' }, geometry: { type: 'Polygon', coordinates: [[[135, 34], [138, 34], [138, 37], [135, 34]]] } },
    { type: 'Feature', properties: { ISO_A2: 'unknown' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } },
  ],
}
const fetchGeo = vi.fn()

type Country = { code: string; count: number }
type Status = 'complete' | 'partial' | 'unavailable'

const ctx = {}

let wrapper: VueWrapper

async function settle() {
  await flushPromises()
  await vi.dynamicImportSettled()
  await flushPromises()
}

async function render(countries: Country[], status: Status = 'complete', loading?: boolean) {
  wrapper = mount(GlobePanel, { props: { countries, status, loading }, attachTo: document.body })
  await settle()
}

const rankItems = () => wrapper.findAll('[data-testid="country-rank"] li')

beforeEach(async () => {
  vi.clearAllMocks()
  vi.resetModules()
  ;({ default: GlobePanel } = await import('./GlobePanel.vue'))
  ;({ setMessages } = await import('../../shared/i18n'))
  echartsSymbols = {
    MapChart: (await import('echarts/charts')).MapChart,
    VisualMapContinuousComponent: (await import('echarts/components')).VisualMapContinuousComponent,
    CanvasRenderer: (await import('echarts/renderers')).CanvasRenderer,
  }
  setMessages({})
  vi.stubGlobal('WebGLRenderingContext', function WebGLRenderingContext() {})
  fetchGeo.mockResolvedValue({ ok: true, status: 200, json: async () => geo })
  vi.stubGlobal('fetch', fetchGeo)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : null)) as never)
})
afterEach(() => {
  wrapper?.unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GlobePanel', () => {
  it('rendersLocalizedCountryRankAndPreservesMetrics', async () => {
    const i18n = await import('../../shared/i18n')
    vi.spyOn(i18n, 'getLang').mockReturnValue('zh_TW')
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US')

    await render([{ code: 'US', count: 5 }, { code: 'TW', count: 20 }, { code: 'JP', count: 5 }])

    const items = rankItems()
    expect(items.map((li) => li.get('.rank-name').text())).toEqual(['TW 台灣', 'JP 日本', 'US 美國'])
    expect(items.map((li) => li.get('.rank-count').text())).toEqual(['20', '5', '5'])
    expect(items.map((li) => li.get('.rank-share').text())).toEqual(['66.7%', '16.7%', '16.7%'])
  })

  it('ranksByCountDesc: the list is ordered by count, ties by country code', async () => {
    await render([{ code: 'US', count: 5 }, { code: 'TW', count: 20 }, { code: 'JP', count: 5 }])

    const items = rankItems()
    expect(items.map((li) => li.get('.rank-name').text())).toEqual(['TW 台湾', 'JP 日本', 'US 美国'])
    expect(items[0].get('.rank-count').text()).toBe('20')
    expect(items[0].get('.rank-share').text()).toBe('66.7%')
  })

  it('unknownLast: unknown is listed last even with the highest count', async () => {
    await render([{ code: 'unknown', count: 100 }, { code: 'TW', count: 1 }])

    const names = rankItems().map((li) => li.get('.rank-name').text())
    expect(names).toEqual(['TW 台湾', '—'])
  })

  it('emptyShowsEmptyState: no countries shows the empty text and builds no chart', async () => {
    await render([])

    expect(wrapper.get('[data-testid="globe-empty"]').text()).toBe('dashboardStr.noData')
    expect(wrapper.find('[data-testid="country-rank"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="globe-chart"]').exists()).toBe(false)
    expect(init).not.toHaveBeenCalled()
  })

  it('unavailableShowsNoZero: unavailable traffic shows no zero, no ranking numbers and no chart', async () => {
    await render([{ code: 'TW', count: 0 }], 'unavailable')

    expect(wrapper.get('[data-testid="globe-unavailable"]').text()).toBe('dashboardStr.globeUnavailable')
    expect(wrapper.find('[data-testid="country-rank"]').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/\d/)
    expect(init).not.toHaveBeenCalled()
  })

  it('chartInitFailureKeepsRanking: a chart init error keeps the ranking and explains the fallback', async () => {
    init.mockImplementationOnce(() => {
      throw new Error('canvas init failed')
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(rankItems()).toHaveLength(1)
    expect(wrapper.get('[data-testid="globe-fallback"]').text()).toBe('dashboardStr.globeFallback')
    expect(wrapper.find('[data-testid="globe-chart"]').exists()).toBe(false)
    expect(logged).toHaveBeenCalled()
  })

  it('disposesOnUnmount: the chart is disposed when the panel goes away', async () => {
    await render([{ code: 'TW', count: 3 }])
    expect(init).toHaveBeenCalledTimes(1)

    wrapper.unmount()

    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('resizesOnWindowResize: a window resize resizes the chart', async () => {
    await render([{ code: 'TW', count: 3 }])

    window.dispatchEvent(new Event('resize'))

    expect(resize).toHaveBeenCalledTimes(1)
  })

  it('resizes when the shell changes the chart container width and disconnects on unmount', async () => {
    let notify!: () => void
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback }
      observe = observe
      disconnect = disconnect
    })
    await render([{ code: 'TW', count: 3 }])
    expect(observe).toHaveBeenCalledWith(wrapper.get('[data-testid="globe-chart"]').element)

    notify()
    expect(resize).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    expect(disconnect).toHaveBeenCalledTimes(1)
    notify()
    expect(resize).toHaveBeenCalledTimes(1)
  })

  it('listIsKeyboardReachable: the scrollable ordered list takes focus once, its items are plain list items, the chart has a text label', async () => {
    setMessages({ 'dashboardStr.globeLabel': 'Requests by country: {0}' })
    await render([{ code: 'TW', count: 3 }, { code: 'US', count: 1 }])

    const list = wrapper.get('[data-testid="country-rank"]')
    expect(list.element.tagName).toBe('OL')
    expect(list.attributes('tabindex')).toBe('0')
    expect(list.attributes('aria-labelledby')).toBe('dash-country-rank')
    expect(wrapper.get('#dash-country-rank').text()).toBe('dashboardStr.countryRank')
    ;(list.element as HTMLElement).focus()
    expect(document.activeElement).toBe(list.element)
    for (const li of rankItems()) {
      expect(li.element.tagName).toBe('LI')
      expect(li.attributes('tabindex')).toBeUndefined()
    }
    const chart = wrapper.get('[data-testid="globe-chart"]')
    expect(chart.attributes('role')).toBe('img')
    expect(chart.attributes('aria-label')).toContain('TW')
  })

  it('mapColorsMatchRanking', async () => {
    setMessages({ 'dashboardStr.globeLabel': 'Requests by country: {0}' })
    await render([{ code: 'TW', count: 30 }, { code: 'US', count: 10 }, { code: 'ZZ', count: 5 }, { code: 'unknown', count: 55 }])

    expect(fetchGeo).toHaveBeenCalledTimes(1)
    expect(String(fetchGeo.mock.calls[0][0])).toContain('countries-110m.geo.json')
    const option = setOption.mock.calls[0][0]
    expect(registerMap).toHaveBeenCalledWith(option.series[0].map, geo)
    expect(use).toHaveBeenCalledWith(expect.arrayContaining([
      echartsSymbols.MapChart, echartsSymbols.VisualMapContinuousComponent, echartsSymbols.CanvasRenderer,
    ]))
    expect(option.series[0], 'mapped colour values follow the log1p request scale').toMatchObject({ type: 'map', nameProperty: 'ISO_A2',
      data: [{ name: 'TW', value: Math.log1p(30) }, { name: 'US', value: Math.log1p(10) }] })
    expect(option.visualMap).toMatchObject({ min: 0, max: Math.log1p(30), inRange: { color: ['#a8dedb', '#075456'] } })
    expect(rankItems().map(li => li.get('.rank-count').text())).toEqual(['30', '10', '5', '55'])
    expect(wrapper.get('[data-testid="globe-chart"]').attributes('aria-label')).toBe(
      'Requests by country: TW 30 (30.0%), US 10 (10.0%), ZZ 5 (5.0%), dashboardStr.countryUnknown 55 (55.0%)',
    )
    await wrapper.setProps({ countries: [{ code: 'JP', count: 1 }, { code: 'US', count: 10000 }, { code: 'TW', count: 30 }] })
    await settle()
    const skewed = setOption.mock.calls[1][0]
    expect(skewed.series[0].data).toEqual([
      { name: 'US', value: Math.log1p(10000) },
      { name: 'TW', value: Math.log1p(30) },
      { name: 'JP', value: Math.log1p(1) },
    ])
    expect(skewed.visualMap).toMatchObject({ max: Math.log1p(10000), outOfRange: { color: '#d5dfe1' } })
    expect(rankItems().map(li => [li.get('.rank-count').text(), li.get('.rank-share').text()])).toEqual([
      ['10,000', '99.7%'], ['30', '0.3%'], ['1', '<0.1%'],
    ])
  })

  it('colorScaleSeparatesMinorCountries: a log color scale keeps small countries distinguishable from zero and each other', async () => {
    const wide = {
      ...geo,
      features: [...geo.features, { type: 'Feature', properties: { ISO_A2: 'JP' }, geometry: { type: 'Polygon', coordinates: [[[130, 31], [140, 31], [140, 40], [130, 31]]] } }],
    }
    fetchGeo.mockResolvedValue({ ok: true, status: 200, json: async () => wide })
    await render([{ code: 'US', count: 10000 }, { code: 'TW', count: 30 }, { code: 'JP', count: 1 }])

    const option = setOption.mock.calls[0][0]
    const value = (name: string) => option.series[0].data.find((d: { name: string }) => d.name === name).value as number
    expect(value('US')).toBeGreaterThan(value('TW'))
    expect(value('TW')).toBeGreaterThan(value('JP'))
    expect(value('JP')).toBeGreaterThan(0)
    expect(value('TW') / option.visualMap.max).toBeGreaterThan(0.3)
    expect(rankItems().map(li => li.get('.rank-count').text())).toEqual(['10,000', '30', '1'])
  })

  it.each([
    ['not a FeatureCollection', () => ({ ok: true, status: 200, json: async () => ({ type: 'Foo' }) })],
    ['json() rejects', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json') } })],
  ])('invalid boundary JSON falls back and is not cached (%s)', async (_name, response) => {
    fetchGeo.mockResolvedValueOnce(response())
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.get('[data-testid="globe-fallback"]').text()).toBe('dashboardStr.globeFallback')
    expect(wrapper.find('[data-testid="globe-chart"]').exists()).toBe(false)
    expect(rankItems()).toHaveLength(1)
    expect(init).not.toHaveBeenCalled()
    expect(logged.mock.calls.flat().join(' ')).not.toMatch(/bad json|Foo/)
    wrapper.unmount()

    await render([{ code: 'TW', count: 3 }])
    expect(fetchGeo).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="globe-chart"]').exists()).toBe(true)
    expect(init).toHaveBeenCalledTimes(1)
  })

  it('a feature without properties is skipped and does not fail the map', async () => {
    const odd = { ...geo, features: [{ type: 'Feature', properties: null, geometry: geo.features[0].geometry }, ...geo.features] }
    fetchGeo.mockResolvedValue({ ok: true, status: 200, json: async () => odd })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(false)
    expect(init).toHaveBeenCalledTimes(1)
    expect(setOption.mock.calls[0][0].series[0].data).toEqual([{ name: 'TW', value: Math.log1p(3) }])
    expect(logged).not.toHaveBeenCalled()
  })

  it.each(['API absent', 'context unavailable'])('rendersWithoutWebgl (%s)', async (scenario) => {
    if (scenario === 'API absent') vi.stubGlobal('WebGLRenderingContext', undefined)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => type === '2d' ? ctx : null) as never)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(String(fetchGeo.mock.calls[0][0])).toContain('countries-110m.geo.json')
    expect(init).toHaveBeenCalledWith(wrapper.get('[data-testid="globe-chart"]').element, undefined, { renderer: 'canvas' })
    expect(setOption.mock.calls[0][0].series[0].type).toBe('map')
    expect(rankItems()).toHaveLength(1)
    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(false)
    expect(logged).not.toHaveBeenCalled()
  })

  it('falls back when the boundary data cannot be loaded', async () => {
    fetchGeo.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(true)
    expect(rankItems()).toHaveLength(1)
    expect(init).not.toHaveBeenCalled()
  })

  it('assetFailureKeepsRanking', async () => {
    fetchGeo.mockRejectedValueOnce(new Error('asset unavailable'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])
    expect(wrapper.get('[data-testid="globe-fallback"]').text()).toBe('dashboardStr.globeFallback')
    expect(wrapper.find('[data-testid="globe-chart"]').exists()).toBe(false)
    expect(rankItems()[0].get('.rank-count').text()).toBe('3')
    const list = wrapper.get('ol').element
    list.focus()
    expect(document.activeElement).toBe(list)
  })

  it('canvasRendererUnavailableKeepsRanking', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])
    expect(wrapper.find('[data-testid="globe-chart"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="globe-fallback"]').text()).toBe('dashboardStr.globeFallback')
    expect(rankItems()).toHaveLength(1)
    expect(init).not.toHaveBeenCalled()
  })

  it('renderFailureDisposesChartAndKeepsRanking', async () => {
    init.mockImplementationOnce(el => {
      el.appendChild(document.createElement('canvas'))
      return { setOption, dispose, resize }
    })
    setOption.mockImplementationOnce(() => { throw new Error('render failed') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(wrapper.find('canvas').exists()).toBe(false)
    expect(wrapper.find('[data-testid="globe-chart"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="globe-fallback"]').text()).toBe('dashboardStr.globeFallback')
    expect(rankItems()).toHaveLength(1)
  })

  it('redraws only when the ranking changes and reuses the chart', async () => {
    await render([{ code: 'TW', count: 3 }])
    expect(setOption).toHaveBeenCalledTimes(1)

    await wrapper.setProps({ countries: [{ code: 'TW', count: 3 }] })
    await settle()
    expect(setOption).toHaveBeenCalledTimes(1)

    await wrapper.setProps({ countries: [{ code: 'TW', count: 4 }] })
    await settle()
    expect(setOption).toHaveBeenCalledTimes(2)
    expect(init).toHaveBeenCalledTimes(1)
  })

  it('disposes the chart when the data becomes empty or unavailable', async () => {
    await render([{ code: 'TW', count: 3 }])

    await wrapper.setProps({ countries: [] })
    await settle()
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="globe-empty"]').exists()).toBe(true)

    await wrapper.setProps({ countries: [{ code: 'TW', count: 3 }] })
    await settle()
    expect(init).toHaveBeenCalledTimes(2)

    await wrapper.setProps({ status: 'unavailable' })
    await settle()
    expect(dispose).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="globe-unavailable"]').exists()).toBe(true)
  })

  it('only the latest draw builds the chart, and nothing is built after unmount', async () => {
    wrapper = mount(GlobePanel, { props: { countries: [{ code: 'TW', count: 1 }], status: 'complete' }, attachTo: document.body })
    await wrapper.setProps({ countries: [{ code: 'TW', count: 2 }] })
    await settle()
    expect(init).toHaveBeenCalledTimes(1)
    expect(setOption).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    wrapper = mount(GlobePanel, { props: { countries: [{ code: 'TW', count: 1 }], status: 'complete' }, attachTo: document.body })
    wrapper.unmount()
    await settle()
    expect(init).toHaveBeenCalledTimes(1)
  })

  it('pollingWithSameDataDoesNotRedrawMap', async () => {
    await render([{ code: 'US', count: 2 }, { code: 'TW', count: 3 }])
    expect(setOption.mock.calls[0][0].series[0].type).toBe('map')

    await wrapper.setProps({ countries: [{ code: 'TW', count: 3 }, { code: 'US', count: 2 }], status: 'partial' })
    await settle()

    expect(setOption).toHaveBeenCalledTimes(1)
    expect(init).toHaveBeenCalledTimes(1)
    expect(registerMap).toHaveBeenCalledTimes(1)
    expect(resize).not.toHaveBeenCalled()
  })

  it('fetches the boundaries once, and retries on the next mount after a failure', async () => {
    fetchGeo.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])
    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(true)
    wrapper.unmount()

    await render([{ code: 'TW', count: 3 }])
    expect(wrapper.find('[data-testid="globe-chart"]').exists()).toBe(true)
    wrapper.unmount()
    await render([{ code: 'TW', count: 3 }])

    expect(fetchGeo).toHaveBeenCalledTimes(2)
    expect(init).toHaveBeenCalledTimes(2)
  })

  it('shows loading, not unavailable, before the first snapshot', async () => {
    await render([], 'unavailable', true)

    expect(wrapper.get('[data-testid="globe-loading"]').text()).toBe('dashboardStr.loading')
    expect(wrapper.find('[data-testid="globe-unavailable"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="country-rank"]').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/\d/)
    expect(init).not.toHaveBeenCalled()

    await wrapper.setProps({ loading: false })
    expect(wrapper.find('[data-testid="globe-unavailable"]').exists()).toBe(true)
  })

  it('still falls back when disposing the broken chart throws as well', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    init.mockImplementationOnce(() => ({
      setOption: vi.fn(() => {
        throw new Error('render failed')
      }),
      dispose: vi.fn(() => {
        throw new Error('dispose failed')
      }),
      resize,
    }))
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(true)
    expect(logged).toHaveBeenCalledTimes(2)
  })

  it('shows <0.1% for a share that rounds to zero', async () => {
    await render([{ code: 'TW', count: 9999 }, { code: 'US', count: 1 }])

    expect(rankItems().map((li) => li.get('.rank-share').text())).toEqual(['100.0%', '<0.1%'])
  })

  it('stops resizing after unmount', async () => {
    await render([{ code: 'TW', count: 3 }])
    wrapper.unmount()

    window.dispatchEvent(new Event('resize'))

    expect(resize).not.toHaveBeenCalled()
  })
})

describe('globe assets', () => {
  // 假設工作目錄是 frontend（npm test 與 Maven 的 npm-test 都在 frontend 執行）
  const asset = (name: string) => resolve(process.cwd(), 'src/pages/dashboard/assets', name)

  it('the boundary file keeps only ISO_A2 codes on WGS84 polygons', () => {
    const data = JSON.parse(readFileSync(asset('countries-110m.geo.json'), 'utf8')) as {
      type: string
      features: { properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } }[]
    }
    expect(data.type).toBe('FeatureCollection')
    expect(data.features.length).toBeGreaterThan(150)
    const codes = data.features.map((f) => f.properties.ISO_A2 as string)
    for (const f of data.features) {
      expect(Object.keys(f.properties)).toEqual(['ISO_A2'])
      expect(['Polygon', 'MultiPolygon']).toContain(f.geometry.type)
    }
    expect(codes.every((c) => /^[A-Z]{2}$/.test(c) || c === 'unknown')).toBe(true)
    // Natural Earth 的 ISO_A2 對這幾國不是兩碼，改用 ISO_A2_EH
    expect(codes).toEqual(expect.arrayContaining(['FR', 'NO', 'TW', 'XK']))
    const lons = JSON.stringify(data.features.map((f) => f.geometry.coordinates)).match(/-?\d+(\.\d+)?/g)!.map(Number)
    expect(Math.max(...lons.map(Math.abs))).toBeLessThanOrEqual(180)
  })

})
