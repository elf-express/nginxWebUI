import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import type { ShellBootstrap } from '../../shared/shellBootstrap'
import InitGuideModal from './InitGuideModal.vue'
import MonitorPage from './MonitorPage.vue'
import NetChart from './NetChart.vue'
import SystemCard from './SystemCard.vue'
import type { MonitorPageData } from './types'

const { fetchMonitorPageData } = vi.hoisted(() => ({ fetchMonitorPageData: vi.fn() }))
vi.mock('./api', () => ({ fetchMonitorPageData }))
const { fetchShellBootstrap } = vi.hoisted(() => ({ fetchShellBootstrap: vi.fn() }))
vi.mock('../../shared/shellBootstrap', () => ({ fetchShellBootstrap }))
vi.mock('../../shared/loadFailure')

const labels: Record<string, string> = {
  'menuStr.monitor': 'System status',
  'commonStr.home': 'Home',
  'monitorStr.init': 'Initialise Nginx',
  'monitorStr.initPending': 'Nginx paths are not set',
  'monitorStr.initPendingReadOnly': 'Nginx paths are not set; contact a super administrator',
  'monitorStr.nodeNote': 'The data below is from node {0}',
}

/** DashboardPage 是 defineAsyncComponent 動態載入，用 stub 本身找元件 */
const DashboardPage = { props: ['canManage', 'headingLevel'], template: '<div data-testid="dashboard-stub"></div>' }

/** 子元件各有自己的測試；這裡只看傳進去的 props 與排列 */
const stubs = {
  DashboardPage,
  SystemCard: { props: ['disks'], template: '<div data-testid="system-stub"></div>' },
  NetChart: { template: '<div data-testid="net-stub"></div>' },
  InitGuideModal: { props: ['open', 'nginxExe', 'nginxDir'], emits: ['close'], template: '<div></div>' },
}

const pageData = (patch: Partial<MonitorPageData> = {}): MonitorPageData => ({
  disks: [{ path: '/', used: '1G', total: '2G', percent: 50 }],
  isInit: true,
  nginxExe: '/usr/sbin/nginx',
  nginxDir: '/etc/nginx',
  ...patch,
})
const shell = (type: 0 | 1, node: ShellBootstrap['node'] = { kind: 'local', label: '' }) =>
  ({ admin: { name: 'e624', type }, node }) as unknown as ShellBootstrap

enableAutoUnmount(afterEach)

let wrapper: VueWrapper
let replace: ReturnType<typeof vi.fn>

async function render() {
  wrapper = mount(MonitorPage, { attachTo: document.body, global: { stubs } })
  await flushPromises()
}
const guide = () => wrapper.getComponent(InitGuideModal)
const loadAlert = () => wrapper.find('.ant-alert-error')
const notice = () => wrapper.find('[data-testid="init-notice"]')

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  replace = vi.fn()
  vi.stubGlobal('window', Object.create(window, {
    location: { value: { pathname: '/adminPage/monitor', search: '?x=1', replace } },
  }))
  setMessages(labels)
  fetchMonitorPageData.mockResolvedValue(pageData())
  fetchShellBootstrap.mockResolvedValue(shell(0))
  vi.mocked(nodeOutdatedMessage).mockResolvedValue(null)
})
afterEach(() => {
  vi.unstubAllGlobals()
  setMessages({})
  document.body.innerHTML = ''
})

describe('MonitorPage', () => {
  it('page frame title and breadcrumb are the monitor page', async () => {
    await render()

    expect(wrapper.get('h1').text()).toBe('System status')
    expect(wrapper.findAll('h1')).toHaveLength(1)
    expect(wrapper.get('.spa-breadcrumb').text()).toMatch(/Home.*System status/)
  })

  it('reads page data and shell bootstrap in parallel', async () => {
    fetchMonitorPageData.mockReturnValue(new Promise(() => {}))
    fetchShellBootstrap.mockReturnValue(new Promise(() => {}))

    await render()

    expect(fetchMonitorPageData).toHaveBeenCalledTimes(1)
    expect(fetchShellBootstrap).toHaveBeenCalledTimes(1)
  })

  it('dashboard section sits above the system card and the net chart', async () => {
    await render()

    const section = wrapper.get('section#dashboardApp')
    expect(section.find('[data-testid="dashboard-stub"]').exists()).toBe(true)
    const system = wrapper.get('[data-testid="system-stub"]').element
    const net = wrapper.get('[data-testid="net-stub"]').element
    expect(section.element.compareDocumentPosition(system) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(system.compareDocumentPosition(net) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(wrapper.get('[data-testid="monitor-grid"]').element.contains(system)).toBe(true)
    expect(wrapper.get('[data-testid="monitor-grid"]').element.contains(net)).toBe(true)
  })

  it('dashboard gets heading level two and the role from the shell', async () => {
    await render()

    expect(wrapper.getComponent(DashboardPage).props()).toMatchObject({ canManage: true, headingLevel: 2 })
  })

  it('limited account dashboard cannot manage', async () => {
    fetchShellBootstrap.mockResolvedValue(shell(1))
    await render()

    expect(wrapper.getComponent(DashboardPage).props('canManage')).toBe(false)
  })

  it('system card gets the disks from page data', async () => {
    await render()

    expect(wrapper.getComponent(SystemCard).props('disks')).toEqual(pageData().disks)
    expect(wrapper.findComponent(NetChart).exists()).toBe(true)
  })

  it('initialised page shows no notice and keeps the guide closed', async () => {
    await render()

    expect(notice().exists()).toBe(false)
    expect(guide().props('open')).toBe(false)
  })

  it('super admin not initialised opens the guide with the page data paths', async () => {
    fetchMonitorPageData.mockResolvedValue(pageData({ isInit: false, nginxExe: 'e', nginxDir: 'd' }))
    await render()

    expect(guide().props()).toMatchObject({ open: true, nginxExe: 'e', nginxDir: 'd' })
  })

  it('closing the guide shows the pending notice and the init button reopens it', async () => {
    fetchMonitorPageData.mockResolvedValue(pageData({ isInit: false }))
    await render()

    guide().vm.$emit('close')
    await flushPromises()
    expect(guide().props('open')).toBe(false)
    expect(notice().text()).toContain('Nginx paths are not set')
    const button = wrapper.get('[data-testid="init-open"]')
    expect(button.text()).toBe('Initialise Nginx')
    await button.trigger('click')

    expect(guide().props('open')).toBe(true)
  })

  it('limited account not initialised sees only the read only notice', async () => {
    fetchShellBootstrap.mockResolvedValue(shell(1))
    fetchMonitorPageData.mockResolvedValue(pageData({ isInit: false }))
    await render()

    expect(notice().text()).toBe('Nginx paths are not set; contact a super administrator')
    expect(wrapper.find('[data-testid="init-open"]').exists()).toBe(false)
    expect(wrapper.findComponent(InitGuideModal).exists() && guide().props('open')).toBe(false)
  })

  it('remote node shows the node note literally above the system card', async () => {
    fetchShellBootstrap.mockResolvedValue(shell(0, { kind: 'remote', label: '<b>n1</b>' }))
    await render()

    const note = wrapper.get('[data-testid="node-note"]')
    expect(note.text()).toBe('The data below is from node <b>n1</b>')
    expect(note.find('b').exists()).toBe(false)
    const system = wrapper.get('[data-testid="system-stub"]').element
    expect(note.element.compareDocumentPosition(system) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('local node has no node note', async () => {
    await render()

    expect(wrapper.find('[data-testid="node-note"]').exists()).toBe(false)
  })

  it.each([
    ['404', new ApiError('', 404), 1],
    ['500', new ApiError('', 500), 0],
    ['network', new TypeError('Failed to fetch'), 0],
  ])('page data failure shows load error and reload recovers (%s)', async (_name, error, asked) => {
    fetchMonitorPageData.mockRejectedValueOnce(error)
    await render()

    expect(loadAlert().text()).toContain('spaStr.loadFailed')
    expect(loadAlert().get('button').text()).toBe('spaStr.reload')
    expect(nodeOutdatedMessage).toHaveBeenCalledTimes(asked)
    expect(replace).not.toHaveBeenCalled()

    await loadAlert().get('button').trigger('click')
    await flushPromises()

    expect(fetchMonitorPageData).toHaveBeenCalledTimes(2)
    expect(loadAlert().exists()).toBe(false)
    expect(wrapper.findComponent(SystemCard).exists()).toBe(true)
  })

  it('pageData 404 on a remote node shows node outdated', async () => {
    vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
    fetchMonitorPageData.mockRejectedValueOnce(new ApiError('', 404))
    await render()

    expect(loadAlert().text()).toContain('OUTDATED')
    expect(loadAlert().get('button').text()).toBe('spaStr.reload')
    expect(wrapper.text()).not.toContain('spaStr.loadFailed')
    expect(replace).not.toHaveBeenCalled()
    expect(fetchMonitorPageData).toHaveBeenCalledTimes(1)

    let finish!: (data: MonitorPageData) => void
    fetchMonitorPageData.mockReturnValueOnce(new Promise<MonitorPageData>((resolve) => { finish = resolve }))
    await loadAlert().get('button').trigger('click')
    // 讀取中先收起錯誤狀態
    expect(loadAlert().exists()).toBe(false)
    finish(pageData())
    await flushPromises()

    expect(fetchMonitorPageData).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('OUTDATED')
    expect(wrapper.findComponent(SystemCard).exists()).toBe(true)
  })

  it('page data session expiry does not go legacy', async () => {
    fetchMonitorPageData.mockRejectedValue(new SessionExpiredError(''))
    await render()

    expect(replace).not.toHaveBeenCalled()
    expect(loadAlert().exists()).toBe(false)
  })

  it('bootstrap failure treated as limited local', async () => {
    fetchShellBootstrap.mockRejectedValue(new ApiError('', 500))
    fetchMonitorPageData.mockResolvedValue(pageData({ isInit: false }))
    await render()

    expect(replace).not.toHaveBeenCalled()
    expect(wrapper.getComponent(DashboardPage).props('canManage')).toBe(false)
    expect(notice().text()).toBe('Nginx paths are not set; contact a super administrator')
    expect(wrapper.find('[data-testid="init-open"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="node-note"]').exists()).toBe(false)
    expect(wrapper.findComponent(SystemCard).exists()).toBe(true)
  })
})
