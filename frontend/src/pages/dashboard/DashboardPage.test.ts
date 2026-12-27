import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import type { ShellBootstrap } from '../../shared/shellBootstrap'
import DashboardPage from './DashboardPage.vue'
import { mountDashboard } from './main'
import type { DashboardSnapshot, Section, StatCard, Traffic, Waf } from './model'

const { abortDashboard, fetchQps, retryQps, disableQps, abortQps } = vi.hoisted(() => ({
  abortDashboard: vi.fn(),
  fetchQps: vi.fn(),
  retryQps: vi.fn(),
  disableQps: vi.fn(),
  abortQps: vi.fn(),
}))
const { fetchDashboard, fetchServers, loadMessages, init, setOption, dispose, resize } = vi.hoisted(() => {
  const setOption = vi.fn()
  const dispose = vi.fn()
  const resize = vi.fn()
  return {
    fetchDashboard: vi.fn(),
    fetchServers: vi.fn(),
    loadMessages: vi.fn(),
    setOption,
    dispose,
    resize,
    init: vi.fn(() => ({ setOption, dispose, resize })),
  }
})
const { fetchShellBootstrap } = vi.hoisted(() => ({ fetchShellBootstrap: vi.fn() }))
vi.mock('../../shared/shellBootstrap', () => ({ fetchShellBootstrap }))
vi.mock('./api', () => ({ fetchDashboard, fetchServers, abortDashboard, fetchQps, retryQps, disableQps, abortQps }))
vi.mock('echarts/core', () => ({ use: vi.fn(), init }))
vi.mock('echarts/charts', () => ({ LineChart: {} }))
vi.mock('echarts/components', () => ({ GridComponent: {}, TooltipComponent: {} }))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }))
vi.mock('../../shared/i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/i18n')>()
  return { ...actual, loadMessages }
})

const labels: Record<string, string> = {
  'dashboardStr.title': 'Dashboard',
  'dashboardStr.status_complete': 'Complete',
  'dashboardStr.status_partial': 'Partial',
  'dashboardStr.status_unavailable': 'Unavailable',
  'dashboardStr.reason_bounded': 'Only the tail of the log was read',
  'dashboardStr.reason_truncated': 'Scan limit reached',
  'dashboardStr.reason_missing': 'Log file not found',
  'dashboardStr.reason_not_configured': 'WAF not configured',
  'dashboardStr.qpsScope': 'All sites (this instance)',
  'dashboardStr.error_invalid_server': 'This site cannot be selected',
  'dashboardStr.error_load': 'Failed to load',
  'dashboardStr.wafNote': 'WAF de-duplicated events, not exact request counts',
  'dashboardStr.allSites': 'All sites',
}

const trafficData = (requests = 120): Traffic => ({
  requests,
  uniqueIps: 7,
  status4xx: 3,
  status5xx: 1,
  statuses: [{ code: 200, count: 116 }, { code: 404, count: 3 }, { code: 502, count: 1 }],
  buckets: [{ at: 1000, count: 60 }, { at: 2000, count: 60 }],
  countries: [{ code: 'TW', count: 100 }],
})
const wafData = (blocks = 9): Waf => ({
  blocks,
  attackIps: 4,
  buckets: [{ at: 1000, count: 4 }, { at: 2000, count: 5 }],
  categories: [{ key: 'sqli', count: 5 }, { key: 'brand-new', count: 4 }],
  recent: Array.from({ length: 12 }, (_, i) => ({ time: 5000 - i, ip: `10.0.0.${i}`, ...(i === 0 ? { country: 'unknown' } : i === 1 ? {} : { country: 'TW' }) })),
  lastSyncAt: 4000,
  syncedUntil: 4000,
  retentionDays: 30,
})
function snapshot(traffic: Section<Traffic>, waf: Section<Waf>, serverId = ''): DashboardSnapshot {
  return { generatedAt: 5000, from: 0, to: 5000, serverId, traffic, waf }
}
const okTraffic = (requests = 120): Section<Traffic> => ({ status: 'partial', reason: 'bounded', observedFrom: 1000, observedTo: 2000, data: trafficData(requests) })
const okWaf = (blocks = 9): Section<Waf> => ({ status: 'complete', reason: '', observedFrom: 0, observedTo: 4000, data: wafData(blocks) })

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

let wrapper: VueWrapper
const stat = (name: string) => wrapper.get(`[data-testid="stat-${name}"] .stat-value`).text()
const section = (name: string) => wrapper.get(`[data-testid="section-${name}"]`)

async function render(props: Record<string, unknown> = {}) {
  wrapper = mount(DashboardPage, { attachTo: document.body, props })
  await flushPromises()
}
/** 外框資料只用到 admin.type；其餘欄位在這裡用不到 */
const shell = (type: 0 | 1) => ({ admin: { name: 'e624', type }, node: { kind: 'local', label: '' } }) as unknown as ShellBootstrap
async function choose(component: 'ASelect' | 'ARadioGroup', value: string | number) {
  wrapper.findComponent({ name: component }).vm.$emit('update:value', value)
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  setMessages(labels)
  fetchServers.mockResolvedValue([{ id: 's1', name: 'a.example' }, { id: 's2', name: 'b.example' }])
  fetchDashboard.mockResolvedValue(snapshot(okTraffic(), okWaf()))
  fetchQps.mockResolvedValue({ status: 'unavailable', reason: 'warmingUp' })
})
afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  setMessages({})
  document.body.innerHTML = ''
})

describe('DashboardPage', () => {
  it('defaultsTo24h: first load is all sites over 24 hours', async () => {
    await render()

    expect(fetchDashboard).toHaveBeenCalledTimes(1)
    expect(fetchDashboard).toHaveBeenCalledWith('', 86400)
    expect(wrapper.get('h1').text()).toBe('Dashboard')
    expect(stat('requests')).toBe('120')
    expect(stat('uniqueIps')).toBe('7')
    expect(stat('status4xx')).toBe('3')
    expect(stat('status5xx')).toBe('1')
    expect(stat('wafBlocks')).toBe('9')
  })

  it('refetchesOnFilterChange: period and site changes request a new snapshot', async () => {
    await render()

    await choose('ARadioGroup', 3600)
    expect(fetchDashboard).toHaveBeenLastCalledWith('', 3600)

    await choose('ASelect', 's2')
    expect(fetchDashboard).toHaveBeenLastCalledWith('s2', 3600)
    expect(fetchDashboard).toHaveBeenCalledTimes(3)
  })

  it('refresh button reloads the current filters', async () => {
    await render()

    await wrapper.get('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="refresh"]').attributes('type')).toBe('button')
    expect(fetchDashboard).toHaveBeenCalledTimes(2)
  })

  it('staleResponseIgnored: an older response arriving late does not overwrite the newer filter', async () => {
    const slow = deferred<DashboardSnapshot>()
    fetchDashboard.mockReturnValueOnce(slow.promise)
    await render()

    fetchDashboard.mockResolvedValueOnce(snapshot(okTraffic(222), okWaf(22), 's1'))
    await choose('ASelect', 's1')
    expect(stat('requests')).toBe('222')

    slow.resolve(snapshot(okTraffic(111), okWaf(11)))
    await flushPromises()

    expect(stat('requests')).toBe('222')
    expect(stat('wafBlocks')).toBe('22')
  })

  it('stale failure is ignored as well', async () => {
    let rejectSlow!: (e: unknown) => void
    fetchDashboard.mockReturnValueOnce(new Promise((_, reject) => (rejectSlow = reject)))
    await render()

    await choose('ARadioGroup', 604800)
    rejectSlow(new ApiError('invalid_seconds'))
    await flushPromises()

    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
    expect(stat('requests')).toBe('120')
  })

  it('partialShowsBadge: partial sections show the badge, reasons, source and observed time', async () => {
    fetchDashboard.mockResolvedValue(snapshot({ ...okTraffic(), reason: 'bounded,truncated' }, okWaf()))
    await render()

    const traffic = section('traffic')
    expect(traffic.get('[data-testid="badge"]').text()).toBe('Partial')
    expect(traffic.get('[data-testid="reason"]').text()).toBe('Only the tail of the log was read；Scan limit reached')
    expect(traffic.get('[data-testid="source"]').text()).toContain('dashboardStr.trafficSource')
    expect(traffic.get('[data-testid="observed"]').text()).toContain('dashboardStr.observed')
    expect(section('waf').get('[data-testid="badge"]').text()).toBe('Complete')
    expect(section('waf').find('[data-testid="reason"]').exists()).toBe(false)
    expect(section('waf').text()).toContain('WAF de-duplicated events, not exact request counts')
  })

  it('unavailableHidesNumbers: an unavailable section shows dashes, never zero, and no chart', async () => {
    fetchDashboard.mockResolvedValue(snapshot({ status: 'unavailable', reason: 'missing' }, okWaf()))
    await render()

    for (const name of ['requests', 'uniqueIps', 'status4xx', 'status5xx']) {
      expect(stat(name)).toBe('—')
    }
    const traffic = section('traffic')
    expect(traffic.get('[data-testid="badge"]').text()).toBe('Unavailable')
    expect(traffic.get('[data-testid="reason"]').text()).toBe('Log file not found')
    expect(traffic.find('[data-testid="status-list"]').exists()).toBe(false)
    expect(traffic.find('[data-testid="observed"]').exists()).toBe(false)
    expect(traffic.get('[data-testid="trend-traffic"]').isVisible()).toBe(false)
  })

  it('oneSectionFailingKeepsOther: WAF unavailable leaves traffic numbers intact', async () => {
    fetchDashboard.mockResolvedValue(snapshot(okTraffic(0), { status: 'unavailable', reason: 'not_configured' }))
    await render()

    expect(stat('requests')).toBe('0')
    expect(stat('status4xx')).toBe('3')
    expect(stat('wafBlocks')).toBe('—')
    expect(section('waf').get('[data-testid="reason"]').text()).toBe('WAF not configured')
    expect(section('waf').find('[data-testid="recent"]').exists()).toBe(false)
    expect(section('traffic').findAll('[data-testid="status-list"] li')).toHaveLength(3)
  })

  it('qpsStaysSiteWide: the QPS panel keeps the all-sites label and request when a single site is selected', async () => {
    await render()
    expect(fetchQps).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="stat-qps"]').exists()).toBe(false)

    await choose('ASelect', 's1')

    expect(fetchDashboard).toHaveBeenLastCalledWith('s1', 86400)
    expect(wrapper.get('[data-testid="qps-scope"]').text()).toBe('All sites (this instance)')
    expect(wrapper.get('[data-testid="qps-value"]').text()).toBe('—')
    // QPS 不帶站台參數，也不因切換站台重新請求
    expect(fetchQps).toHaveBeenCalledTimes(1)
    expect(fetchQps.mock.calls.every((call) => call.length === 0)).toBe(true)
  })

  it('renders trends, categories and at most ten recent events', async () => {
    setMessages({ ...labels, 'crowdsecGuardStr.wafCat_crs_sqli': 'SQL injection' })
    const categorized: Waf = { ...wafData(), categories: [{ key: 'crs-sqli', count: 5 }, { key: 'brand-new', count: 4 }] }
    fetchDashboard.mockResolvedValue(snapshot(okTraffic(), { ...okWaf(), data: categorized }))
    await render()

    expect(init).toHaveBeenCalledTimes(2)
    const options = setOption.mock.calls.map((c) => c[0] as { series: { data: [number, number][] }[] })
    expect(options.map((o) => o.series[0].data)).toEqual([[[1000, 60], [2000, 60]], [[1000, 4], [2000, 5]]])
    const rows = section('waf').findAll('[data-testid="recent"] tbody tr')
    expect(rows).toHaveLength(10)
    expect(rows[0].text()).toContain('10.0.0.0')
    expect(rows[0].text()).toContain('dashboardStr.countryUnknown')
    expect(rows[1].text()).toContain('—')
    expect(rows[2].text()).toContain('TW')
    const categories = section('waf').findAll('[data-testid="category-list"] li')
    expect(categories[0].text()).toContain('SQL injection')
    expect(categories[1].text()).toContain('brand-new')
    expect(section('waf').get('[data-testid="category-list"]').text()).not.toContain('crowdsecGuardStr.')

    window.dispatchEvent(new Event('resize'))
    expect(resize).toHaveBeenCalledTimes(2)
  })

  it('singleBucketVisible: a lone 24-hour bucket is drawn with a point on an axis one hour either side (E-502)', async () => {
    const at = 7_200_000
    const lone: Traffic = { ...trafficData(20), buckets: [{ at, count: 20 }] }
    fetchDashboard.mockResolvedValue({ ...snapshot({ ...okTraffic(), data: lone }, okWaf()), from: 0, to: 86_400_000 })
    await render()

    const option = setOption.mock.calls[0][0] as { xAxis: unknown; series: { showSymbol: boolean; data: [number, number][] }[] }
    expect(option.xAxis).toEqual({ type: 'time', min: at - 3_600_000, max: at + 3_600_000 })
    expect(option.series[0].showSymbol).toBe(true)
    expect(option.series[0].data).toEqual([[at, 20]])
  })

  it('shows empty-state text when a section has data but nothing to list', async () => {
    const empty: Waf = { ...wafData(0), buckets: [], categories: [], recent: [] }
    const quiet: Traffic = { ...trafficData(0), statuses: [], buckets: [] }
    fetchDashboard.mockResolvedValue(snapshot({ ...okTraffic(0), data: quiet }, { ...okWaf(0), data: empty }))
    await render()

    expect(stat('wafBlocks')).toBe('0')
    expect(section('traffic').text()).toContain('dashboardStr.noData')
    expect(section('waf').findAll('[data-testid="recent"] tbody tr')).toHaveLength(0)
    expect(section('waf').text()).toContain('dashboardStr.noRecent')
  })

  it('a failed request shows the mapped error and hides every number', async () => {
    await render()
    fetchDashboard.mockRejectedValueOnce(new ApiError('invalid_server'))

    await choose('ASelect', 's1')

    expect(wrapper.get('[data-testid="load-error"]').text()).toContain('This site cannot be selected')
    expect(stat('requests')).toBe('—')
    expect(stat('wafBlocks')).toBe('—')
    expect(wrapper.find('[data-testid="section-traffic"] [data-testid="badge"]').exists()).toBe(false)

    await choose('ASelect', '')
    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
    expect(stat('requests')).toBe('120')
  })

  it('unexpected errors show a generic message, never the raw text', async () => {
    fetchDashboard.mockRejectedValue(new Error('java.io.IOException /home/nginxWebUI/log/access.log'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render()

    const text = wrapper.get('[data-testid="load-error"]').text()
    expect(text).toContain('Failed to load')
    expect(text).not.toContain('access.log')
  })

  it('session expiry leaves the page quiet (http.ts redirects)', async () => {
    fetchDashboard.mockRejectedValue(new SessionExpiredError('x'))
    await render()

    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
  })

  it('site list failure keeps the all-sites filter usable', async () => {
    fetchServers.mockRejectedValue(new ApiError(''))
    await render()

    expect(fetchDashboard).toHaveBeenCalledWith('', 86400)
    expect(stat('requests')).toBe('120')
  })

  it('switching filters clears the old numbers until the new snapshot arrives', async () => {
    await render()
    expect(stat('requests')).toBe('120')
    const pending = deferred<DashboardSnapshot>()
    fetchDashboard.mockReturnValueOnce(pending.promise)

    await choose('ASelect', 's2')

    expect(stat('requests')).toBe('—')
    expect(stat('wafBlocks')).toBe('—')
    expect(wrapper.find('[data-testid="section-traffic"] [data-testid="badge"]').exists()).toBe(false)

    pending.resolve(snapshot(okTraffic(333), okWaf(33), 's2'))
    await flushPromises()
    expect(stat('requests')).toBe('333')
  })

  it('polling and refresh keep the current numbers while the request is pending', async () => {
    await render()
    const pending = deferred<DashboardSnapshot>()
    fetchDashboard.mockReturnValueOnce(pending.promise)

    await wrapper.get('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    expect(stat('requests')).toBe('120')
    pending.resolve(snapshot(okTraffic(140), okWaf()))
    await flushPromises()
    expect(stat('requests')).toBe('140')
  })

  it('a chart failure keeps the numbers and shows no load error', async () => {
    setOption.mockImplementationOnce(() => {
      throw new Error('canvas failed')
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render()

    expect(stat('requests')).toBe('120')
    expect(stat('wafBlocks')).toBe('9')
    expect(section('traffic').get('[data-testid="badge"]').text()).toBe('Partial')
    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
    expect(logged).toHaveBeenCalled()
  })

  it('an aborted request is not reported as a load error', async () => {
    fetchDashboard.mockRejectedValue(new DOMException('aborted', 'AbortError'))
    await render()

    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
  })

  it('skips polling while the page is hidden', async () => {
    await render()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(fetchDashboard).toHaveBeenCalledTimes(1)

    hidden.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fetchDashboard).toHaveBeenCalledTimes(2)
    hidden.mockRestore()
  })

  it('filters are labelled for assistive technology', async () => {
    await render()

    const input = wrapper.get('.dash-site input')
    expect(input.attributes('role')).toBe('combobox')
    expect(wrapper.get(`label[for="${input.attributes('id')}"]`).text()).toBe('dashboardStr.site')
    const group = wrapper.get('.dash-span')
    expect(group.attributes('role')).toBe('radiogroup')
    expect(group.attributes('aria-label')).toBe('dashboardStr.span')
  })

  it('a failing traffic chart does not stop the WAF chart from being drawn', async () => {
    setOption.mockImplementationOnce(() => {
      throw new Error('canvas failed')
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await render()

    expect(setOption).toHaveBeenCalledTimes(2)
    const waf = setOption.mock.calls[1][0] as { series: { data: [number, number][] }[] }
    expect(waf.series[0].data).toEqual([[1000, 4], [2000, 5]])
    expect(logged).toHaveBeenCalledTimes(1)
  })

  it('unmounting aborts the pending snapshot request', async () => {
    await render()
    expect(abortDashboard).not.toHaveBeenCalled()

    wrapper.unmount()

    expect(abortDashboard).toHaveBeenCalledTimes(1)
  })

  it('reloads at once when the tab becomes visible after a full poll interval', async () => {
    await render()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)

    // 隱藏時輪詢略過；回到可見前不載入
    await vi.advanceTimersByTimeAsync(30_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(fetchDashboard).toHaveBeenCalledTimes(1)

    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(fetchDashboard).toHaveBeenCalledTimes(2)

    // 剛載入過，再次切回可見不重複載入
    await vi.advanceTimersByTimeAsync(10_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(fetchDashboard).toHaveBeenCalledTimes(2)
    hidden.mockRestore()
  })

  it('becoming visible within the poll interval does not reload, and unmount removes the listener', async () => {
    await render()
    await vi.advanceTimersByTimeAsync(29_999)

    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(fetchDashboard).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    vi.setSystemTime(Date.now() + 120_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(fetchDashboard).toHaveBeenCalledTimes(1)
  })

  it('the globe shows loading while waiting for a snapshot and unavailable only after a failure', async () => {
    const first = deferred<DashboardSnapshot>()
    fetchDashboard.mockReturnValueOnce(first.promise)
    await render()
    const globe = wrapper.findComponent({ name: 'GlobePanel' })
    expect(globe.props('loading')).toBe(true)
    expect(globe.find('[data-testid="globe-loading"]').exists()).toBe(true)
    expect(globe.find('[data-testid="globe-unavailable"]').exists()).toBe(false)

    first.resolve(snapshot(okTraffic(), okWaf()))
    await flushPromises()
    expect(globe.props('loading')).toBe(false)

    const next = deferred<DashboardSnapshot>()
    fetchDashboard.mockReturnValueOnce(next.promise)
    await choose('ASelect', 's2')
    expect(globe.props('loading')).toBe(true)

    fetchDashboard.mockRejectedValueOnce(new ApiError('invalid_server'))
    await choose('ASelect', 's1')
    expect(globe.props('loading')).toBe(false)
    expect(globe.find('[data-testid="globe-unavailable"]').exists()).toBe(true)
  })

  it('passes traffic countries and status to the globe panel, unavailable without a snapshot', async () => {
    await render()

    const globe = wrapper.findComponent({ name: 'GlobePanel' })
    expect(globe.props('countries')).toEqual([{ code: 'TW', count: 100 }])
    expect(globe.props('status')).toBe('partial')
    expect(globe.findAll('[data-testid="country-rank"] li')).toHaveLength(1)

    fetchDashboard.mockRejectedValueOnce(new ApiError('invalid_server'))
    await choose('ASelect', 's1')

    expect(globe.props('countries')).toEqual([])
    expect(globe.props('status')).toBe('unavailable')
    expect(globe.find('[data-testid="country-rank"]').exists()).toBe(false)
  })

  it('pollsEvery30sAndClearsOnUnmount: polls every 30 seconds and stops after unmount', async () => {
    await render()
    expect(fetchDashboard).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(fetchDashboard).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchDashboard).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fetchDashboard).toHaveBeenCalledTimes(3)

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(fetchDashboard).toHaveBeenCalledTimes(3)
    expect(dispose).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('heading level two renders h2', async () => {
    await render({ headingLevel: 2 })

    const title = wrapper.get('#dashboard-title')
    expect(title.element.tagName).toBe('H2')
    expect(title.text()).toBe('Dashboard')
    expect(title.classes()).toContain('dash-title')
    expect(wrapper.find('h1').exists()).toBe(false)
    expect(wrapper.get('section.dashboard').attributes('aria-labelledby')).toBe('dashboard-title')
  })

  it('heading level defaults to h1', async () => {
    await render()

    expect(wrapper.get('#dashboard-title').element.tagName).toBe('H1')
  })
})

describe('mountDashboard', () => {
  beforeEach(() => {
    vi.useRealTimers()
    loadMessages.mockResolvedValue('en_US')
    fetchShellBootstrap.mockResolvedValue(shell(1))
  })

  const qpsButtons = () => ({
    retry: document.querySelector('#dashboardApp [data-testid="qps-retry"]'),
    disable: document.querySelector('#dashboardApp [data-testid="qps-disable"]'),
  })

  it('mounts into #dashboardApp', async () => {
    document.body.innerHTML = '<div id="dashboardApp" data-load-failed="Load failed"></div>'

    const app = await mountDashboard()
    await flushPromises()

    expect(document.querySelector('#dashboardApp h1')?.textContent).toBe('Dashboard')
    app?.unmount()
  })

  it('does nothing when the container is absent', async () => {
    document.body.innerHTML = ''

    expect(await mountDashboard()).toBeNull()
    expect(loadMessages).not.toHaveBeenCalled()
    expect(fetchShellBootstrap).not.toHaveBeenCalled()
  })

  it('shows a readable message inside the container when loading fails, without redirecting', async () => {
    document.body.innerHTML = '<div id="dashboardApp" data-load-failed="Load failed"></div><div id="legacy">monitor</div>'
    loadMessages.mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const href = window.location.href

    expect(await mountDashboard()).toBeNull()

    expect(document.getElementById('dashboardApp')?.textContent).toBe('Load failed')
    expect(document.getElementById('legacy')?.textContent).toBe('monitor')
    expect(window.location.href).toBe(href)
  })

  it('a render error after mounting replaces the dashboard with the message, not the page', async () => {
    document.body.innerHTML = '<div id="dashboardApp" data-load-failed="Load failed"></div>'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const Broken = { setup() { throw new Error('setup failed') } }

    await mountDashboard(async () => ({ default: Broken }))

    expect(document.getElementById('dashboardApp')?.textContent).toBe('Load failed')
  })

  it('session expiry during load leaves the container alone', async () => {
    document.body.innerHTML = '<div id="dashboardApp" data-load-failed="Load failed"></div>'
    loadMessages.mockRejectedValue(new SessionExpiredError('x'))

    expect(await mountDashboard()).toBeNull()
    expect(document.getElementById('dashboardApp')?.textContent).toBe('')
  })

  it('passes canManage from shell bootstrap', async () => {
    // applyFailed 時重試與停用兩個條件都成立，只剩角色決定顯示與否
    fetchQps.mockResolvedValue({ status: 'unavailable', reason: 'applyFailed' })
    for (const [type, shown] of [[0, true], [1, false]] as const) {
      document.body.innerHTML = '<div id="dashboardApp" data-load-failed="Load failed"></div>'
      fetchShellBootstrap.mockClear()
      fetchShellBootstrap.mockResolvedValue(shell(type))

      const app = await mountDashboard()
      try {
        await flushPromises()

        expect(fetchShellBootstrap, `type ${type}`).toHaveBeenCalledTimes(1)
        expect(document.querySelector('#dashboardApp h1')?.textContent, `type ${type}`).toBe('Dashboard')
        expect(qpsButtons().retry !== null, `type ${type} retry`).toBe(shown)
        expect(qpsButtons().disable !== null, `type ${type} disable`).toBe(shown)
      } finally {
        app?.unmount()
      }
    }
  })

  it('shell bootstrap failure mounts read only', async () => {
    fetchQps.mockResolvedValue({ status: 'unavailable', reason: 'applyFailed' })
    fetchShellBootstrap.mockRejectedValue(new ApiError('', 500))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    document.body.innerHTML = '<div id="dashboardApp" data-load-failed="Load failed"></div>'

    const app = await mountDashboard()
    try {
      await flushPromises()

      expect(app).not.toBeNull()
      expect(document.querySelector('#dashboardApp h1')?.textContent).toBe('Dashboard')
      expect(document.getElementById('dashboardApp')?.textContent).not.toContain('Load failed')
      expect(document.querySelector('#dashboardApp [data-testid="qps-panel"]')).not.toBeNull()
      expect(qpsButtons()).toEqual({ retry: null, disable: null })
    } finally {
      app?.unmount()
    }
  })
})

describe('DashboardPage trend chart sizing', () => {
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
    const height = 220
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

  const charts = new Map<Element, ReturnType<typeof init>>()
  const traffic = () => wrapper.get('[data-testid="trend-traffic"]').element
  const waf = () => wrapper.get('[data-testid="trend-waf"]').element
  const resizes = (el: Element) => charts.get(el)!.resize.mock.calls.length

  function separateCharts(failure?: Error) {
    init.mockImplementation((...args: HTMLElement[]) => {
      const [el] = args
      if (failure && el.dataset.testid === 'trend-traffic') throw failure
      const chart = { setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn() }
      charts.set(el, chart)
      return chart
    })
  }

  afterEach(() => {
    charts.clear()
    init.mockImplementation(() => ({ setOption, dispose, resize }))
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // R6
  it('observes both trend containers and resizes the chart whose container changed', async () => {
    separateCharts()
    await render()
    const targets = [traffic(), waf()]
    for (const el of targets) expect(count(el)).toBeGreaterThan(0)
    for (const el of targets) {
      const before = resizes(el)
      notify(el)
      expect(resizes(el)).toBeGreaterThan(before)
    }
  })

  // R7
  it('stops observing before disposing each trend chart and ignores a late size notification', async () => {
    // Arrange
    separateCharts()
    await render()
    const targets = [traffic(), waf()]
    for (const el of targets) expect(count(el)).toBeGreaterThan(0)

    // Act
    wrapper.unmount()

    // Assert
    for (const el of targets) {
      for (const observer of watching(el)) {
        expect(observer.disconnect).toHaveBeenCalledTimes(1)
        expect(observer.disconnect.mock.invocationCallOrder[0]).toBeLessThan(charts.get(el)!.dispose.mock.invocationCallOrder[0])
      }
    }
    const before = targets.map(resizes)
    targets.forEach(notify)
    expect(targets.map(resizes)).toEqual(before)
  })

  // K3
  it('works without ResizeObserver: trend charts draw and still resize on window resize and on the next poll', async () => {
    // Arrange
    vi.stubGlobal('ResizeObserver', undefined)
    const error = vi.spyOn(console, 'error')

    // Act
    await render()

    // Assert
    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
    expect(stat('requests')).toBe('120')
    expect(init).toHaveBeenCalledTimes(2)
    expect(setOption).toHaveBeenCalledTimes(2)
    expect(setOption.mock.calls.map(([option]) => option.series[0].data)).toEqual([
      [[1000, 60], [2000, 60]], [[1000, 4], [2000, 5]],
    ])
    window.dispatchEvent(new Event('resize'))
    expect(resize).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(resize).toHaveBeenCalledTimes(4)
    expect(setOption).toHaveBeenCalledTimes(4)
    expect(error).not.toHaveBeenCalled()
  })

  // C1
  it('starts observing a trend chart first drawn by a later snapshot', async () => {
    // Arrange
    separateCharts()
    fetchDashboard.mockResolvedValueOnce(snapshot(okTraffic(), { status: 'unavailable', reason: 'not_configured' }))
    await render()
    expect(count(traffic())).toBeGreaterThan(0)
    expect(count(waf())).toBe(0)

    // Act
    await wrapper.get('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    // Assert
    const el = waf()
    expect(count(el)).toBeGreaterThan(0)
    const before = resizes(el)
    notify(el)
    expect(resizes(el)).toBeGreaterThan(before)
  })

  // C2
  it('keeps one observation per trend container across polls', async () => {
    separateCharts()
    await render()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchDashboard).toHaveBeenCalledTimes(3)
    expect(count(traffic())).toBe(1)
    expect(count(waf())).toBe(1)
  })

  // C3
  it('does not observe the container of a trend chart that failed to initialise', async () => {
    // Arrange
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('traffic init failed')
    separateCharts(failure)

    // Act
    await render()

    // Assert
    expect(init).toHaveBeenCalledWith(traffic())
    expect(error.mock.calls.some(([cause]) => cause === failure)).toBe(true)
    expect(count(traffic())).toBe(0)
    expect(init).toHaveBeenCalledWith(waf())
    expect(charts.get(waf())!.setOption.mock.calls[0][0].series[0].data).toEqual([[1000, 4], [2000, 5]])
    expect(stat('requests')).toBe('120')
    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
    expect(count(waf())).toBeGreaterThan(0)
  })
})

describe('DashboardPage extra stat cards', () => {
  const observers: StatObserver[] = []
  class StatObserver {
    targets = new Set<Element>()
    observe = vi.fn((el: Element) => { this.targets.add(el) })
    disconnect = vi.fn()
    constructor(readonly callback: ResizeObserverCallback) {
      observers.push(this)
    }
  }
  const extraCards: StatCard[] = [
    { name: 'cpu', label: 'CPU', value: '0.75%', sub: '( 4 / 4 )' },
    { name: 'mem', label: 'Memory', value: '—', sub: '( - )', busy: true },
    { name: 'disk', label: 'Disk', value: '24.81%', sub: '( 6.6 GiB / 26.7 GiB )' },
  ]
  const cards = () => wrapper.findAll('[data-testid^="stat-"]')
  const stats = () => wrapper.get('.dash-stats')

  beforeEach(() => {
    observers.length = 0
    vi.stubGlobal('ResizeObserver', StatObserver)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function resizeTo(width: number) {
    const el = wrapper.get('.dashboard').element
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: width })
    for (const observer of observers.filter((o) => o.targets.has(el))) {
      observer.callback([{ target: el, contentRect: { width } } as ResizeObserverEntry], observer as unknown as ResizeObserver)
    }
    await flushPromises()
  }

  it('extra cards follow the five cards in order', async () => {
    await render({ extraCards })

    expect(cards().map((card) => card.attributes('data-testid'))).toEqual(
      ['requests', 'uniqueIps', 'status4xx', 'status5xx', 'wafBlocks', 'cpu', 'mem', 'disk'].map((name) => `stat-${name}`),
    )
    for (const [i, card] of cards().slice(5).entries()) {
      expect(card.get('.stat-label').text()).toBe(extraCards[i].label)
      expect(card.get('.stat-value').text()).toBe(extraCards[i].value)
      expect(card.get('.stat-sub').text()).toBe(extraCards[i].sub)
    }
    expect(cards().map((card) => card.attributes('aria-busy'))).toEqual([
      undefined, undefined, undefined, undefined, undefined, undefined, 'true', undefined,
    ])
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
  })

  it('without extra cards the stats markup is unchanged', async () => {
    await render()

    expect(cards()).toHaveLength(5)
    expect(stats().attributes('data-cols')).toBeUndefined()
    expect(stats().find('.stat-node, .stat-sub, [aria-busy]').exists()).toBe(false)
  })

  it('stats get data-cols from the observed width', async () => {
    await render({ extraCards })

    for (const [width, columns] of [[910, '4'], [1010, '8'], [599, '2']] as const) {
      await resizeTo(width)
      expect(stats().attributes('data-cols'), String(width)).toBe(columns)
    }

    const dashboard = wrapper.get('.dashboard').element
    const watching = observers.filter((o) => o.targets.has(dashboard))
    expect(watching).toHaveLength(1)
    wrapper.unmount()
    expect(watching[0].disconnect).toHaveBeenCalled()
  })

  it('falls back to four columns without ResizeObserver', async () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const error = vi.spyOn(console, 'error')

    await render({ extraCards })

    expect(stats().attributes('data-cols')).toBe('4')
    expect(cards()).toHaveLength(8)
    expect(error).not.toHaveBeenCalled()
  })

  it('long node label is ellipsized with the full text in title', async () => {
    const tag = 'n'.repeat(80)
    await render({ extraCards: [{ ...extraCards[0], tag }, ...extraCards.slice(1)] })

    const nodes = wrapper.findAll('.stat-node')
    expect(nodes).toHaveLength(1)
    expect(nodes[0].text()).toBe(tag)
    expect(nodes[0].attributes('title')).toBe(tag)
  })

  it('below-stats slot renders after the stats row', async () => {
    wrapper = mount(DashboardPage, {
      attachTo: document.body,
      slots: { 'below-stats': '<p data-testid="below">below</p>' },
    })
    await flushPromises()

    expect(stats().element.nextElementSibling).toBe(wrapper.get('[data-testid="below"]').element)
  })
})
