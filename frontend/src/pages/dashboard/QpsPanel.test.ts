import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { formatTime } from '../crowdsecGuard/view'
import QpsPanel from './QpsPanel.vue'
import type { QpsSection } from './model'

const { fetchQps, retryQps, disableQps, abortQps, init, setOption, dispose, resize } = vi.hoisted(() => {
  const setOption = vi.fn()
  const dispose = vi.fn()
  const resize = vi.fn()
  return {
    fetchQps: vi.fn(),
    retryQps: vi.fn(),
    disableQps: vi.fn(),
    abortQps: vi.fn(),
    setOption,
    dispose,
    resize,
    init: vi.fn(() => ({ setOption, dispose, resize })),
  }
})
vi.mock('./api', () => ({ fetchQps, retryQps, disableQps, abortQps }))
vi.mock('echarts/core', () => ({ use: vi.fn(), init }))
vi.mock('echarts/charts', () => ({ LineChart: {} }))
vi.mock('echarts/components', () => ({ GridComponent: {}, TooltipComponent: {} }))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }))

const labels: Record<string, string> = {
  'dashboardStr.qps': 'QPS',
  'dashboardStr.qpsScope': 'All sites (this instance)',
  'dashboardStr.qpsNote': 'Average over the last {0} s',
  'dashboardStr.qpsTrendLabel': 'QPS latest {0}, {1} to {2}',
  'dashboardStr.qpsRetry': 'Retry',
  'dashboardStr.qpsDisable': 'Disable monitoring',
  'dashboardStr.qpsDisableConfirm': 'Disable QPS monitoring?',
  'dashboardStr.qpsActionFailed': 'The action failed',
  'dashboardStr.qpsReason_applyFailed': 'Applying failed',
  'dashboardStr.qpsReason_disabled': 'QPS monitoring is disabled',
  'dashboardStr.qpsReason_warmingUp': 'Collecting samples',
  'dashboardStr.qpsReason_remoteNode': 'Viewing a remote node',
  'dashboardStr.qpsReason_error': 'QPS could not be read',
  'commonStr.close': 'Close',
}

const series = [{ at: 1000 }, { at: 6000, rate: 2 }, { at: 11000 }, { at: 16000, rate: 3.5 }]
const complete = (rate = 12.3, windowSeconds = 60): QpsSection => ({
  status: 'complete',
  reason: '',
  observedFrom: 1000,
  observedTo: 61000,
  data: { scope: 'instance', includesMonitorRequests: true, windowSeconds, rate, series },
})
const unavailable = (reason: string): QpsSection => ({ status: 'unavailable', reason })

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

let wrapper: VueWrapper
const value = () => wrapper.get('[data-testid="qps-value"]').text()

/** 既有案例以超管身分渲染（E-624 起重試與停用限超管） */
async function render(props: { canManage?: boolean } = { canManage: true }) {
  wrapper = mount(QpsPanel, { attachTo: document.body, props })
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  setMessages(labels)
  fetchQps.mockResolvedValue(complete())
})
afterEach(() => {
  wrapper?.unmount()
  vi.restoreAllMocks()
  vi.useRealTimers()
  setMessages({})
  document.body.innerHTML = ''
})

describe('QpsPanel', () => {
  it('shows the rate with two decimals, the actual window and the site-wide label', async () => {
    fetchQps.mockResolvedValue(complete(1234.5, 61.25))
    await render()

    expect(fetchQps).toHaveBeenCalledTimes(1)
    expect(fetchQps).toHaveBeenCalledWith()
    expect(wrapper.get('h2').text()).toBe('QPS')
    expect(value()).toBe('1,234.50')
    expect(wrapper.get('[data-testid="qps-note"]').text()).toBe('Average over the last 61.25 s')
    expect(wrapper.get('[data-testid="qps-scope"]').text()).toBe('All sites (this instance)')
    expect(wrapper.find('[data-testid="qps-reason"]').exists()).toBe(false)
  })

  it('shows loading until the first response', async () => {
    const first = deferred<QpsSection>()
    fetchQps.mockReturnValueOnce(first.promise)
    await render()

    expect(value()).toBe('—')
    expect(wrapper.get('[data-testid="qps-loading"]').attributes('role')).toBe('status')
    expect(wrapper.find('[data-testid="qps-retry"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="qps-disable"]').exists()).toBe(false)

    first.resolve(complete())
    await flushPromises()
    expect(value()).toBe('12.30')
  })

  it('a real zero is shown as 0.00 while a missing value is a dash with a reason', async () => {
    fetchQps.mockResolvedValue(complete(0))
    await render()
    expect(value()).toBe('0.00')

    fetchQps.mockResolvedValue({ ...complete(), data: { ...complete().data!, rate: null as unknown as number } })
    await vi.advanceTimersByTimeAsync(5_000)

    expect(value()).toBe('—')
    expect(wrapper.get('[data-testid="qps-reason"]').text()).toBe('QPS could not be read')
  })

  it('unavailable shows a dash and the reason, never a number, and draws no chart', async () => {
    const cases: [string, string][] = [
      ['warmingUp', 'Collecting samples'],
      ['disabled', 'QPS monitoring is disabled'],
      ['surprise', 'QPS could not be read'],
    ]
    for (const [reason, text] of cases) {
      fetchQps.mockResolvedValue(unavailable(reason))
      await render()

      expect(value()).toBe('—')
      expect(wrapper.get('[data-testid="qps-reason"]').text()).toBe(text)
      expect(wrapper.find('[data-testid="qps-note"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="qps-trend"]').isVisible()).toBe(false)
      expect(wrapper.find('[data-testid="qps-no-trend"]').exists()).toBe(true)
      wrapper.unmount()
    }
    expect(init).not.toHaveBeenCalled()
  })

  it('draws the 15 minute curve with gaps left empty and a text alternative', async () => {
    await render()

    expect(init).toHaveBeenCalledTimes(1)
    const option = setOption.mock.calls[0][0] as { series: { data: [number, number | string][]; connectNulls: boolean }[] }
    expect(option.series[0].data).toEqual([[1000, '-'], [6000, 2], [11000, '-'], [16000, 3.5]])
    expect(option.series[0].connectNulls).toBe(false)
    const trend = wrapper.get('[data-testid="qps-trend"]')
    expect(trend.isVisible()).toBe(true)
    expect(trend.attributes('role')).toBe('img')
    expect(trend.attributes('aria-label')).toBe(`QPS latest 3.50, ${formatTime(1000)} to ${formatTime(16000)}`)

    window.dispatchEvent(new Event('resize'))
    expect(resize).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('a chart failure keeps the number', async () => {
    setOption.mockImplementationOnce(() => {
      throw new Error('canvas failed')
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render()

    expect(value()).toBe('12.30')
    expect(logged).toHaveBeenCalledTimes(1)
  })

  it('polls every five seconds, skips while hidden, catches up when visible and stops after unmount', async () => {
    await render()
    expect(fetchQps).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(fetchQps).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchQps).toHaveBeenCalledTimes(2)

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetchQps).toHaveBeenCalledTimes(2)

    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(fetchQps).toHaveBeenCalledTimes(3)

    // 剛載入過，再次切回可見不重複載入
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(fetchQps).toHaveBeenCalledTimes(3)

    wrapper.unmount()
    expect(abortQps).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(fetchQps).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a failed poll replaces the old number with a dash and a generic reason', async () => {
    await render()
    expect(value()).toBe('12.30')

    fetchQps.mockRejectedValueOnce(new Error('java.net.ConnectException 127.0.0.1:18081'))
    await vi.advanceTimersByTimeAsync(5_000)

    expect(value()).toBe('—')
    expect(wrapper.get('[data-testid="qps-reason"]').text()).toBe('QPS could not be read')
    expect(wrapper.text()).not.toContain('ConnectException')
  })

  it('aborted polls and session expiry leave the current value alone', async () => {
    await render()

    fetchQps.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(value()).toBe('12.30')

    fetchQps.mockRejectedValueOnce(new SessionExpiredError('x'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(value()).toBe('12.30')
  })

  it('retry posts once even when clicked twice, pauses polling and shows the new section', async () => {
    fetchQps.mockResolvedValue(unavailable('applyFailed'))
    const pending = deferred<QpsSection>()
    retryQps.mockReturnValueOnce(pending.promise)
    await render()
    expect(wrapper.get('[data-testid="qps-reason"]').text()).toBe('Applying failed')

    const retry = wrapper.get('[data-testid="qps-retry"]')
    expect(retry.element.tagName).toBe('BUTTON')
    expect(retry.attributes('type')).toBe('button')
    await retry.trigger('click')
    await retry.trigger('click')
    await flushPromises()

    expect(retryQps).toHaveBeenCalledTimes(1)
    expect(abortQps).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="qps-retry"]').classes()).toContain('ant-btn-loading')
    expect(wrapper.get('[data-testid="qps-disable"]').attributes('disabled')).toBeDefined()
    // 動作進行中不輪詢
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(1)

    pending.resolve(complete())
    await flushPromises()

    expect(value()).toBe('12.30')
    expect(wrapper.find('[data-testid="qps-retry"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="qps-disable"]').attributes('disabled')).toBeUndefined()
  })

  it('a poll that was in flight when an action started cannot overwrite its result', async () => {
    fetchQps.mockResolvedValue(unavailable('applyFailed'))
    await render()
    const stale = deferred<QpsSection>()
    fetchQps.mockReturnValueOnce(stale.promise)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(2)

    retryQps.mockResolvedValueOnce(complete())
    await wrapper.get('[data-testid="qps-retry"]').trigger('click')
    await flushPromises()
    expect(value()).toBe('12.30')

    stale.resolve(unavailable('applyFailed'))
    await flushPromises()
    expect(value()).toBe('12.30')
  })

  it('disable asks for confirmation, then posts and shows the disabled state with retry', async () => {
    let confirmProps: Parameters<typeof Modal.confirm>[0] | undefined
    vi.spyOn(Modal, 'confirm').mockImplementation((props) => {
      confirmProps = props
      return { destroy: vi.fn(), update: vi.fn() } as unknown as ReturnType<typeof Modal.confirm>
    })
    disableQps.mockResolvedValue(unavailable('disabled'))
    await render()

    const disable = wrapper.get('[data-testid="qps-disable"]')
    expect(disable.attributes('type')).toBe('button')
    await disable.trigger('click')

    expect(confirmProps?.title).toBe('Disable QPS monitoring?')
    expect(confirmProps?.okText).toBe('Disable monitoring')
    expect(confirmProps?.cancelText).toBe('Close')
    expect(disableQps).not.toHaveBeenCalled()

    await confirmProps?.onOk?.()
    await flushPromises()

    expect(disableQps).toHaveBeenCalledTimes(1)
    expect(value()).toBe('—')
    expect(wrapper.get('[data-testid="qps-reason"]').text()).toBe('QPS monitoring is disabled')
    expect(wrapper.find('[data-testid="qps-disable"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="qps-retry"]').exists()).toBe(true)
  })

  it('a remote node offers neither retry nor disable', async () => {
    fetchQps.mockResolvedValue(unavailable('remoteNode'))
    await render()

    expect(value()).toBe('—')
    expect(wrapper.get('[data-testid="qps-reason"]').text()).toBe('Viewing a remote node')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('without canManage hides retry and disable', async () => {
    // applyFailed 時重試與停用都成立；disabled 時重試成立
    for (const [reason, text] of [['applyFailed', 'Applying failed'], ['disabled', 'QPS monitoring is disabled']]) {
      for (const props of [{}, { canManage: false }]) {
        fetchQps.mockResolvedValue(unavailable(reason))
        await render(props)

        const label = `${reason} ${JSON.stringify(props)}`
        expect(value(), label).toBe('—')
        expect(wrapper.get('[data-testid="qps-reason"]').text(), label).toBe(text)
        expect(wrapper.find('[data-testid="qps-retry"]').exists(), label).toBe(false)
        expect(wrapper.find('[data-testid="qps-disable"]').exists(), label).toBe(false)
        expect(wrapper.findAll('button'), label).toHaveLength(0)
      }
    }
  })

  it('a failed action shows a fixed message, never the raw error, and polling continues', async () => {
    fetchQps.mockResolvedValue(unavailable('applyFailed'))
    retryQps.mockRejectedValueOnce(new ApiError('java.io.IOException /etc/nginx/nginx.conf'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render()

    await wrapper.get('[data-testid="qps-retry"]').trigger('click')
    await flushPromises()

    const error = wrapper.get('[data-testid="qps-action-error"]')
    expect(error.text()).toBe('The action failed')
    expect(error.attributes('role')).toBe('alert')
    expect(wrapper.text()).not.toContain('nginx.conf')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(2)
  })

  it('the action failure message clears once a poll shows QPS available', async () => {
    fetchQps.mockResolvedValue(unavailable('applyFailed'))
    retryQps.mockRejectedValueOnce(new ApiError('x'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render()

    await wrapper.get('[data-testid="qps-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="qps-action-error"]').exists()).toBe(true)

    fetchQps.mockResolvedValue(complete())
    await vi.advanceTimersByTimeAsync(5_000)
    expect(value()).toBe('12.30')
    expect(wrapper.find('[data-testid="qps-action-error"]').exists()).toBe(false)
  })

  it('the action failure message clears when a poll returns a different reason', async () => {
    fetchQps.mockResolvedValue(unavailable('applyFailed'))
    retryQps.mockRejectedValueOnce(new ApiError('x'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render()

    await wrapper.get('[data-testid="qps-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="qps-action-error"]').exists()).toBe(true)

    fetchQps.mockResolvedValue(unavailable('disabled'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(wrapper.find('[data-testid="qps-action-error"]').exists()).toBe(false)
  })

  it('the action failure message stays while polls return the same reason or fail', async () => {
    fetchQps.mockResolvedValue(unavailable('applyFailed'))
    retryQps.mockRejectedValueOnce(new ApiError('x'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render()

    await wrapper.get('[data-testid="qps-retry"]').trigger('click')
    await flushPromises()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="qps-action-error"]').text()).toBe('The action failed')

    // 讀取失敗不算成功取得資料，提示保留
    fetchQps.mockRejectedValueOnce(new Error('boom'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(3)
    expect(wrapper.get('[data-testid="qps-reason"]').text()).toBe('QPS could not be read')
    expect(wrapper.get('[data-testid="qps-action-error"]').text()).toBe('The action failed')
  })

  it('a poll is skipped while the previous request is still in flight, without aborting it', async () => {
    await render()
    const slow = deferred<QpsSection>()
    fetchQps.mockReturnValueOnce(slow.promise)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(15_000)
    expect(fetchQps).toHaveBeenCalledTimes(2)
    expect(abortQps).not.toHaveBeenCalled()

    slow.resolve(complete(4))
    await flushPromises()
    expect(value()).toBe('4.00')

    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(3)
  })

  it('polling resumes after an action even if the poll it invalidated never settles', async () => {
    fetchQps.mockResolvedValue(unavailable('applyFailed'))
    await render()
    const stale = deferred<QpsSection>()
    fetchQps.mockReturnValueOnce(stale.promise)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(2)

    retryQps.mockResolvedValueOnce(unavailable('applyFailed'))
    await wrapper.get('[data-testid="qps-retry"]').trigger('click')
    await flushPromises()
    expect(abortQps).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchQps).toHaveBeenCalledTimes(3)
  })

  it('the component itself ignores a second action started in the same tick', async () => {
    fetchQps.mockResolvedValue(unavailable('applyFailed'))
    const pending = deferred<QpsSection>()
    retryQps.mockReturnValueOnce(pending.promise)
    await render()

    // 同一個 tick 連按兩次：按鈕還沒重繪成 loading，只能靠元件自己的進行中判斷
    const retry = wrapper.get('[data-testid="qps-retry"]').element as HTMLButtonElement
    retry.click()
    retry.click()
    expect(retryQps).toHaveBeenCalledTimes(1)

    pending.resolve(complete())
    await flushPromises()
  })

  it('confirming disable twice in the same tick posts once', async () => {
    let confirmProps: Parameters<typeof Modal.confirm>[0] | undefined
    vi.spyOn(Modal, 'confirm').mockImplementation((props) => {
      confirmProps = props
      return { destroy: vi.fn(), update: vi.fn() } as unknown as ReturnType<typeof Modal.confirm>
    })
    const pending = deferred<QpsSection>()
    disableQps.mockReturnValueOnce(pending.promise)
    await render()

    await wrapper.get('[data-testid="qps-disable"]').trigger('click')
    void confirmProps?.onOk?.()
    void confirmProps?.onOk?.()
    expect(disableQps).toHaveBeenCalledTimes(1)

    pending.resolve(unavailable('disabled'))
    await flushPromises()
  })

  it('removes its resize listener on unmount', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    await render()

    const added = add.mock.calls.filter(([type]) => type === 'resize').map(([, listener]) => listener)
    expect(added).toHaveLength(1)
    wrapper.unmount()
    expect(remove.mock.calls.some(([type, listener]) => type === 'resize' && listener === added[0])).toBe(true)
  })

  it('session expiry during an action stays quiet (http.ts redirects)', async () => {
    fetchQps.mockResolvedValue(unavailable('disabled'))
    retryQps.mockRejectedValueOnce(new SessionExpiredError('x'))
    await render()

    await wrapper.get('[data-testid="qps-retry"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="qps-action-error"]').exists()).toBe(false)
  })
})

describe('QpsPanel curve sizing', () => {
  const observers: Observer[] = []
  class Observer {
    observe = vi.fn((el: Element) => { this.targets.add(el) })
    targets = new Set<Element>()
    disconnect = vi.fn()
    constructor(readonly callback: ResizeObserverCallback) {
      observers.push(this)
    }
  }

  beforeEach(() => {
    observers.length = 0
    vi.stubGlobal('ResizeObserver', Observer)
  })

  const watching = (el: Element) => observers.filter(o => o.targets.has(el))
  const count = (el: Element) => observers.flatMap(o => o.observe.mock.calls).filter(([target]) => target === el).length

  function notify(el: Element) {
    const width = 400
    const height = 180
    Object.defineProperties(el, {
      clientWidth: { configurable: true, value: width },
      offsetWidth: { configurable: true, value: width },
      clientHeight: { configurable: true, value: height },
      offsetHeight: { configurable: true, value: height },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect(0, 0, width, height) },
    })
    // Deliver queued notifications even after disconnect.
    for (const observer of watching(el)) {
      observer.callback([{ target: el, contentRect: { width, height } } as ResizeObserverEntry],
        observer as unknown as ResizeObserver)
    }
  }

  const trend = () => wrapper.get('[data-testid="qps-trend"]').element
  afterEach(() => { vi.unstubAllGlobals() })

  // R8
  it('observes the curve container and resizes the chart when it changes', async () => {
    await render()
    const el = trend()
    expect(count(el)).toBeGreaterThan(0)
    const before = resize.mock.calls.length

    notify(el)

    expect(resize.mock.calls.length).toBeGreaterThan(before)
  })

  // R9
  it('stops observing before disposing the curve and ignores a late size notification', async () => {
    // Arrange
    await render()
    const el = trend()
    expect(count(el)).toBeGreaterThan(0)

    // Act
    wrapper.unmount()

    // Assert
    for (const observer of watching(el)) {
      expect(observer.disconnect).toHaveBeenCalledTimes(1)
      expect(observer.disconnect.mock.invocationCallOrder[0]).toBeLessThan(dispose.mock.invocationCallOrder[0])
    }
    const before = resize.mock.calls.length

    // Act
    notify(el)

    // Assert
    expect(resize).toHaveBeenCalledTimes(before)
  })

  // K4
  it('works without ResizeObserver: the curve draws and still resizes on window resize and on the next poll', async () => {
    // Arrange
    vi.stubGlobal('ResizeObserver', undefined)
    const error = vi.spyOn(console, 'error')

    // Act
    await render()

    // Assert
    expect(value()).toBe('12.30')
    expect(init).toHaveBeenCalledTimes(1)
    expect(setOption).toHaveBeenCalledTimes(1)
    expect(setOption.mock.calls[0][0].series[0].data).toEqual([[1000, '-'], [6000, 2], [11000, '-'], [16000, 3.5]])

    // Act
    window.dispatchEvent(new Event('resize'))

    // Assert
    expect(resize).toHaveBeenCalledTimes(1)

    // Act
    await vi.advanceTimersByTimeAsync(5_000)

    // Assert
    expect(resize).toHaveBeenCalledTimes(2)
    expect(setOption).toHaveBeenCalledTimes(2)
    expect(error).not.toHaveBeenCalled()
  })

  // C4
  it('starts observing the curve first drawn by a later poll', async () => {
    fetchQps.mockResolvedValueOnce(unavailable('warmingUp'))
    await render()
    for (const observer of observers) expect(observer.observe).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5_000)

    const el = trend()
    expect(count(el)).toBeGreaterThan(0)
    const before = resize.mock.calls.length
    notify(el)
    expect(resize.mock.calls.length).toBeGreaterThan(before)
  })

  // C5
  it('keeps one observation of the curve container across polls', async () => {
    await render()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(fetchQps).toHaveBeenCalledTimes(3)
    expect(count(trend())).toBe(1)
  })

  // C6
  it('does not observe the curve container when the chart failed to initialise', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('QPS init failed')
    init.mockImplementationOnce(() => { throw failure })

    await render()

    expect(init).toHaveBeenCalledTimes(1)
    expect(init).toHaveBeenCalledWith(trend())
    expect(error.mock.calls.some(([cause]) => cause === failure)).toBe(true)
    for (const observer of observers) expect(observer.observe).not.toHaveBeenCalled()
    expect(value()).toBe('12.30')
  })
})
