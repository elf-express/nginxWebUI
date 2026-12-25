import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import NetChart from './NetChart.vue'
import { NETWORK_DELAY_MS } from './poller'
import type { NetworkSample } from './types'

const { fetchNetwork } = vi.hoisted(() => ({ fetchNetwork: vi.fn() }))
vi.mock('./api', () => ({ fetchNetwork }))
const { init, use, setOption, resize, dispose } = vi.hoisted(() => {
  const setOption = vi.fn()
  const resize = vi.fn()
  const dispose = vi.fn()
  return { setOption, resize, dispose, use: vi.fn(), init: vi.fn((_el: HTMLElement) => ({ setOption, resize, dispose })) }
})
vi.mock('echarts/core', () => ({ use, init }))
vi.mock('echarts/charts', () => ({ LineChart: { name: 'LineChart' } }))
vi.mock('echarts/components', () => ({
  GridComponent: { name: 'GridComponent' },
  LegendComponent: { name: 'LegendComponent' },
  TitleComponent: { name: 'TitleComponent' },
  TooltipComponent: { name: 'TooltipComponent' },
}))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: { name: 'CanvasRenderer' } }))

const labels: Record<string, string> = {
  'monitorStr.netStatistics': 'Network',
  'monitorStr.send': 'Send',
  'monitorStr.receive': 'Receive',
  'monitorStr.time': 'Time',
  'monitorStr.netChartLabel': 'Network: send {0} kB/s, receive {1} kB/s',
  'spaStr.loadFailed': 'Failed to load',
  'spaStr.reload': 'Reload',
}

/** jsdom 沒有 ResizeObserver：記下 callback 讓測試手動觸發 */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  observed: Element[] = []
  disconnect = vi.fn()
  constructor(readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this)
  }
  observe(target: Element) {
    this.observed.push(target)
  }
  unobserve() {}
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => (resolve = res))
  return { promise, resolve }
}

const sample = (n: number): NetworkSample => ({ send: n, receive: n + 0.25, time: '00:00:00' })

let wrapper: VueWrapper
let hidden = false

async function render() {
  wrapper = mount(NetChart, { attachTo: document.body })
  await flushPromises()
}
const chart = () => wrapper.get('[data-testid="net-chart"]')
const reloadButton = () => wrapper.find('[data-testid="network-reload"]')
interface ChartOption {
  title: unknown
  legend: unknown
  xAxis: unknown
  yAxis: unknown
  series: { name: string; data: number[] }[]
}
const lastOption = () => setOption.mock.calls.at(-1)?.[0] as ChartOption

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 0, 1, 13, 5, 9))
  vi.clearAllMocks()
  FakeResizeObserver.instances = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  setMessages(labels)
  let n = 0
  fetchNetwork.mockImplementation(async () => sample(++n))
})
afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setMessages({})
  document.body.innerHTML = ''
})

describe('NetChart', () => {
  it('container is an image 500px high and the chart is initialised on it', async () => {
    await render()

    expect(chart().attributes('role')).toBe('img')
    expect((chart().element as HTMLElement).style.height).toBe('500px')
    expect(init).toHaveBeenCalledTimes(1)
    expect(init.mock.calls[0][0]).toBe(chart().element)
  })

  it('registers only the echarts parts it uses', async () => {
    await render()

    const parts = (use.mock.calls.flat(2) as { name: string }[]).map((part) => part.name).sort()
    expect(parts).toEqual(['CanvasRenderer', 'GridComponent', 'LegendComponent', 'LineChart', 'TitleComponent', 'TooltipComponent'])
  })

  it('option has the title, legend, browser time and kB/s axis', async () => {
    await render()

    const option = lastOption()
    expect(option.title).toMatchObject({ text: 'Network' })
    expect(option.legend).toEqual({ type: 'scroll', data: ['Send', 'Receive'], top: 40 })
    expect(option.xAxis).toMatchObject({ name: 'Time', data: ['13:05:09'] })
    expect(option.yAxis).toMatchObject({ axisLabel: { formatter: '{value} kB/s' } })
    expect(option.series.map((s) => [s.name, s.data])).toEqual([
      ['Send', [1]],
      ['Receive', [1.25]],
    ])
  })

  it('aria label and data attributes follow the latest point', async () => {
    await render()

    expect(chart().attributes('aria-label')).toBe('Network: send 1 kB/s, receive 1.25 kB/s')
    expect(chart().attributes('data-point-count')).toBe('1')
    expect(chart().attributes('data-last-time')).toBe('13:05:09')
  })

  it('keeps only the last ten points', async () => {
    await render()

    for (let i = 0; i < 11; i++) await vi.advanceTimersByTimeAsync(NETWORK_DELAY_MS)

    expect(fetchNetwork).toHaveBeenCalledTimes(12)
    expect(chart().attributes('data-point-count')).toBe('10')
    expect(lastOption().series[0].data).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(chart().attributes('aria-label')).toBe('Network: send 12 kB/s, receive 12.25 kB/s')
  })

  it('resizes the chart when the container resizes', async () => {
    await render()
    const observer = FakeResizeObserver.instances[0]
    expect(observer.observed).toContain(chart().element)

    observer.callback([], observer as unknown as ResizeObserver)

    expect(resize).toHaveBeenCalledTimes(1)
  })

  it('unmount stops polling and disposes', async () => {
    await render()
    const observer = FakeResizeObserver.instances[0]
    const mounted = wrapper
    wrapper = undefined as unknown as VueWrapper

    mounted.unmount()

    expect(dispose).toHaveBeenCalledTimes(1)
    expect(observer.disconnect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchNetwork).toHaveBeenCalledTimes(1)
  })

  it('network failure shows the error with reload and stops polling', async () => {
    fetchNetwork.mockRejectedValue(new ApiError('', 500))
    await render()

    const alert = wrapper.get('[data-testid="network-error"]')
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('Failed to load')
    expect(reloadButton().text()).toBe('Reload')
    await vi.advanceTimersByTimeAsync(6000)
    expect(fetchNetwork).toHaveBeenCalledTimes(1)
  })

  it('reload restarts polling after a failure', async () => {
    fetchNetwork.mockRejectedValueOnce(new ApiError('', 500)).mockResolvedValue(sample(5))
    await render()

    await reloadButton().trigger('click')
    await flushPromises()

    expect(fetchNetwork).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="network-error"]').exists()).toBe(false)
    expect(chart().attributes('data-point-count')).toBe('1')
  })

  it('reload shows only after failure and sends once on double click', async () => {
    // Arrange
    const pending = deferred<NetworkSample>()
    fetchNetwork.mockReset()
    fetchNetwork.mockResolvedValueOnce(sample(1)).mockRejectedValueOnce(new ApiError('')).mockReturnValueOnce(pending.promise)
    await render()
    expect(reloadButton().exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(NETWORK_DELAY_MS)
    expect(fetchNetwork).toHaveBeenCalledTimes(2)
    const button = reloadButton()
    expect(button.exists()).toBe(true)

    // Act
    ;(button.element as HTMLButtonElement).click()
    ;(button.element as HTMLButtonElement).click()
    await flushPromises()

    // Assert
    expect(fetchNetwork).toHaveBeenCalledTimes(3)
    expect(reloadButton().exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(10000)
    expect(fetchNetwork).toHaveBeenCalledTimes(3)
  })

  it('session expiry shows no error', async () => {
    fetchNetwork.mockRejectedValue(new SessionExpiredError(''))
    await render()

    expect(wrapper.find('[data-testid="network-error"]').exists()).toBe(false)
  })

  it('visibility change pauses and resumes polling', async () => {
    await render()
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))

    await vi.advanceTimersByTimeAsync(10000)
    expect(fetchNetwork).toHaveBeenCalledTimes(1)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchNetwork).toHaveBeenCalledTimes(2)
  })
})
