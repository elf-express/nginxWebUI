import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import type { ShellBootstrap } from '../../shared/shellBootstrap'
import type { StatCard } from '../dashboard/model'
import InitGuideModal from './InitGuideModal.vue'
import MonitorPage from './MonitorPage.vue'
import type { MonitorLoad, MonitorPageData } from './types'

const { fetchMonitorPageData } = vi.hoisted(() => ({ fetchMonitorPageData: vi.fn() }))
vi.mock('./api', () => ({ fetchMonitorPageData }))
const { fetchShellBootstrap } = vi.hoisted(() => ({ fetchShellBootstrap: vi.fn() }))
vi.mock('../../shared/shellBootstrap', () => ({ fetchShellBootstrap }))
const { useSystemLoad } = vi.hoisted(() => ({ useSystemLoad: vi.fn() }))
vi.mock('./useSystemLoad', () => ({ useSystemLoad }))
vi.mock('../../shared/loadFailure')

const labels: Record<string, string> = {
  'menuStr.monitor': 'System status',
  'commonStr.home': 'Home',
  'monitorStr.init': 'Initialise Nginx',
  'monitorStr.initPending': 'Nginx paths are not set',
  'monitorStr.initPendingReadOnly': 'Nginx paths are not set; contact a super administrator',
  'monitorStr.nodeNote': 'The data below is from node {0}',
  'monitorStr.nodeTag': 'Node {0}',
}

/** DashboardPage 是 defineAsyncComponent 動態載入，用 stub 本身找元件 */
const DashboardPage = {
  props: ['canManage', 'headingLevel', 'extraCards'],
  template: '<div data-testid="dashboard-stub"><slot name="below-stats" /></div>',
}

/** 子元件各有自己的測試；這裡只看傳進去的 props 與排列 */
const stubs = {
  DashboardPage,
  InitGuideModal: { props: ['open', 'nginxExe', 'nginxDir'], emits: ['close'], template: '<div></div>' },
}

const pageData = (patch: Partial<MonitorPageData> = {}): MonitorPageData => ({
  disks: [{ path: '/', used: '1G', total: '2G', percent: 50 }],
  isInit: true,
  nginxExe: '/usr/sbin/nginx',
  nginxDir: '/etc/nginx',
  ...patch,
})
const load: MonitorLoad = { cpuRatio: '12.34%', memRatio: '45.60%', cpuCount: 4, threadCount: 8, usedMemory: '1.00G', totalMemorySize: '8.00G' }
const second: MonitorLoad = { cpuRatio: '56.78%', memRatio: '67.89%', cpuCount: 4, threadCount: 9, usedMemory: '2.00G', totalMemorySize: '8.00G' }
const shell = (type: 0 | 1, node: ShellBootstrap['node'] = { kind: 'local', label: '' }) =>
  ({ admin: { name: 'e624', type }, node }) as unknown as ShellBootstrap

enableAutoUnmount(afterEach)

let wrapper: VueWrapper
let replace: ReturnType<typeof vi.fn>
/** useSystemLoad 替身的回傳值，測試直接改 */
let info: Ref<MonitorLoad | null>
let failed: Ref<boolean>
let reload: ReturnType<typeof vi.fn>

async function render() {
  wrapper = mount(MonitorPage, { attachTo: document.body, global: { stubs } })
  await flushPromises()
}
const guide = () => wrapper.getComponent(InitGuideModal)
const loadAlert = () => wrapper.find('.ant-alert-error')
const notice = () => wrapper.find('[data-testid="init-notice"]')
const cards = () => (wrapper.getComponent(DashboardPage).props('extraCards') ?? []) as StatCard[]
const card = (name: string) => cards().find((item) => item.name === name)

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
  info = ref(load)
  failed = ref(false)
  reload = vi.fn()
  useSystemLoad.mockReturnValue({ info, failed, reload })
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

  it('dashboard gets the three system cards and the page has no monitor grid', async () => {
    await render()

    expect(wrapper.find('section#dashboardApp [data-testid="dashboard-stub"]').exists()).toBe(true)
    expect(cards().map((item) => item.name)).toEqual(['cpu', 'mem', 'disk'])
    expect(card('cpu')?.value).toBe('12.34%')
    expect(card('mem')?.value).toBe('45.60%')
    expect(wrapper.findAll('[data-testid="monitor-grid"]')).toHaveLength(0)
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

  it('disk card comes from diskSummary', async () => {
    fetchMonitorPageData.mockResolvedValue(pageData({
      diskSummary: { used: '6.6 GiB', total: '26.7 GiB', percent: 24.81 },
      disks: [
        { path: '/etc/hosts', used: '1G', total: '2G', percent: 50 },
        { path: '/home/nginxWebUI', used: '1G', total: '4G', percent: 25 },
      ],
    }))
    await render()

    expect(card('disk')).toMatchObject({ value: '24.81%', sub: '( monitorStr.used:6.6 GiB / monitorStr.total:26.7 GiB )' })
    expect(wrapper.text()).not.toContain('/etc/hosts')
    expect(wrapper.text()).not.toContain('/home/nginxWebUI')
    // 替身不顯示卡片內容，另外看傳進去的資料
    const passed = JSON.stringify(cards())
    expect(passed).not.toContain('/etc/hosts')
    expect(passed).not.toContain('/home/nginxWebUI')
  })

  it('load failure shows the error row below the cards and keeps the last values', async () => {
    await render()
    expect(wrapper.find('[data-testid="system-load-error"]').exists()).toBe(false)

    failed.value = true
    await flushPromises()

    // 替身只有 below-stats 插槽，找得到就代表放在統計卡列下方
    const error = wrapper.get('[data-testid="dashboard-stub"] [data-testid="system-load-error"]')
    expect(error.attributes('role')).toBe('alert')
    expect(error.text()).toContain('spaStr.loadFailed')
    expect(card('cpu')?.value).toBe('12.34%')
    const button = error.get('[data-testid="load-reload"]')
    expect(button.text()).toBe('spaStr.reload')
    await button.trigger('click')

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('recovery hides the error row and updates the cards to the next load', async () => {
    failed.value = true
    await render()
    expect(wrapper.find('[data-testid="system-load-error"]').exists()).toBe(true)
    expect(card('cpu')?.value).toBe('12.34%')

    failed.value = false
    info.value = second
    await flushPromises()

    expect(wrapper.find('[data-testid="system-load-error"]').exists()).toBe(false)
    expect(card('cpu')).toMatchObject({ value: '56.78%', sub: '( monitorStr.coreCount:4 / monitorStr.threadCount:9 )' })
    expect(card('mem')).toMatchObject({ value: '67.89%', sub: '( monitorStr.used:2.00G / monitorStr.total:8.00G )' })
  })

  it('cards are not busy after the first load fails and busy again while reloading', async () => {
    info.value = null
    failed.value = true
    await render()

    for (const name of ['cpu', 'mem']) {
      expect(card(name)?.value, name).toBe('—')
      expect(card(name)?.busy, name).not.toBe(true)
    }

    failed.value = false
    await flushPromises()

    for (const name of ['cpu', 'mem']) expect(card(name)?.busy, name).toBe(true)
  })

  it('system load is active only after page data is read', async () => {
    let fail!: (error: unknown) => void
    fetchMonitorPageData.mockReturnValueOnce(new Promise<MonitorPageData>((_resolve, reject) => { fail = reject }))
    await render()
    expect(useSystemLoad).toHaveBeenCalledTimes(1)
    const active = useSystemLoad.mock.calls[0][0] as Ref<boolean>
    expect(active.value).toBe(false)

    fail(new ApiError('', 500))
    await flushPromises()
    expect(loadAlert().exists()).toBe(true)
    expect(active.value).toBe(false)

    await loadAlert().get('button').trigger('click')
    await flushPromises()
    expect(active.value).toBe(true)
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

  it('remote node shows the note above the cards and tags the three cards', async () => {
    fetchShellBootstrap.mockResolvedValue(shell(0, { kind: 'remote', label: '<b>n1</b>' }))
    await render()

    const note = wrapper.get('[data-testid="node-note"]')
    expect(note.text()).toBe('The data below is from node <b>n1</b>')
    expect(note.find('b').exists()).toBe(false)
    const section = wrapper.get('#dashboardApp').element
    expect(note.element.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(cards().map((item) => item.tag)).toEqual(Array(3).fill('Node <b>n1</b>'))
  })

  it('local node has no node note', async () => {
    await render()

    expect(wrapper.find('[data-testid="node-note"]').exists()).toBe(false)
    expect(cards().map((item) => item.tag)).toEqual([undefined, undefined, undefined])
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
    expect(wrapper.find('[data-testid="dashboard-stub"]').exists()).toBe(true)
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
    expect(wrapper.find('[data-testid="dashboard-stub"]').exists()).toBe(true)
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
    expect(wrapper.find('[data-testid="dashboard-stub"]').exists()).toBe(true)
  })
})
