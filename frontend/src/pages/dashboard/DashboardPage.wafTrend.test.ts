import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import DashboardPage from './DashboardPage.vue'
import type { Bucket, DashboardSnapshot, Section, Waf, WafTrend } from './model'

const { fetchDashboard, fetchServers, abortDashboard, fetchWafTrend, abortWafTrend, fetchQps, retryQps, disableQps, abortQps } = vi.hoisted(() => ({
  fetchDashboard: vi.fn(),
  fetchServers: vi.fn(),
  abortDashboard: vi.fn(),
  fetchWafTrend: vi.fn(),
  abortWafTrend: vi.fn(),
  fetchQps: vi.fn(),
  retryQps: vi.fn(),
  disableQps: vi.fn(),
  abortQps: vi.fn(),
}))
const { init, setOption } = vi.hoisted(() => {
  const setOption = vi.fn()
  return { setOption, init: vi.fn(() => ({ setOption, dispose: vi.fn(), resize: vi.fn() })) }
})
vi.mock('./api', () => ({
  fetchDashboard, fetchServers, abortDashboard, fetchWafTrend, abortWafTrend, fetchQps, retryQps, disableQps, abortQps,
}))
vi.mock('echarts/core', () => ({ use: vi.fn(), init }))
vi.mock('echarts/charts', () => ({ LineChart: {} }))
vi.mock('echarts/components', () => ({ GridComponent: {}, TooltipComponent: {} }))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }))

const UNAVAILABLE = 'WAF trend is unavailable'
const RETENTION_UNKNOWN = 'Custom range is unavailable until event retention can be read'
const INVALID = 'Enter a whole number greater than 0'
const LIMIT = 'Choose a range within the 30-day event retention period'
const LOADING = 'Loading WAF trend…'
const EMPTY = 'No WAF trend data for this range'
const FAILED = 'Could not load the WAF trend for this range'
const labels: Record<string, string> = {
  'dashboardStr.span_3600': '1 hour',
  'dashboardStr.span_86400': '24 hours',
  'dashboardStr.span_604800': '7 days',
  'dashboardStr.wafTrendRange': 'WAF trend range',
  'dashboardStr.wafTrendCustom': 'Custom',
  'dashboardStr.wafTrendAmount': 'Duration',
  'dashboardStr.wafTrendUnit': 'Time unit',
  'dashboardStr.wafTrendHours': 'Hours',
  'dashboardStr.wafTrendDays': 'Days',
  'dashboardStr.wafTrendLimit': 'Choose a range within the {0}-day event retention period',
  'dashboardStr.wafTrendInvalid': INVALID,
  'dashboardStr.wafTrendTooLong': 'Enter a range of {0} {1} or less',
  'dashboardStr.wafTrendRetentionUnknown': RETENTION_UNKNOWN,
  'dashboardStr.wafTrendUnavailable': UNAVAILABLE,
  'dashboardStr.wafTrend': 'WAF block trend',
  'dashboardStr.wafTrendChartLabel': 'WAF blocks over time, {0}',
  'dashboardStr.wafTrendHourSpan': 'Last {0} h',
  'dashboardStr.wafTrendDaySpan': 'Last {0} d',
  'dashboardStr.wafTrendLoaded': 'WAF trend updated for {0}',
  'dashboardStr.wafTrendLoading': LOADING,
  'dashboardStr.wafTrendEmpty': EMPTY,
  'dashboardStr.wafTrendFailed': FAILED,
  'commonStr.wafRetry': 'Retry',
}

const okWaf: Section<Waf> = {
  status: 'complete',
  reason: '',
  data: {
    blocks: 9,
    attackIps: 4,
    buckets: [{ at: 1000, count: 4 }, { at: 2000, count: 5 }],
    categories: [],
    recent: [],
    retentionDays: 30,
  },
}
const snapshot = (waf: Section<Waf> = okWaf): DashboardSnapshot => ({
  generatedAt: 5000, from: 0, to: 5000, serverId: '', traffic: { status: 'unavailable', reason: 'missing' }, waf,
})

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

let wrapper: VueWrapper
const section = () => wrapper.get('[data-testid="section-waf"]')
const amount = () => wrapper.get<HTMLInputElement>('[data-testid="waf-trend-amount"]')
const applyDisabled = () => wrapper.get<HTMLButtonElement>('[data-testid="waf-trend-apply"]').element.disabled
const alerts = () => section().findAll('[role="alert"]').map((el) => el.text())
/** 數量欄位目前由哪一段文字說明 */
const description = () => document.getElementById(amount().attributes('aria-describedby') ?? '')?.textContent?.trim()

/** 依畫面上的文字找選項；group 是頁首或 WAF 的那一組 */
function option(group: string, text: string): HTMLInputElement {
  const label = wrapper.get(group).findAll('label').find((el) => el.text() === text)
  if (!label) throw new Error(`no option "${text}" in ${group}`)
  return label.get<HTMLInputElement>('input').element
}
const headerOption = (text: string) => option('.dash-span', text)
const wafOption = (text: string) => option('[data-testid="waf-trend-range"]', text)
async function pick(input: HTMLInputElement) {
  input.click()
  await flushPromises()
}
function unitSelect() {
  const select = wrapper.findAllComponents({ name: 'ASelect' }).find((el) => el.vm.$attrs['data-testid'] === 'waf-trend-unit')
  if (!select) throw new Error('no unit select')
  return select
}
async function chooseUnit(value: 'hour' | 'day') {
  unitSelect().vm.$emit('update:value', value)
  await flushPromises()
}
async function render() {
  wrapper = mount(DashboardPage, { attachTo: document.body })
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  setMessages(labels)
  fetchServers.mockResolvedValue([{ id: 's1', name: 'a.example' }])
  fetchDashboard.mockResolvedValue(snapshot())
  fetchQps.mockResolvedValue({ status: 'unavailable', reason: 'warmingUp' })
})
afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  setMessages({})
  document.body.innerHTML = ''
})

describe('DashboardPage WAF trend range', () => {
  it('presets follow the header span', async () => {
    await render()
    expect(wafOption('24 hours').checked).toBe(true)

    await pick(wafOption('7 days'))
    expect(fetchDashboard).toHaveBeenLastCalledWith('', 604800)
    expect(headerOption('7 days').checked).toBe(true)
    expect(wafOption('7 days').checked).toBe(true)

    await pick(headerOption('1 hour'))
    expect(fetchDashboard).toHaveBeenLastCalledWith('', 3600)
    expect(fetchDashboard).toHaveBeenCalledTimes(3)
    expect(wafOption('1 hour').checked).toBe(true)
  })

  it('leaves custom when either control picks a preset, even the current one', async () => {
    await render()

    await pick(wafOption('Custom'))
    expect(wafOption('Custom').checked).toBe(true)
    await pick(wafOption('24 hours'))
    expect(wafOption('24 hours').checked).toBe(true)
    expect(wrapper.find('[data-testid="waf-trend-amount"]').exists()).toBe(false)

    await pick(wafOption('Custom'))
    await pick(headerOption('24 hours'))
    expect(wafOption('24 hours').checked).toBe(true)
    expect(wrapper.find('[data-testid="waf-trend-amount"]').exists()).toBe(false)

    await pick(wafOption('Custom'))
    await pick(headerOption('7 days'))
    expect(wafOption('7 days').checked).toBe(true)
    expect(fetchDashboard).toHaveBeenLastCalledWith('', 604800)
  })

  it('keeps the current chart and numbers while custom is not applied', async () => {
    await render()
    expect(setOption).toHaveBeenCalledTimes(1)

    await pick(wafOption('Custom'))
    await amount().setValue('12')

    expect(headerOption('24 hours').checked).toBe(true)
    expect(fetchDashboard).toHaveBeenCalledTimes(1)
    expect(setOption).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="trend-waf"]').isVisible()).toBe(true)
    expect(wrapper.get('[data-testid="stat-wafBlocks"] .stat-value').text()).toBe('9')
  })

  it('validates the custom input', async () => {
    await render()
    expect(section().find('[data-testid="waf-trend-amount"]').exists()).toBe(false)
    await pick(wafOption('Custom'))

    // 還沒輸入：只停用，不出錯誤
    expect(applyDisabled()).toBe(true)
    expect(alerts()).toEqual([])
    expect(description()).toBe(LIMIT)

    await amount().setValue('0')
    expect(applyDisabled()).toBe(true)
    expect(alerts()).toEqual([INVALID])
    expect(amount().attributes('aria-invalid')).toBe('true')
    expect(description()).toBe(INVALID)

    await amount().setValue('abc')
    expect(amount().element.value).toBe('abc')
    expect(alerts()).toEqual([INVALID])

    await amount().setValue('721')
    expect(applyDisabled()).toBe(true)
    expect(alerts()).toEqual(['Enter a range of 720 Hours or less'])

    await amount().setValue('720')
    expect(applyDisabled()).toBe(false)
    expect(alerts()).toEqual([])
    expect(amount().attributes('aria-invalid')).toBeUndefined()
    expect(description()).toBe(LIMIT)

    await amount().setValue('31')
    await chooseUnit('day')
    expect(applyDisabled()).toBe(true)
    expect(alerts()).toEqual(['Enter a range of 30 Days or less'])

    await amount().setValue('30')
    expect(applyDisabled()).toBe(false)

    await amount().setValue('')
    expect(applyDisabled()).toBe(true)
    expect(alerts()).toEqual([])
  })

  it('names the range group and both custom fields', async () => {
    await render()
    await pick(wafOption('Custom'))

    const group = wrapper.get('[data-testid="waf-trend-range"]')
    expect(group.attributes('role')).toBe('radiogroup')
    expect(group.attributes('aria-label')).toBe('WAF trend range')
    expect(amount().attributes('inputmode')).toBe('numeric')
    expect(wrapper.get(`label[for="${amount().attributes('id')}"]`).text()).toBe('Duration')
    const unit = wrapper.get('[data-testid="waf-trend-unit"] input')
    expect(unit.attributes('role')).toBe('combobox')
    expect(wrapper.get(`label[for="${unit.attributes('id')}"]`).text()).toBe('Time unit')
  })

  it('disables custom without retention', async () => {
    const pending = deferred<DashboardSnapshot>()
    fetchDashboard.mockReturnValueOnce(pending.promise)
    await render()

    expect(wafOption('Custom').disabled).toBe(true)
    expect(['1 hour', '24 hours', '7 days'].map((text) => wafOption(text).disabled)).toEqual([false, false, false])
    expect(section().text()).toContain(RETENTION_UNKNOWN)
    expect(section().text()).not.toContain(UNAVAILABLE)

    pending.resolve(snapshot())
    await flushPromises()
    expect(wafOption('Custom').disabled).toBe(false)
    expect(section().text()).not.toContain(RETENTION_UNKNOWN)

    fetchDashboard.mockRejectedValueOnce(new ApiError(''))
    await wrapper.get('[data-testid="refresh"]').trigger('click')
    await flushPromises()
    expect(wafOption('Custom').disabled).toBe(true)
    expect(section().text()).toContain(RETENTION_UNKNOWN)
  })

  it('keeps apply disabled while the retention of a new snapshot is pending', async () => {
    await render()
    await pick(wafOption('Custom'))
    await amount().setValue('12')
    expect(applyDisabled()).toBe(false)
    const pending = deferred<DashboardSnapshot>()
    fetchDashboard.mockReturnValueOnce(pending.promise)

    wrapper.findComponent({ name: 'ASelect' }).vm.$emit('update:value', 's1')
    await flushPromises()
    expect(wafOption('Custom').checked).toBe(true)
    expect(applyDisabled()).toBe(true)

    pending.resolve(snapshot())
    await flushPromises()
    expect(amount().element.value).toBe('12')
    expect(applyDisabled()).toBe(false)
  })

  it('disables the range when WAF is unavailable', async () => {
    const all = ['1 hour', '24 hours', '7 days', 'Custom']
    fetchDashboard.mockResolvedValueOnce(snapshot({ status: 'unavailable', reason: 'not_configured' }))
    await render()

    expect(all.map((text) => wafOption(text).disabled)).toEqual([true, true, true, true])
    expect(section().text()).toContain(UNAVAILABLE)
    expect(section().text()).not.toContain(RETENTION_UNKNOWN)

    // 狀態不是 unavailable 但沒有 data 也一樣
    fetchDashboard.mockResolvedValueOnce(snapshot({ status: 'partial', reason: 'error' }))
    await wrapper.get('[data-testid="refresh"]').trigger('click')
    await flushPromises()
    expect(all.map((text) => wafOption(text).disabled)).toEqual([true, true, true, true])
    expect(section().text()).toContain(UNAVAILABLE)
  })
})

describe('DashboardPage custom WAF trend', () => {
  // 三組桶互不相同，才分得出畫的是 snapshot、這次還是下一次的回應
  const SNAPSHOT_POINTS = [[1000, 4], [2000, 5]]
  const FIRST: Bucket[] = [{ at: 10_000, count: 7 }, { at: 20_000, count: 8 }]
  const FIRST_POINTS = [[10_000, 7], [20_000, 8]]
  const NEXT: Bucket[] = [{ at: 30_000, count: 1 }, { at: 40_000, count: 2 }]
  const NEXT_POINTS = [[30_000, 1], [40_000, 2]]

  /** blocks 與 snapshot 不同，用來確認數字沒有被自訂的回應換掉 */
  const customWaf = (buckets: Bucket[]): Section<Waf> => ({ ...okWaf, data: { ...okWaf.data!, blocks: 77, buckets } })
  const trend = (waf: Section<Waf>, seconds = 43200): WafTrend => ({
    generatedAt: seconds * 1000, from: 0, to: seconds * 1000, serverId: '', waf,
  })

  const chart = () => wrapper.get('[data-testid="trend-waf"]')
  const chartLabel = () => chart().attributes('aria-label')
  /** 最近一次畫 WAF 圖的設定；這個檔的流量區段不可用，所以只有 WAF 圖會畫 */
  const lastOption = () => setOption.mock.lastCall?.[0] as { xAxis: unknown; series: { data: number[][] }[] }
  const drawn = () => lastOption().series[0].data
  const activeText = () => {
    const el = wrapper.find('[data-testid="waf-trend-active"]')
    return el.exists() ? el.text() : ''
  }
  const statuses = () => section().findAll('[role="status"]').map((el) => el.text())
  const retryButton = () => section().findAll('button').find((el) => el.text() === 'Retry')

  async function applyCustom(value: string, unit?: 'hour' | 'day') {
    if (!wafOption('Custom').checked) await pick(wafOption('Custom'))
    if (unit) await chooseUnit(unit)
    await amount().setValue(value)
    await wrapper.get('[data-testid="waf-trend-apply"]').trigger('click')
    await flushPromises()
  }
  async function refresh() {
    await wrapper.get('[data-testid="refresh"]').trigger('click')
    await flushPromises()
  }
  async function chooseSite(id: string) {
    wrapper.findComponent({ name: 'ASelect' }).vm.$emit('update:value', id)
    await flushPromises()
  }
  async function nextPoll() {
    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
  }

  beforeEach(() => {
    // clearAllMocks 不清 mockXxxOnce 的佇列
    fetchWafTrend.mockReset()
    fetchWafTrend.mockResolvedValue(trend(customWaf(FIRST)))
  })

  it('applies a custom range to the WAF trend only', async () => {
    await render()

    await applyCustom('12')
    expect(fetchWafTrend).toHaveBeenLastCalledWith('', 43200)
    expect(drawn()).toEqual(FIRST_POINTS)
    expect(activeText()).toBe('Last 12 h')
    expect(wrapper.get('[data-testid="waf-trend-active"]').attributes('role')).toBe('status')
    expect(chartLabel()).toBe('WAF blocks over time, Last 12 h')
    expect(statuses()).toContain('WAF trend updated for Last 12 h')

    // 只有一個桶時，座標軸兩側各留一個桶寬：3 天是 6 小時一桶
    const at = 50_000_000
    fetchWafTrend.mockResolvedValueOnce(trend(customWaf([{ at, count: 3 }]), 259200))
    await applyCustom('3', 'day')
    expect(fetchWafTrend).toHaveBeenLastCalledWith('', 259200)
    expect(drawn()).toEqual([[at, 3]])
    expect(lastOption().xAxis).toEqual({ type: 'time', min: at - 21_600_000, max: at + 21_600_000 })
    expect(activeText()).toBe('Last 3 d')

    expect(fetchWafTrend).toHaveBeenCalledTimes(2)
    expect(fetchDashboard.mock.calls).toEqual([['', 86400]])
    expect(headerOption('24 hours').checked).toBe(true)
    expect(wrapper.get('[data-testid="stat-wafBlocks"] .stat-value').text()).toBe('9')
  })

  it('retries a failed custom range', async () => {
    fetchWafTrend.mockRejectedValueOnce(new ApiError(''))
    await render()

    await applyCustom('12')
    expect(section().text()).toContain(FAILED)
    expect(section().text()).not.toContain(LOADING)
    // 留著原本的圖，也不把它標成新區間
    expect(chart().isVisible()).toBe(true)
    expect(drawn()).toEqual(SNAPSHOT_POINTS)
    expect(chartLabel()).toBe('WAF block trend')
    expect(activeText()).toBe('')

    // 重試的是套用過的區間，不是欄位目前的值
    await amount().setValue('5')
    await retryButton()!.trigger('click')
    await flushPromises()
    expect(fetchWafTrend.mock.calls).toEqual([['', 43200], ['', 43200]])
    expect(section().text()).not.toContain(FAILED)
    expect(retryButton()).toBeUndefined()
    expect(drawn()).toEqual(FIRST_POINTS)
    expect(activeText()).toBe('Last 12 h')
    expect(fetchDashboard).toHaveBeenCalledTimes(1)
  })

  it('keeps the last custom chart when another range fails', async () => {
    await render()
    await applyCustom('12')
    fetchWafTrend.mockRejectedValueOnce(new ApiError(''))

    await applyCustom('3', 'day')
    expect(section().text()).toContain(FAILED)
    expect(chart().isVisible()).toBe(true)
    expect(drawn()).toEqual(FIRST_POINTS)
    expect(activeText()).toBe('Last 12 h')
    expect(chartLabel()).toBe('WAF blocks over time, Last 12 h')

    fetchWafTrend.mockResolvedValueOnce(trend(customWaf(NEXT), 259200))
    await retryButton()!.trigger('click')
    await flushPromises()
    expect(fetchWafTrend.mock.calls).toEqual([['', 43200], ['', 259200], ['', 259200]])
    expect(section().text()).not.toContain(FAILED)
    expect(drawn()).toEqual(NEXT_POINTS)
    expect(activeText()).toBe('Last 3 d')
    expect(chartLabel()).toBe('WAF blocks over time, Last 3 d')
  })

  it('moves focus to the trend title on retry and leaves it alone afterwards', async () => {
    fetchWafTrend.mockRejectedValueOnce(new ApiError(''))
    await render()
    await applyCustom('12')
    const title = section().findAll('h3').find((el) => el.text() === 'WAF block trend')!.element
    async function retryWith(response: Promise<WafTrend>) {
      fetchWafTrend.mockReturnValueOnce(response)
      const button = retryButton()!
      ;(button.element as HTMLElement).focus()
      await button.trigger('click')
      await flushPromises()
    }

    // 重試鈕會跟著錯誤訊息消失，焦點先移到一直存在的標題
    const failing = deferred<void>()
    await retryWith(failing.promise.then(() => { throw new ApiError('') }))
    expect(retryButton()).toBeUndefined()
    expect(document.activeElement).toBe(title)

    // 等待時使用者移到別處，失敗或成功都不搶焦點
    amount().element.focus()
    failing.resolve()
    await flushPromises()
    expect(section().text()).toContain(FAILED)
    expect(document.activeElement).toBe(amount().element)

    const succeeding = deferred<WafTrend>()
    await retryWith(succeeding.promise)
    expect(document.activeElement).toBe(title)
    amount().element.focus()
    succeeding.resolve(trend(customWaf(FIRST)))
    await flushPromises()
    expect(activeText()).toBe('Last 12 h')
    expect(document.activeElement).toBe(amount().element)
  })

  it('shows a busy indicator while loading', async () => {
    const pending = deferred<WafTrend>()
    fetchWafTrend.mockReturnValueOnce(pending.promise)
    await render()

    await applyCustom('12')
    const message = section().findAll('[role="status"]').find((el) => el.text() === LOADING)!.element
    const busy = message.closest('[aria-busy="true"]')
    expect(busy).not.toBeNull()
    // 轉圈只給眼睛看，讀屏念文字
    const spinner = busy!.querySelector('.ant-spin-spinning')
    expect(spinner).not.toBeNull()
    expect(spinner!.closest('[aria-hidden="true"]')).not.toBeNull()
    expect(message.closest('[aria-hidden="true"]')).toBeNull()

    pending.resolve(trend(customWaf(FIRST)))
    await flushPromises()
    expect(section().find('[aria-busy="true"]').exists()).toBe(false)
    expect(section().find('.ant-spin-spinning').exists()).toBe(false)
  })

  it('shows an empty custom range', async () => {
    await render()

    fetchWafTrend.mockResolvedValueOnce(trend(customWaf([{ at: 10_000, count: 0 }, { at: 20_000, count: 0 }])))
    await applyCustom('12')
    expect(section().text()).toContain(EMPTY)
    expect(chart().isVisible()).toBe(false)
    expect(retryButton()).toBeUndefined()

    fetchWafTrend.mockResolvedValueOnce(trend(customWaf([])))
    await applyCustom('13')
    expect(fetchWafTrend).toHaveBeenCalledTimes(2)
    expect(section().text()).toContain(EMPTY)
    expect(chart().isVisible()).toBe(false)
  })

  it('shows unavailable custom data', async () => {
    await render()

    // 不可用時就算帶了 data 也不採用
    fetchWafTrend.mockResolvedValueOnce(trend({ ...customWaf(FIRST), status: 'unavailable', reason: 'not_configured' }))
    await applyCustom('12')
    expect(section().text()).toContain(UNAVAILABLE)
    expect(chart().isVisible()).toBe(false)
    expect(drawn()).toEqual(SNAPSHOT_POINTS)
    expect(section().text()).not.toContain(EMPTY)
    expect(section().text()).not.toContain(FAILED)

    // 狀態不是 unavailable 但沒有 data 也一樣
    fetchWafTrend.mockResolvedValueOnce(trend({ status: 'partial', reason: 'error' }))
    await applyCustom('13')
    expect(fetchWafTrend).toHaveBeenCalledTimes(2)
    expect(section().text()).toContain(UNAVAILABLE)
    expect(section().text()).not.toContain(EMPTY)

    // 只有這次查詢不可用，snapshot 的數字與選項照舊
    expect(wrapper.get('[data-testid="stat-wafBlocks"] .stat-value').text()).toBe('9')
    expect(wafOption('Custom').disabled).toBe(false)
  })

  it('keeps the previous chart until it loads', async () => {
    await render()
    await applyCustom('12')
    const pending = deferred<WafTrend>()
    fetchWafTrend.mockReturnValueOnce(pending.promise)

    await applyCustom('3', 'day')
    expect(section().text()).toContain(LOADING)
    expect(chart().isVisible()).toBe(true)
    expect(drawn()).toEqual(FIRST_POINTS)
    expect(activeText()).toBe('Last 12 h')
    expect(chartLabel()).toBe('WAF blocks over time, Last 12 h')

    pending.resolve(trend(customWaf(NEXT), 259200))
    await flushPromises()
    expect(section().text()).not.toContain(LOADING)
    expect(drawn()).toEqual(NEXT_POINTS)
    expect(activeText()).toBe('Last 3 d')
    expect(chartLabel()).toBe('WAF blocks over time, Last 3 d')
  })

  it('ignores a stale custom response', async () => {
    await render()
    await applyCustom('12')
    const stale = deferred<WafTrend>()
    fetchWafTrend.mockReturnValueOnce(stale.promise)
    await applyCustom('3', 'day')
    const current = deferred<WafTrend>()
    fetchWafTrend.mockReturnValueOnce(current.promise)

    await chooseSite('s1')
    expect(fetchWafTrend).toHaveBeenLastCalledWith('s1', 259200)
    // 新站台的 snapshot 已經回來，仍不拿舊站台或預設區間的圖頂替
    expect(chart().isVisible()).toBe(false)
    expect(section().text()).toContain(LOADING)

    stale.resolve(trend(customWaf([{ at: 90_000, count: 99 }, { at: 91_000, count: 99 }]), 259200))
    await flushPromises()
    expect(chart().isVisible()).toBe(false)
    expect(section().text()).toContain(LOADING)

    current.resolve(trend(customWaf(NEXT), 259200))
    await flushPromises()
    expect(chart().isVisible()).toBe(true)
    expect(drawn()).toEqual(NEXT_POINTS)
    expect(activeText()).toBe('Last 3 d')
  })

  it('a preset leaves the custom range', async () => {
    const pending = deferred<WafTrend>()
    fetchWafTrend.mockReturnValueOnce(pending.promise)
    await render()
    await applyCustom('12')

    await pick(wafOption('7 days'))
    expect(abortWafTrend).toHaveBeenCalledTimes(1)
    expect(fetchDashboard).toHaveBeenLastCalledWith('', 604800)
    pending.resolve(trend(customWaf(FIRST)))
    await flushPromises()
    expect(section().text()).not.toContain(LOADING)
    expect(drawn()).toEqual(SNAPSHOT_POINTS)
    expect(chartLabel()).toBe('WAF block trend')
    expect(activeText()).not.toContain('Last 12 h')

    // 查詢已完成：不必中止；選的是目前的預設，snapshot 不重載，圖仍要立刻換回
    await applyCustom('12')
    expect(drawn()).toEqual(FIRST_POINTS)
    await pick(headerOption('7 days'))
    expect(abortWafTrend).toHaveBeenCalledTimes(1)
    expect(fetchDashboard).toHaveBeenCalledTimes(2)
    expect(drawn()).toEqual(SNAPSHOT_POINTS)
    expect(chartLabel()).toBe('WAF block trend')

    await nextPoll()
    await nextPoll()
    expect(fetchDashboard).toHaveBeenCalledTimes(4)
    expect(fetchWafTrend).toHaveBeenCalledTimes(2)
  })

  it('hides the custom form while WAF is unavailable', async () => {
    await render()
    await applyCustom('3', 'day')
    await amount().setValue('0')
    expect(alerts()).toEqual([INVALID])

    fetchDashboard.mockResolvedValueOnce(snapshot({ status: 'unavailable', reason: 'not_configured' }))
    await refresh()
    for (const name of ['amount', 'unit', 'apply']) {
      expect(wrapper.find(`[data-testid="waf-trend-${name}"]`).exists(), name).toBe(false)
    }
    expect(alerts()).toEqual([])
    expect(section().text()).not.toContain(LIMIT)
    expect(wafOption('Custom').checked).toBe(true)

    // 恢復後輸入的值與已套用的區間都還在
    await refresh()
    expect(amount().element.value).toBe('0')
    expect(unitSelect().props('value')).toBe('day')
    expect(chart().isVisible()).toBe(true)
    expect(activeText()).toBe('Last 3 d')
  })

  it('repeats the applied range on polling, refresh and site change', async () => {
    await render()
    await pick(wafOption('Custom'))
    await amount().setValue('12')
    await nextPoll()
    expect(fetchWafTrend).not.toHaveBeenCalled()

    await applyCustom('12')
    await amount().setValue('5')
    const polled = deferred<WafTrend>()
    fetchWafTrend.mockReturnValueOnce(polled.promise)
    await nextPoll()
    expect(fetchWafTrend).toHaveBeenCalledTimes(2)
    expect(section().text()).not.toContain(LOADING)
    polled.resolve(trend(customWaf(NEXT)))
    await flushPromises()
    expect(drawn()).toEqual(NEXT_POINTS)

    await refresh()
    await chooseSite('s1')
    expect(fetchWafTrend.mock.calls).toEqual([['', 43200], ['', 43200], ['', 43200], ['s1', 43200]])
    expect(activeText()).toBe('Last 12 h')
    expect(amount().element.value).toBe('5')
  })

  it('repeats the applied range when the tab becomes visible again', async () => {
    await render()
    await applyCustom('12')
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await nextPoll()
    const whileHidden = fetchWafTrend.mock.calls.length
    hidden.mockRestore()

    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(whileHidden).toBe(1)
    expect(fetchWafTrend.mock.calls).toEqual([['', 43200], ['', 43200]])
  })

  it('announces a loaded range only after a user action', async () => {
    const loaded = 'WAF trend updated for Last 12 h'
    fetchWafTrend.mockRejectedValueOnce(new ApiError(''))
    await render()
    await applyCustom('12')

    await nextPoll()
    expect(activeText()).toBe('Last 12 h')
    expect(section().text()).not.toContain(FAILED)
    expect(statuses()).not.toContain(loaded)

    await refresh()
    expect(statuses()).toContain(loaded)
  })

  it('shows only the error when a new site has no chart yet', async () => {
    await render()
    await applyCustom('12')
    fetchWafTrend.mockRejectedValueOnce(new ApiError(''))

    await chooseSite('s1')

    expect(section().text()).toContain(FAILED)
    expect(retryButton()).toBeDefined()
    expect(chart().isVisible()).toBe(false)
  })

  it.each([
    ['aborted', new DOMException('aborted', 'AbortError')],
    ['expired', new SessionExpiredError('x')],
  ])('does not report an %s custom query as a failure', async (_name, error) => {
    fetchWafTrend.mockRejectedValueOnce(error)
    await render()

    await applyCustom('12')

    expect(fetchWafTrend).toHaveBeenCalledTimes(1)
    expect(section().text()).not.toContain(FAILED)
    expect(section().text()).not.toContain(LOADING)
    expect(retryButton()).toBeUndefined()
  })

  it('unmounting aborts only a pending custom query', async () => {
    await render()
    await applyCustom('12')
    wrapper.unmount()
    expect(abortWafTrend).not.toHaveBeenCalled()

    const pending = deferred<WafTrend>()
    fetchWafTrend.mockReturnValueOnce(pending.promise)
    await render()
    await applyCustom('12')
    wrapper.unmount()
    expect(abortWafTrend).toHaveBeenCalledTimes(1)

    const draws = setOption.mock.calls.length
    pending.resolve(trend(customWaf(NEXT)))
    await nextPoll()
    expect(setOption).toHaveBeenCalledTimes(draws)
    expect(fetchWafTrend).toHaveBeenCalledTimes(2)
  })
})
