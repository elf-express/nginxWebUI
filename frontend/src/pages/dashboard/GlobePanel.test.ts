/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMessages } from '../../shared/i18n'
import GlobePanel from './GlobePanel.vue'

const { init, use, setOption, dispose, resize } = vi.hoisted(() => {
  const setOption = vi.fn()
  const dispose = vi.fn()
  const resize = vi.fn()
  return {
    setOption,
    dispose,
    resize,
    use: vi.fn(),
    init: vi.fn((_el: HTMLElement) => ({ setOption, dispose, resize })),
  }
})
vi.mock('echarts/core', () => ({ init, use }))
vi.mock('echarts-gl/lib/component/globe/install', () => ({ install: { globe: true } }))

const geo = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { ISO_A2: 'TW' }, geometry: { type: 'Polygon', coordinates: [[[120, 22], [122, 22], [122, 25], [120, 22]]] } },
    {
      type: 'Feature',
      properties: { ISO_A2: 'US' },
      geometry: { type: 'MultiPolygon', coordinates: [[[[-120, 30], [-100, 30], [-100, 45], [-120, 30]]], [[[-160, 20], [-155, 20], [-155, 22], [-160, 20]]]] },
    },
    { type: 'Feature', properties: { ISO_A2: 'unknown' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } },
  ],
}
const fetchGeo = vi.fn()

type Country = { code: string; count: number }
type Status = 'complete' | 'partial' | 'unavailable'

const ctx = {
  fillStyle: '',
  strokeStyle: '',
  globalAlpha: 1,
  clearRect: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  closePath: vi.fn(),
  fill: vi.fn(),
}

let wrapper: VueWrapper

async function settle() {
  await flushPromises()
  await vi.dynamicImportSettled()
  await flushPromises()
}

async function render(countries: Country[], status: Status = 'complete') {
  wrapper = mount(GlobePanel, { props: { countries, status }, attachTo: document.body })
  await settle()
}

const rankItems = () => wrapper.findAll('[data-testid="country-rank"] li')

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({})
  vi.stubGlobal('WebGLRenderingContext', function WebGLRenderingContext() {})
  fetchGeo.mockResolvedValue({ ok: true, status: 200, json: async () => geo })
  vi.stubGlobal('fetch', fetchGeo)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : {})) as never)
})
afterEach(() => {
  wrapper?.unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GlobePanel', () => {
  it('ranksByCountDesc: the list is ordered by count, ties by country code', async () => {
    await render([{ code: 'US', count: 5 }, { code: 'TW', count: 20 }, { code: 'JP', count: 5 }])

    const items = rankItems()
    expect(items.map((li) => li.get('.rank-name').text())).toEqual(['TW', 'JP', 'US'])
    expect(items[0].get('.rank-count').text()).toBe('20')
    expect(items[0].get('.rank-share').text()).toBe('66.7%')
  })

  it('unknownLast: unknown is listed last even with the highest count', async () => {
    await render([{ code: 'unknown', count: 100 }, { code: 'TW', count: 1 }])

    const names = rankItems().map((li) => li.get('.rank-name').text())
    expect(names).toEqual(['TW', 'dashboardStr.countryUnknown'])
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

  it('webglFailureFallsBackToList: a chart init error keeps the ranking and explains the fallback', async () => {
    init.mockImplementationOnce(() => {
      throw new Error('webgl context lost')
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

  it('listIsKeyboardReachable: the ranking is an ordered list whose items take focus, the chart has a text label', async () => {
    setMessages({ 'dashboardStr.globeLabel': 'Requests by country: {0}' })
    await render([{ code: 'TW', count: 3 }, { code: 'US', count: 1 }])

    const list = wrapper.get('[data-testid="country-rank"]')
    expect(list.element.tagName).toBe('OL')
    for (const li of rankItems()) {
      expect(li.attributes('tabindex')).toBe('0')
    }
    ;(rankItems()[1].element as HTMLElement).focus()
    expect(document.activeElement).toBe(rankItems()[1].element)
    const chart = wrapper.get('[data-testid="globe-chart"]')
    expect(chart.attributes('role')).toBe('img')
    expect(chart.attributes('aria-label')).toContain('TW')
  })

  it('paints the requested countries over the local base texture', async () => {
    setMessages({ 'dashboardStr.globeLabel': 'Requests by country: {0}' })
    await render([{ code: 'TW', count: 30 }, { code: 'US', count: 10 }, { code: 'unknown', count: 60 }])

    expect(use).toHaveBeenCalledWith({ globe: true })
    expect(fetchGeo).toHaveBeenCalledTimes(1)
    expect(String(fetchGeo.mock.calls[0][0])).toContain('countries-110m.geo.json')
    const option = setOption.mock.calls[0][0] as {
      globe: { baseTexture: string; viewControl: { autoRotate: boolean }; layers: { type: string; texture: unknown }[] }
    }
    expect(option.globe.baseTexture).toContain('world-equirect')
    expect(option.globe.layers[0].type).toBe('blend')
    expect(option.globe.layers[0].texture).toBeInstanceOf(HTMLCanvasElement)
    expect(option.globe.viewControl.autoRotate).toBe(true)
    // TW 與 US 各塗一次，unknown 沒有國界不塗
    expect(ctx.fill).toHaveBeenCalledTimes(2)
    expect(ctx.moveTo).toHaveBeenCalledTimes(3)
    expect(wrapper.get('[data-testid="globe-chart"]').attributes('aria-label')).toBe(
      'Requests by country: TW 30 (30.0%), US 10 (10.0%), dashboardStr.countryUnknown 60 (60.0%)',
    )
  })

  it('stops rotating when the user prefers reduced motion', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    await render([{ code: 'TW', count: 3 }])

    const option = setOption.mock.calls[0][0] as { globe: { viewControl: { autoRotate: boolean } } }
    expect(option.globe.viewControl.autoRotate).toBe(false)
  })

  it('without WebGL it shows the ranking and the fallback note, quietly', async () => {
    vi.stubGlobal('WebGLRenderingContext', undefined)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(true)
    expect(rankItems()).toHaveLength(1)
    expect(init).not.toHaveBeenCalled()
    expect(fetchGeo).not.toHaveBeenCalled()
    expect(logged).not.toHaveBeenCalled()
  })

  it('a WebGL context that cannot be created falls back as well', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? ctx : null)) as never)
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(true)
    expect(init).not.toHaveBeenCalled()
  })

  it('falls back when the boundary data cannot be loaded', async () => {
    fetchGeo.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(true)
    expect(rankItems()).toHaveLength(1)
    expect(init).not.toHaveBeenCalled()
  })

  it('falls back when no 2d canvas is available for the data layer', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? null : {})) as never)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(true)
    expect(init).not.toHaveBeenCalled()
  })

  it('falls back and disposes when echarts-gl reports it has no WebGL renderer', async () => {
    init.mockImplementationOnce((el: HTMLElement) => {
      const notice = document.createElement('div')
      notice.className = 'ecgl-nowebgl'
      el.appendChild(notice)
      return { setOption, dispose, resize }
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render([{ code: 'TW', count: 3 }])

    expect(wrapper.find('[data-testid="globe-fallback"]').exists()).toBe(true)
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.ecgl-nowebgl').exists()).toBe(false)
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
})

describe('globe assets', () => {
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

  it('the base texture is a 2:1 PNG', () => {
    const png = readFileSync(asset('world-equirect.png'))
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
    expect(png.readUInt32BE(16)).toBe(2048)
    expect(png.readUInt32BE(20)).toBe(1024)
  })
})
