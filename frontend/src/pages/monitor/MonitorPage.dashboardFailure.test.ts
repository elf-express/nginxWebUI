import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages } from '../../shared/i18n'
import type { ShellBootstrap } from '../../shared/shellBootstrap'
import MonitorPage from './MonitorPage.vue'
import type { MonitorPageData } from './types'

vi.mock('../dashboard/DashboardPage.vue', () => {
  throw new Error('chunk 404')
})
const { fetchMonitorPageData } = vi.hoisted(() => ({ fetchMonitorPageData: vi.fn() }))
vi.mock('./api', () => ({ fetchMonitorPageData }))
const { fetchShellBootstrap } = vi.hoisted(() => ({ fetchShellBootstrap: vi.fn() }))
vi.mock('../../shared/shellBootstrap', () => ({ fetchShellBootstrap }))

/** 故意和 showLoadFailure 的內建英文不同，才看得出文字取自字典 */
const labels = { 'spaStr.loadFailed': 'dictionary message', 'spaStr.reload': 'dictionary reload' }

const stubs = {
  SystemCard: { template: '<div data-testid="system-stub"></div>' },
  NetChart: { template: '<div data-testid="net-stub"></div>' },
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  setMessages(labels)
  fetchMonitorPageData.mockResolvedValue({ disks: [], isInit: true, nginxExe: '', nginxDir: '' } satisfies MonitorPageData)
  fetchShellBootstrap.mockResolvedValue({ admin: { name: 'e816', type: 0 }, node: { kind: 'local', label: '' } } as unknown as ShellBootstrap)
})
afterEach(() => {
  vi.unstubAllGlobals()
  setMessages({})
})

it('dashboard chunk failure shows the message in its place', async () => {
  // 正式環境由 bootstrap 的 errorHandler 記錄；沒設的話 Vue 在開發模式會改成再丟一次
  const errorHandler = vi.fn()

  const wrapper = mount(MonitorPage, { attachTo: document.body, global: { stubs, config: { errorHandler } } })
  await vi.waitFor(() => expect(errorHandler).toHaveBeenCalledTimes(1))
  await flushPromises()

  const blocks = wrapper.findAll('#dashboardApp [data-load-failed]')
  expect(blocks).toHaveLength(1)
  expect(blocks[0].get('p').text()).toBe('dictionary message')
  expect(blocks[0].get('button').text()).toBe('dictionary reload')
  // 傳給儀表板的 props 與錯誤內容不落到 HTML 屬性
  const attributes = blocks[0].element.parentElement!.getAttributeNames()
  expect(attributes.filter((name) => ['error', 'can-manage', 'heading-level'].includes(name))).toEqual([])
  expect(wrapper.find('[data-testid="system-stub"]').exists()).toBe(true)
  expect(wrapper.find('[data-testid="net-stub"]').exists()).toBe(true)
})
