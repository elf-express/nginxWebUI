import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages } from '../../shared/i18n'
import type { ShellBootstrap } from '../../shared/shellBootstrap'
import MonitorPage from './MonitorPage.vue'
import type { MonitorLoad, MonitorPageData } from './types'

vi.mock('../dashboard/DashboardPage.vue', () => {
  throw new Error('chunk 404')
})
const { fetchLoad, fetchMonitorPageData } = vi.hoisted(() => ({ fetchLoad: vi.fn(), fetchMonitorPageData: vi.fn() }))
vi.mock('./api', () => ({ fetchLoad, fetchMonitorPageData }))
const { fetchShellBootstrap } = vi.hoisted(() => ({ fetchShellBootstrap: vi.fn() }))
vi.mock('../../shared/shellBootstrap', () => ({ fetchShellBootstrap }))

/** 故意和 showLoadFailure 的內建英文不同，才看得出文字取自字典 */
const labels = { 'spaStr.loadFailed': 'dictionary message', 'spaStr.reload': 'dictionary reload' }
const load: MonitorLoad = { cpuRatio: '12.34%', memRatio: '45.60%', cpuCount: 4, threadCount: 8, usedMemory: '1.00G', totalMemorySize: '8.00G' }

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  setMessages(labels)
  fetchMonitorPageData.mockResolvedValue({ disks: [], isInit: true, nginxExe: '', nginxDir: '' } satisfies MonitorPageData)
  fetchShellBootstrap.mockResolvedValue({ admin: { name: 'e816', type: 0 }, node: { kind: 'local', label: '' } } as unknown as ShellBootstrap)
  // 清掉上一則的次數
  fetchLoad.mockReset().mockResolvedValue(load)
  // 固定在前景，輪詢才會排下一次
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setMessages({})
})

it('dashboard chunk failure shows the message in its place', async () => {
  // 正式環境由 bootstrap 的 errorHandler 記錄；沒設的話 Vue 在開發模式會改成再丟一次
  const errorHandler = vi.fn()

  const wrapper = mount(MonitorPage, { attachTo: document.body, global: { config: { errorHandler } } })
  await vi.waitFor(() => expect(errorHandler).toHaveBeenCalledTimes(1))
  await flushPromises()

  const blocks = wrapper.findAll('#dashboardApp [data-load-failed]')
  expect(blocks).toHaveLength(1)
  expect(blocks[0].get('p').text()).toBe('dictionary message')
  expect(blocks[0].get('button').text()).toBe('dictionary reload')
  // 傳給儀表板的 props 與錯誤內容不落到 HTML 屬性
  const attributes = blocks[0].element.parentElement!.getAttributeNames()
  expect(attributes.filter((name) => ['error', 'can-manage', 'heading-level', 'extra-cards'].includes(name))).toEqual([])
})

it('dashboard chunk failure stops polling the system load', async () => {
  vi.useFakeTimers()
  const errorHandler = vi.fn()

  const wrapper = mount(MonitorPage, { attachTo: document.body, global: { config: { errorHandler } } })
  await vi.waitFor(() => expect(errorHandler).toHaveBeenCalledTimes(1))
  await flushPromises()
  expect(wrapper.findAll('#dashboardApp [data-load-failed]')).toHaveLength(1)
  // 失敗前已經送過，下面的「次數不變」才有意義
  const sent = fetchLoad.mock.calls.length
  expect(sent).toBeGreaterThan(0)

  await vi.advanceTimersByTimeAsync(5000)
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()

  expect(fetchLoad).toHaveBeenCalledTimes(sent)
})
