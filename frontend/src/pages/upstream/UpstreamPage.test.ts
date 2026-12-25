import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchCanWrite } from '../../shared/role'
import { fetchDetail, fetchPage, removeUpstreams, setMonitor, type UpstreamPageData, type UpstreamRow } from './api'
import UpstreamPage from './UpstreamPage.vue'

vi.mock('./api', () => ({
  fetchPage: vi.fn(), fetchDetail: vi.fn(), removeUpstreams: vi.fn(), setMonitor: vi.fn(),
}))
vi.mock('../../shared/role', () => ({ fetchCanWrite: vi.fn() }))
enableAutoUnmount(afterEach)

function row(id: string, extra: Partial<UpstreamRow> = {}): UpstreamRow {
  return {
    id, name: `name-${id}`, descr: null, proxyType: 0, tactics: '', monitor: 0, configMode: 'legacy',
    servers: [{ server: '10.0.0.1', port: 80, weight: null, failTimeout: null, maxFails: null, maxConns: null, status: 'none', param: null, monitorStatus: 1 }],
    ...extra,
  }
}

function data(records: UpstreamRow[], upstreamMonitor = false): UpstreamPageData {
  return { records, count: records.length, curr: 1, limit: 10, upstreamMonitor, superAdmin: true }
}

const stubs = {
  UpstreamFormModal: true, MonitorModal: true, BlockEditorModal: true, DescrModal: true, PreviewModal: true,
}

async function mountPage() {
  const page = mount(UpstreamPage, { global: { stubs } })
  await flushPromises()
  return page
}

type Page = Awaited<ReturnType<typeof mountPage>>
const button = (page: Page, label: string) => page.findAll('button').find(b => b.text() === label)!
const headers = (page: Page) => page.findAll('thead th').map(th => th.text())
const lastConfirm = () => vi.mocked(Modal.confirm).mock.calls.at(-1)![0]

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(fetchCanWrite).mockResolvedValue(true)
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.mocked(fetchPage).mockResolvedValue(data([row('a'), row('b')]))
  vi.mocked(removeUpstreams).mockResolvedValue()
  vi.mocked(setMonitor).mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('enter in keywords does not search', async () => {
  const page = await mountPage()
  expect(page.get('h1').text()).toBe('menuStr.upstream')
  expect(fetchPage).toHaveBeenCalledTimes(1)
  const input = page.get('#upstream-keywords')
  expect(input.attributes('aria-label')).toBe('commonStr.search')
  expect(input.attributes('placeholder')).toBeUndefined()
  await input.setValue('abc')
  await input.trigger('keydown', { key: 'Enter', keyCode: 13 })
  await input.trigger('keyup', { key: 'Enter', keyCode: 13 })
  await flushPromises()
  expect(fetchPage).toHaveBeenCalledTimes(1)
  expect(page.find('form').exists()).toBe(false)
  await button(page, 'commonStr.search').trigger('click')
  await flushPromises()
  expect(fetchPage).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetchPage).mock.calls[1]).toEqual([expect.objectContaining({ curr: 1 }), 'abc'])
})

it('monitor button only for super admin', async () => {
  vi.mocked(fetchPage).mockResolvedValueOnce({ ...data([]), superAdmin: false })
  const limited = await mountPage()
  expect(limited.find('[data-action=monitor]').exists()).toBe(false)
  expect(limited.text()).not.toContain('upstreamStr.upstreamMonitor')
  limited.unmount()

  const admin = await mountPage()
  await admin.get('[data-action=monitor]').trigger('click')
  expect(admin.getComponent({ name: 'MonitorModal' }).props('open')).toBe(true)
})

it('missing superAdmin field hides button', async () => {
  const legacy: Partial<UpstreamPageData> = data([])
  delete legacy.superAdmin
  vi.mocked(fetchPage).mockResolvedValueOnce(legacy as UpstreamPageData)
  const page = await mountPage()
  expect(page.find('[data-action=monitor]').exists()).toBe(false)
  expect(page.text()).not.toContain('upstreamStr.upstreamMonitor')
})

it('mail notice column only when monitor on', async () => {
  const off = await mountPage()
  expect(headers(off)).not.toContain('upstreamStr.mailNotice')
  expect(off.find('.ant-switch').exists()).toBe(false)
  expect(off.text()).not.toContain('upstreamStr.green')
  off.unmount()

  vi.mocked(fetchPage).mockResolvedValue(data([row('a'), row('b', { configMode: 'block' })], true))
  const on = await mountPage()
  expect(headers(on)).toContain('upstreamStr.mailNotice')
  const switches = on.findAll('.ant-switch')
  expect(switches).toHaveLength(2)
  expect(switches[0].classes()).not.toContain('ant-switch-disabled')
  expect(switches[1].classes()).toContain('ant-switch-disabled')
  expect(on.find('tbody .green').text()).toBe('upstreamStr.green')
  expect(on.findAll('tbody tr')[1].text()).toContain('blockEditorStr.monitor')
})

it('switch failure reverts only that row', async () => {
  vi.mocked(fetchPage).mockResolvedValue(data([row('a'), row('b', { monitor: 1 })], true))
  const page = await mountPage()
  let fail!: (error: unknown) => void
  vi.mocked(setMonitor).mockReturnValue(new Promise<void>((_, reject) => { fail = reject }))
  const [first, second] = page.findAll('.ant-switch')
  expect(first.classes()).not.toContain('ant-switch-checked')
  expect(second.classes()).toContain('ant-switch-checked')
  await first.trigger('click')
  // 先改畫面
  expect(page.findAll('.ant-switch')[0].classes()).toContain('ant-switch-checked')
  fail(new ApiError('nope'))
  await flushPromises()
  expect(setMonitor).toHaveBeenCalledWith('a', 1)
  expect(message.error).toHaveBeenCalledWith('nope')
  expect(page.findAll('.ant-switch')[0].classes()).not.toContain('ant-switch-checked')
  expect(page.findAll('.ant-switch')[1].classes()).toContain('ant-switch-checked')
  // 只回彈那一列，不重載整頁
  expect(fetchPage).toHaveBeenCalledTimes(1)
})

it('name, descr and server rendered as text', async () => {
  vi.mocked(fetchPage).mockResolvedValue(data([row('a', {
    name: '<b>bold</b>', descr: 'line1\n<i>x</i>',
    servers: [
      { server: '<em>h</em>', port: 80, weight: 2, failTimeout: null, maxFails: null, maxConns: null, status: 'none', param: null, monitorStatus: 0 },
      { server: '::1', port: 8080, weight: null, failTimeout: null, maxFails: null, maxConns: null, status: 'none', param: '', monitorStatus: -1 },
    ],
  })]))
  const page = await mountPage()
  const body = page.get('tbody')
  expect(body.find('b').exists()).toBe(false)
  expect(body.find('i').exists()).toBe(false)
  expect(body.find('em').exists()).toBe(false)
  expect(body.text()).toContain('<b>bold</b>')
  expect(body.text()).toContain('<i>x</i>')
  expect(body.text()).toContain('<em>h</em>:80 weight=2')
  expect(body.text()).toContain('[::1]:8080')
  expect(body.text()).not.toContain('undefined')
  expect(body.text()).not.toContain('null')
  expect(body.get('.upstream-descr').text()).toBe('line1\n<i>x</i>')
})

it('batch delete network error shows requestFailed', async () => {
  const page = await mountPage()
  await button(page, 'commonStr.delAll').trigger('click')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()

  await page.get('tbody input[type=checkbox]').setValue(true)
  await button(page, 'commonStr.delAll').trigger('click')
  vi.mocked(removeUpstreams).mockRejectedValue(new ApiError(''))
  await lastConfirm().onOk!()
  await flushPromises()
  expect(removeUpstreams).toHaveBeenCalledWith(['a'])
  expect(message.error).toHaveBeenCalledWith('commonStr.requestFailed')
})

it('edit of block row opens block editor without legacy form', async () => {
  vi.mocked(fetchDetail).mockResolvedValue({
    upstream: { id: 'a', name: 'n', descr: null, proxyType: 1, tactics: null, monitor: 0, configMode: 'block', rawContent: 'server 1.1.1.1:80;' },
    upstreamServerList: [], paramJson: null,
  })
  const page = await mountPage()
  await page.get('tbody .actions').findAll('button').find(b => b.text() === 'commonStr.edit')!.trigger('click')
  await flushPromises()
  const editor = page.findComponent({ name: 'BlockEditorModal' })
  expect(editor.props('open')).toBe(true)
  expect(editor.props('options')).toEqual({ kind: 'upstream', id: 'a', header: 'upstream n', body: 'server 1.1.1.1:80;', context: 'stream-upstream' })
  expect(page.findComponent({ name: 'UpstreamFormModal' }).props('open')).toBe(false)
})
