import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setRedirect } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import type { TemplateRow } from './api'
import TemplateViewModal from './TemplateViewModal.vue'

// api.ts、http.ts 都走真的，只換 fetch；notifyError 照原行為執行，另外計次
vi.mock('../../shared/notify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/notify')>()
  return { ...actual, notifyError: vi.fn(actual.notifyError) }
})
enableAutoUnmount(afterEach)

const ERROR_INFO = 'There is an error. Please contact the developer.'
const NO_DATA = 'No data available'
const GROUP_I18N = { proxy: 'templateGroup.proxy' }

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
const redirect = vi.fn<(url: string) => void>()

function row(extra: Partial<TemplateRow> = {}): TemplateRow {
  return { id: 'a', name: 'tpl-a', groupName: 'proxy', def: null, paramCount: 1, refCount: 0, ...extra }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const detail = (paramList: unknown[], count = paramList.length) =>
  json({ success: true, status: '200', obj: { template: { id: 'a', name: 'tpl-a' }, count, paramList } })

/** ant-design-vue 的 Spin 以 0 毫秒計時器更新轉圈狀態，回應處理完再讓計時器跑一輪 */
async function flush() {
  await flushPromises()
  await new Promise(resolve => setTimeout(resolve))
  await flushPromises()
}

async function open(extra: Partial<TemplateRow> = {}) {
  const wrapper = mount(TemplateViewModal, { props: { row: row(extra), groupI18n: GROUP_I18N } })
  await flush()
  return wrapper
}

const $$ = <T extends Element = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(`.ant-modal ${selector}`)]
const texts = (selector: string) => $$(selector).map(element => element.textContent!.trim())
const modalText = () => document.querySelector('.ant-modal')!.textContent!
/** 上半部：標籤 → 內容 */
function summary(): Record<string, string> {
  const contents = texts('.ant-descriptions-item-content')
  return Object.fromEntries(texts('.ant-descriptions-item-label').map((label, i) => [label, contents[i]]))
}
/** 下半部：每列各格；格內的換行與空白照原樣 */
const cells = () => $$('.ant-table-tbody tr.ant-table-row').map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent))
const loading = () => $$('.ant-spin-spinning').length > 0

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({
    'templateStr.view': 'View parameter template', 'templateStr.name': 'Name', 'templateStr.group': 'Group', 'templateStr.def': 'Auto-apply to',
    'templateStr.paramCount': 'Parameter count', 'templateStr.defNone': '(none)', 'templateStr.template': 'Template',
    'templateStr.defHttpLabel': 'http (global)', 'templateGroup.proxy': 'Proxy & WebSocket', 'templateGroup.custom': 'Custom Templates',
    'commonStr.name': 'Param name', 'commonStr.value': 'Value', 'commonStr.close': 'Close', 'commonStr.noData': NO_DATA, 'commonStr.errorInfo': ERROR_INFO,
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('fetch', fetchMock)
  setRedirect(redirect)
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  fetchMock.mockImplementation(async () => detail([]))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('summary shows while detail loads', async () => {
  let answer!: (response: Response) => void
  fetchMock.mockReturnValue(new Promise((resolve) => { answer = resolve }))
  await open({ paramCount: 3, def: 'http' })
  const expected = { 'Name': 'tpl-a', 'Group': 'Proxy & WebSocket', 'Auto-apply to': 'http (global)', 'Parameter count': '3' }
  expect(texts('.ant-modal-title')).toEqual(['View parameter template'])
  expect(summary()).toEqual(expected)
  expect(loading()).toBe(true)
  // 還沒拿到資料，不能先說沒有資料
  expect(modalText()).not.toContain(NO_DATA)

  answer(detail([{ name: 'proxy_buffers', value: '8 16k;\n# note' }, { name: 'gzip', value: 'on' }], 9))
  await flush()
  expect(loading()).toBe(false)
  expect(texts('thead th')).toEqual(['Param name', 'Value'])
  expect(cells()).toEqual([['proxy_buffers', '8 16k;\n# note'], ['gzip', 'on']])
  // 數量只看清單那一列，不看明細的 count 或筆數
  expect(summary()).toEqual(expected)
})

it('empty list shows noData', async () => {
  await open()
  expect(loading()).toBe(false)
  expect(cells()).toEqual([])
  expect(modalText()).toContain(NO_DATA)
  expect($$('[role=alert]')).toHaveLength(0)
})

it.each<[string, string | null, string]>([
  ['null', null, 'Custom Templates'],
  ['empty', '', 'Custom Templates'],
  ['three spaces', '   ', 'Custom Templates'],
  ['built-in key', 'proxy', 'Proxy & WebSocket'],
  ['custom name', 'ro-group', 'ro-group'],
])('group label for %s', async (_, groupName, label) => {
  await open({ groupName })
  expect(summary().Group).toBe(label)
})

it('unknown def label shown as is', async () => {
  await open({ def: 'http; bogus' })
  // 每層一個標籤
  expect(texts('.ant-descriptions .ant-tag')).toEqual(['http (global)', 'bogus'])
})

it('no def shows defNone', async () => {
  await open({ def: '' })
  expect(texts('.ant-descriptions .ant-tag')).toEqual([])
  expect(summary()['Auto-apply to']).toBe('(none)')
})

it('http 500 shows errorInfo', async () => {
  fetchMock.mockImplementation(async () => json({ success: false, status: '500', msg: 'stack trace' }, 500))
  await open()
  expect(texts('[role=alert]')).toEqual([ERROR_INFO])
  expect(modalText()).not.toContain('stack trace')
})

it.each<[string, Record<string, unknown>, string]>([
  ['"B"', { templateName: 'tpl-b' }, 'tpl-b'],
  ['""', { templateName: '' }, 'b-id'],
  ['three spaces', { templateName: '   ' }, 'b-id'],
  ['null', { templateName: null }, 'b-id'],
  ['missing', {}, 'b-id'],
])('reference row with templateName %s', async (_, fields, shown) => {
  fetchMock.mockImplementation(async () => detail([{ name: 'gzip', value: 'on' }, { name: '', value: '', templateValue: 'b-id', ...fields }]))
  await open()
  expect(cells()).toHaveLength(2)
  expect(cells()[0]).toEqual(['gzip', 'on'])
  const [name, value] = cells()[1]
  expect(name!.replace('Template', '').trim()).toBe(shown)
  expect(value!.trim()).toBe('—')
  // 只有引用那一列有「模板」標籤
  expect(texts('.ant-table-tbody .ant-tag')).toEqual(['Template'])
  // 不以被引用的模板再查一次
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('reference row with null name and value', async () => {
  fetchMock.mockImplementation(async () => detail([{ name: null, value: null, templateValue: 'b-id', templateName: 'tpl-b' }]))
  await open()
  expect(cells()).toHaveLength(1)
  expect(cells()[0][0]!.replace('Template', '').trim()).toBe('tpl-b')
  expect(texts('.ant-table-tbody .ant-tag')).toEqual(['Template'])
  expect(cells()[0][1]!.trim()).toBe('—')
})

it.each<[string, () => Promise<Response>, string]>([
  // status "401" 只是一般失敗，不能當成登入過期而吞掉
  ['with msg', async () => json({ success: false, status: '401', msg: 'No permission' }), 'No permission'],
  ['without msg', async () => json({ success: false, status: '500' }), ERROR_INFO],
  ['http 401 without redirect', async () => json({ success: false, msg: 'raw' }, 401), ERROR_INFO],
  ['not json', async () => new Response('<html></html>'), ERROR_INFO],
  ['network error', async () => { throw new TypeError('Failed to fetch') }, ERROR_INFO],
])('failure %s shows one alert', async (_, answer, text) => {
  fetchMock.mockImplementation(answer)
  const wrapper = await open()
  expect(texts('[role=alert]')).toEqual([text])
  expect(loading()).toBe(false)
  expect(modalText()).not.toContain(NO_DATA)
  expect(summary().Name).toBe('tpl-a')
  expect(notifyError).toHaveBeenCalledTimes(1)
  expect(vi.mocked(message.error).mock.calls).toEqual([[text]])
  expect(redirect).not.toHaveBeenCalled()
  // 不自動重試、視窗留著
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(wrapper.emitted('close')).toBeUndefined()
})

it.each(['/adminPage/login', '/adminPage/login/noServer'])('redirect to %s shows no error', async (path) => {
  fetchMock.mockImplementation(async () => Object.defineProperties(new Response('<html></html>'), {
    redirected: { value: true }, url: { value: `http://localhost${path}` },
  }))
  await open()
  expect(redirect.mock.calls).toEqual([[path]])
  expect($$('[role=alert]')).toHaveLength(0)
  expect(modalText()).not.toContain(NO_DATA)
  expect(message.error).not.toHaveBeenCalled()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('has no input or write action', async () => {
  fetchMock.mockImplementation(async () => detail([{ name: 'gzip', value: 'on' }, { name: '', value: '', templateValue: 'b-id', templateName: 'tpl-b' }]))
  await open()
  expect(cells()).toHaveLength(2)
  expect($$('input, textarea, select, [contenteditable=true], [role=combobox], [role=switch]')).toHaveLength(0)
  expect(texts('.ant-modal-footer button')).toEqual(['Close'])
  // 右上角的關閉與頁尾的關閉以外沒有別的按鈕
  expect($$('button')).toHaveLength(2)
  expect($$('.ant-modal-close')).toHaveLength(1)
})

it('never calls allowedDefs, addOver or del', async () => {
  const wrapper = await open()
  $$<HTMLButtonElement>('.ant-modal-footer button')[0].click()
  await flush()
  expect(wrapper.emitted('close')).toHaveLength(1)
  expect(fetchMock.mock.calls.map(([url, init]) => [init?.method, url])).toEqual([['GET', '/adminPage/template/detail?id=a']])
})
