import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import BlockEditorModal from '../../shared/components/BlockEditorModal.vue'
import DescrModal from '../../shared/components/DescrModal.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import { ApiError, get } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import type { UpstreamPageData, UpstreamRow } from './api'
import MonitorModal from './MonitorModal.vue'
import UpstreamFormModal from './UpstreamFormModal.vue'
import UpstreamPage from './UpstreamPage.vue'

// 只換 get（角色與清單的回應時間由測試控制）；post 走真的 http.ts，寫入次數在 fetch 計
vi.mock('../../shared/http', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../shared/http')>(), get: vi.fn(),
}))
enableAutoUnmount(afterEach)

const ROLE_URL = '/adminPage/protectionCert/role'
const DATA_URL = '/adminPage/upstream/pageData'
const PREVIEW_URL = '/adminPage/main/preview'
const NOTICE = 'View only. Adding, editing and deleting are limited to super administrators.'
const WRITE_MODALS = [UpstreamFormModal, BlockEditorModal, MonitorModal, DescrModal]

interface Deferred { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void }
function deferred(): Deferred {
  let resolve!: Deferred['resolve']
  let reject!: Deferred['reject']
  const promise = new Promise<unknown>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

let role: Deferred
/** 每次 pageData 請求各一個，依送出順序 */
let pages: Deferred[]
let host: HTMLElement
let recorder: MutationObserver
let noticesSeen: number
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

const calls = (url: string) => vi.mocked(get).mock.calls.filter(([called]) => called === url)
/** 預覽以外的 POST，內容是 [網址, 表單字串] */
const writes = () => fetchMock.mock.calls.filter(([url]) => url !== PREVIEW_URL).map(([url, init]) => [url, String(init?.body)])

function row(id: string, extra: Partial<UpstreamRow> = {}): UpstreamRow {
  return {
    id, name: `name-${id}`, descr: null, proxyType: 0, tactics: '', monitor: 0, configMode: 'legacy',
    servers: [{ server: '10.0.0.1', port: 80, weight: null, failTimeout: null, maxFails: null, maxConns: null, status: 'none', param: null, monitorStatus: 1 }],
    ...extra,
  }
}

const ROWS = [row('a', { descr: '<b>first</b>' }), row('b', { configMode: 'block' })]

function data(extra: Partial<UpstreamPageData> = {}): UpstreamPageData {
  return { records: ROWS, count: ROWS.length, curr: 1, limit: 10, upstreamMonitor: true, superAdmin: true, ...extra }
}

function record(mutations: MutationRecord[]) {
  for (const node of mutations.flatMap(mutation => [...mutation.addedNodes])) {
    if (node instanceof Element && (node.matches('.config-pages-readonly') || node.querySelector('.config-pages-readonly'))) noticesSeen++
  }
}

/** 從掛載起提示出現過幾次（中途出現又消失也算） */
function noticesSinceMount(): number {
  record(recorder.takeRecords())
  return noticesSeen
}

// 不等任何回應：掛載當下的請求與畫面也要驗
function mountPage() {
  recorder.observe(host, { childList: true, subtree: true })
  return mount(UpstreamPage, { attachTo: host })
}

type Page = ReturnType<typeof mountPage>
const toolbar = (page: Page) => page.findAll('.spa-toolbar button').map(b => b.text())
const rowsOf = (page: Page) => page.findAll('tr.ant-table-row')
/** 圖示按鈕沒有文字，名稱在 aria-label */
const nameOf = (b: ReturnType<Page['get']>) => b.attributes('aria-label') ?? b.text()
const rowButtons = (page: Page) => rowsOf(page).map(tr => tr.findAll('button:not([role=switch])').map(nameOf))
const headers = (page: Page) => page.findAll('thead th').map(th => th.text())
/** 每列的描述欄 */
const descrCells = (page: Page) => rowsOf(page).map(tr => tr.findAll('td')[headers(page).indexOf('Description')])
const switches = (page: Page) => page.findAll('[role=switch]')
const switchStates = (page: Page) => switches(page).map(s => ({ disabled: s.attributes('disabled') !== undefined, checked: s.attributes('aria-checked') }))
const button = (page: Page, label: string) => page.findAll('button').find(b => b.text() === label)!
const notices = (page: Page) => page.findAll('.config-pages-readonly')

async function settle(target: Deferred, value: unknown) {
  target.resolve(value)
  await flushPromises()
}

/** trigger() 會跳過停用的元素，這裡直接派送事件，證明停用時點了也不送 */
async function forceClick(page: Page, index: number) {
  switches(page)[index].element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await flushPromises()
}

function expectNoWriteControl(page: Page) {
  expect(toolbar(page)).toEqual(['Search'])
  expect(rowButtons(page).flat().filter(label => label !== 'Preview')).toEqual([])
  expect(page.findAll('input[type=checkbox]')).toHaveLength(0)
  for (const modal of WRITE_MODALS) expect(page.findComponent(modal).exists()).toBe(false)
}

async function expectPreviewWorks(page: Page) {
  await rowsOf(page)[0].get('.actions [aria-label=Preview]').trigger('click')
  await flushPromises()
  expect(page.findComponent(PreviewModal).exists()).toBe(true)
  expect(document.querySelector('.ant-modal .code-text')!.textContent).toBe('upstream conf')
  expect(document.querySelector('.preview-subtitle')).toBeNull()
  const close = [...document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')].find(b => b.textContent === 'Close')!
  close.click()
  await flushPromises()
  expect(page.findComponent(PreviewModal).exists()).toBe(false)
}

/** 資料已到、不可寫：n 是提示數（等角色時 0，角色有結果後 1） */
async function expectReadOnly(page: Page, n: number) {
  expectNoWriteControl(page)
  expect(rowsOf(page)).toHaveLength(2)
  expect(rowsOf(page)[0].text()).toContain('name-a')
  expect(rowsOf(page)[0].text()).toContain('10.0.0.1:80')
  expect(rowsOf(page)[0].get('.server-status').text()).toBe('Normal')
  expect(rowsOf(page)[1].text()).toContain('Block mode does not support per-node monitoring.')
  expect(rowButtons(page)).toEqual([['Preview'], ['Preview']])
  // 描述是純文字：有描述的列照原文，沒有的列空白，都沒有按鈕或描述內容變成的元素
  expect(descrCells(page).map(cell => cell.text())).toEqual(['<b>first</b>', ''])
  for (const cell of descrCells(page)) expect(cell.findAll('button, a, b')).toHaveLength(0)
  expect(headers(page)).toContain('Operation')
  expect(page.get('#upstream-keywords').attributes('disabled')).toBeUndefined()
  expect(switchStates(page)).toEqual([{ disabled: true, checked: 'false' }, { disabled: true, checked: 'false' }])
  expect(notices(page).map(notice => notice.text())).toEqual(Array(n).fill(NOTICE))
  await expectPreviewWorks(page)
  expect(writes()).toEqual([])
}

function expectWritable(page: Page) {
  expect(toolbar(page)).toEqual(['Add upstream block', 'Add upstream', 'Upstream monitor', 'Delete batches', 'Search'])
  expect(rowButtons(page)).toEqual([
    ['<b>first</b>', 'Preview', 'Edit', 'Clone', 'Delete', 'Up', 'Down'],
    ['Edit', 'Preview', 'Edit', 'Clone', 'Delete', 'Up', 'Down'],
  ])
  expect(page.findAll('input[type=checkbox]')).toHaveLength(3)
  expect(switchStates(page).map(s => s.disabled)).toEqual([false, true])
  for (const modal of [UpstreamFormModal, BlockEditorModal, MonitorModal]) expect(page.findComponent(modal).exists()).toBe(true)
  expect(notices(page)).toHaveLength(0)
}

beforeEach(() => {
  vi.resetAllMocks()
  setMessages({
    'upstreamStr.addBlock': 'Add upstream block', 'upstreamStr.add': 'Add upstream', 'upstreamStr.upstreamMonitor': 'Upstream monitor',
    'upstreamStr.mailNotice': 'E-mail notification', 'upstreamStr.green': 'Normal',
    'blockEditorStr.monitor': 'Block mode does not support per-node monitoring.',
    'commonStr.delAll': 'Delete batches', 'commonStr.search': 'Search', 'commonStr.edit': 'Edit', 'commonStr.clone': 'Clone',
    'commonStr.del': 'Delete', 'commonStr.up': 'Up', 'commonStr.down': 'Down', 'commonStr.preview': 'Preview', 'commonStr.close': 'Close',
    'commonStr.descr': 'Description', 'commonStr.operation': 'Operation', 'commonStr.noData': 'No data available', 'spaStr.reload': 'Reload',
    'spaStr.readOnlyConfigPages': NOTICE,
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  role = deferred()
  pages = []
  vi.mocked(get).mockImplementation((url) => {
    if (url === ROLE_URL) return role.promise as Promise<never>
    if (url !== DATA_URL) return Promise.reject(new Error(`unexpected GET ${url}`))
    pages.push(deferred())
    return pages.at(-1)!.promise as Promise<never>
  })
  fetchMock.mockImplementation(async url => new Response(JSON.stringify({ success: true, status: '200', obj: url === PREVIEW_URL ? 'upstream conf' : null })))
  noticesSeen = 0
  recorder = new MutationObserver(record)
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  recorder.disconnect()
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('no write control while role is pending', async () => {
  const page = mountPage()
  // 兩個請求在掛載時一起送出，互不等待
  expect(calls(ROLE_URL)).toHaveLength(1)
  expect(calls(DATA_URL)).toHaveLength(1)
  expectNoWriteControl(page)
  await settle(pages[0], data())
  await expectReadOnly(page, 0)
})

it('pending turns read only with one notice', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  await expectReadOnly(page, 0)
  await settle(role, { superAdmin: false })
  await expectReadOnly(page, 1)
  // 提示在清單之前
  expect(notices(page)[0].element.compareDocumentPosition(page.get('table').element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // 同時證明記錄器抓得到提示，下面超管的 0 次才有意義
  expect(noticesSinceMount()).toBe(1)
})

it('never shows the notice to a super admin', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  expect(noticesSinceMount()).toBe(0)
  await settle(role, { superAdmin: true })
  expectWritable(page)
  expect(noticesSinceMount()).toBe(0)
})

it.each<[string, (target: Deferred) => void]>([
  ['failed', target => target.reject(new ApiError('role failed'))],
  ['without obj', target => target.resolve(undefined)],
  ['{}', target => target.resolve({})],
  ['null', target => target.resolve({ superAdmin: null })],
  ['"true"', target => target.resolve({ superAdmin: 'true' })],
  ['1', target => target.resolve({ superAdmin: 1 })],
])('role answer %s is read only', async (_, answer) => {
  const page = mountPage()
  await settle(pages[0], data())
  answer(role)
  await flushPromises()
  await expectReadOnly(page, 1)
  expect(message.error).not.toHaveBeenCalled()
  expect(page.find('.ant-alert-error').exists()).toBe(false)
  expect(calls(ROLE_URL)).toHaveLength(1)
})

it('role first, limited', async () => {
  const page = mountPage()
  await settle(role, { superAdmin: false })
  expectNoWriteControl(page)
  expect(notices(page)).toHaveLength(0)
  // 空清單也算拿到資料
  await settle(pages[0], data({ records: [], count: 0 }))
  expectNoWriteControl(page)
  expect(page.get('tbody').text()).toContain('No data available')
  expect(notices(page).map(notice => notice.text())).toEqual([NOTICE])
})

it('role first, super admin', async () => {
  const page = mountPage()
  await settle(role, { superAdmin: true })
  // 照原載入畫面：監控按鈕要等資料
  expect(toolbar(page)).toEqual(['Add upstream block', 'Add upstream', 'Delete batches', 'Search'])
  expect(page.find('.ant-spin-spinning').exists()).toBe(true)
  await settle(pages[0], data())
  expectWritable(page)
  expect(noticesSinceMount()).toBe(0)
})

it.each([[false, 1], [true, 0]])('reload after data failure keeps one role request', async (superAdmin, expected) => {
  const page = mountPage()
  await settle(role, { superAdmin })
  pages[0].reject(new ApiError(''))
  await flushPromises()
  expect(page.findAll('.ant-alert-error')).toHaveLength(1)
  expect(page.find('table').exists()).toBe(false)
  expect(notices(page)).toHaveLength(0)
  await button(page, 'Reload').trigger('click')
  expect(calls(DATA_URL)).toHaveLength(2)
  await settle(pages[1], data())
  expect(page.find('.ant-alert-error').exists()).toBe(false)
  if (superAdmin) expectWritable(page)
  else await expectReadOnly(page, 1)
  expect(noticesSinceMount()).toBe(expected)
  expect(calls(DATA_URL)).toHaveLength(2)
  expect(calls(ROLE_URL)).toHaveLength(1)
})

it('mail switch is disabled while pending', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  expect(switchStates(page)).toEqual([{ disabled: true, checked: 'false' }, { disabled: true, checked: 'false' }])
  await forceClick(page, 0)
  await forceClick(page, 1)
  expect(fetchMock).not.toHaveBeenCalled()
  expect(switchStates(page).map(s => s.checked)).toEqual(['false', 'false'])
  expect(toolbar(page)).not.toContain('Upstream monitor')
})

it('mail switch works after role is confirmed', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  await settle(role, { superAdmin: true })
  await switches(page)[0].trigger('click')
  await flushPromises()
  expect(writes()).toEqual([['/adminPage/upstream/setMonitor', 'id=a&monitor=1']])
  expect(switchStates(page)).toEqual([{ disabled: false, checked: 'true' }, { disabled: true, checked: 'false' }])
  expect(noticesSinceMount()).toBe(0)
})

it('search and paging keep one role request', async () => {
  const page = mountPage()
  await settle(role, { superAdmin: false })
  await settle(pages[0], data({ count: 25 }))
  await page.get('#upstream-keywords').setValue('abc')
  await button(page, 'Search').trigger('click')
  await settle(pages[1], data({ count: 25 }))
  await page.get('.ant-pagination-item-2').trigger('click')
  await settle(pages[2], data({ count: 25, curr: 2 }))
  expect(calls(DATA_URL).map(([, params]) => params)).toEqual([
    { curr: 1, keywords: '' }, { curr: 1, keywords: 'abc', limit: 10 }, { curr: 2, keywords: 'abc', limit: 10 },
  ])
  expect(calls(ROLE_URL)).toHaveLength(1)
  await expectReadOnly(page, 1)
})

it.each([[false, 0], [true, 1]])('mail switch by role', async (superAdmin, sent) => {
  const page = mountPage()
  await settle(pages[0], data())
  await settle(role, { superAdmin })
  expect(switchStates(page)[0].disabled).toBe(!superAdmin)
  await forceClick(page, 0)
  expect(writes()).toHaveLength(sent)
  expect(switchStates(page)[0].checked).toBe(String(superAdmin))
})

it.each([false, true])('mail switch keeps its own conditions', async (superAdmin) => {
  const page = mountPage()
  await settle(role, { superAdmin })
  await settle(pages[0], data())
  // 區塊列不論可不可寫都停用
  expect(switchStates(page)[1].disabled).toBe(true)
  await forceClick(page, 1)
  expect(writes()).toEqual([])
  // 監控關閉時沒有這一欄
  await button(page, 'Search').trigger('click')
  await settle(pages[1], data({ upstreamMonitor: false }))
  expect(rowsOf(page)).toHaveLength(2)
  expect(headers(page)).not.toContain('E-mail notification')
  expect(switches(page)).toHaveLength(0)
})

it.each([
  [true, true], [true, false], [false, true], [false, false],
])('monitor button needs both flags', async (node, local) => {
  const page = mountPage()
  await settle(pages[0], data({ superAdmin: node }))
  await settle(role, { superAdmin: local })
  expect(toolbar(page).filter(label => label === 'Upstream monitor')).toHaveLength(node && local ? 1 : 0)
  // 其他寫入入口只看本機角色
  expect(toolbar(page).filter(label => label === 'Add upstream')).toHaveLength(local ? 1 : 0)
  expect(rowButtons(page).map(labels => labels.includes('Edit'))).toEqual([local, local])
})

it('description is plain text when read only', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  const descr = (index: number) => rowsOf(page)[index].findAll('td')[headers(page).indexOf('Description')]
  await settle(role, { superAdmin: false })
  expect(descr(0).text()).toBe('<b>first</b>')
  expect(descr(0).find('b').exists()).toBe(false)
  expect(descr(1).text()).toBe('')
  expect(descr(0).find('button').exists()).toBe(false)
  expect(descr(1).find('button').exists()).toBe(false)
})

it('cells keep their own class when controls appear', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  // 勾選欄插到最前面，後面每一格都往右移一格
  await settle(role, { superAdmin: true })
  const texts = (selector: string) => rowsOf(page).map(tr => tr.findAll(selector).map(el => el.text()))
  expect(texts('.upstream-name')).toEqual([['name-a'], ['name-b']])
  expect(texts('.upstream-descr')).toEqual([['<b>first</b>'], []])
  const nameCells = rowsOf(page).map(tr => tr.findAll('td')[headers(page).indexOf('Description') - 1])
  expect(nameCells.map(cell => cell.text())).toEqual(['name-a', 'name-b'])
  for (const cell of nameCells) expect(cell.find('.upstream-descr').exists()).toBe(false)
})

it('write controls carry data-action', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  await settle(role, { superAdmin: true })
  const actions = (selector: string) => page.findAll(`${selector} [data-action]`).map(b => [b.attributes('data-action'), nameOf(b)])
  expect(actions('.spa-toolbar')).toEqual([
    ['add-block', 'Add upstream block'], ['add', 'Add upstream'], ['monitor', 'Upstream monitor'], ['del-many', 'Delete batches'],
  ])
  expect(actions('tr[data-row-key=b]')).toEqual([
    ['descr-edit', 'Edit'], ['preview', 'Preview'], ['edit', 'Edit'], ['clone', 'Clone'], ['del', 'Delete'],
  ])
})
