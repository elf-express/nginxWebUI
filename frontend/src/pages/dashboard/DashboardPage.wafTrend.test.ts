import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import DashboardPage from './DashboardPage.vue'
import type { DashboardSnapshot, Section, Waf } from './model'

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
async function chooseUnit(value: 'hour' | 'day') {
  wrapper.findAllComponents({ name: 'ASelect' })[1].vm.$emit('update:value', value)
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
