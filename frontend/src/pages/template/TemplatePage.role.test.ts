import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, get } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import type { TemplatePageData, TemplateRow } from './api'
import TemplateFormModal from './TemplateFormModal.vue'
import TemplatePage from './TemplatePage.vue'

// 只換 get（角色、清單、明細的回應時間由測試控制）；post 走真的 http.ts，寫入次數在 fetch 計
vi.mock('../../shared/http', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../shared/http')>(), get: vi.fn(),
}))
// notifyError 照原行為執行，另外計次
vi.mock('../../shared/notify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/notify')>()
  return { ...actual, notifyError: vi.fn(actual.notifyError) }
})
enableAutoUnmount(afterEach)

const ROLE_URL = '/adminPage/protectionCert/role'
const DATA_URL = '/adminPage/template/pageData'
const DETAIL_URL = '/adminPage/template/detail'
const NOTICE = 'View only. Adding, editing and deleting are limited to super administrators.'
const VIEW = 'View parameter template'
const NO_DATA = 'No data available'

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
/** 每次 detail 請求各一個，依送出順序 */
let details: (Deferred & { id: unknown })[]
let host: HTMLElement
let recorder: MutationObserver
let noticesSeen: number
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

const calls = (url: string) => vi.mocked(get).mock.calls.filter(([called]) => called === url)

function row(id: string, extra: Partial<TemplateRow> = {}): TemplateRow {
  return { id, name: `tpl-${id}`, groupName: 'proxy', def: null, paramCount: 1, refCount: 0, ...extra }
}
function pageData(groups: TemplatePageData['groups']): TemplatePageData {
  return { groups, groupOptions: [{ key: 'proxy', label: 'Proxy', desc: '' }], groupI18n: { proxy: 'templateGroup.proxy' } }
}
const DATA = pageData([
  { groupName: 'proxy', displayName: 'Proxy', description: 'Proxy desc', templates: [row('a', { def: 'http,bogus', paramCount: 2 }), row('b')] },
  { groupName: '_custom', displayName: 'Custom', description: 'Custom desc', templates: [row('c', { groupName: 'ro-group', paramCount: 5 })] },
])
const detail = (id: string, param: string) => ({ template: row(id), count: 1, paramList: [{ name: param, value: `${param}-value` }] })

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
  return mount(TemplatePage, { attachTo: host })
}

type Page = ReturnType<typeof mountPage>
const toolbar = (page: Page) => page.findAll('.spa-toolbar button').map(b => b.text())
const rowsOf = (page: Page) => page.findAll('tr.ant-table-row')
/** 圖示按鈕沒有文字，名稱在 aria-label */
const nameOf = (b: ReturnType<Page['get']>) => b.attributes('aria-label') ?? b.text()
const rowButtons = (page: Page) => rowsOf(page).map(tr => tr.findAll('button').map(nameOf))
const notices = (page: Page) => page.findAll('.config-pages-readonly')
const openGroups = (page: Page) => page.findAll('.ant-collapse-item-active').length
const action = (page: Page, id: string, name: string) => page.get<HTMLButtonElement>(`tr[data-row-key=${id}] [data-action=${name}]`)

// 檢視視窗掛在 body，用畫面驗，不看元件內部
const modal = () => document.querySelector('.ant-modal')
const modalTexts = (selector: string) => [...document.querySelectorAll(`.ant-modal ${selector}`)].map(element => element.textContent!.trim())
const modalLoading = () => modalTexts('.ant-spin-spinning').length > 0
const params = () => [...document.querySelectorAll('.ant-modal .ant-table-tbody tr.ant-table-row')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent))
/** 摘要第一格是名稱：看得出現在是哪一筆 */
const viewed = () => modalTexts('.ant-descriptions-item-content')[0]

const CLOSE_WAYS: Record<string, () => void> = {
  'Close button': () => document.querySelector<HTMLButtonElement>('.ant-modal-footer button')!.click(),
  'Esc': () => { document.querySelector('.ant-modal-wrap')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })) },
  'corner button': () => document.querySelector<HTMLButtonElement>('.ant-modal-close')!.click(),
}
const closeView = CLOSE_WAYS['Close button']

/** ant-design-vue 的 Spin 以 0 毫秒計時器更新轉圈狀態，回應處理完再讓計時器跑一輪 */
async function flush() {
  await flushPromises()
  await new Promise(resolve => setTimeout(resolve))
  await flushPromises()
}

async function settle(target: Deferred, value: unknown) {
  target.resolve(value)
  await flush()
}
async function finish(target: Deferred, outcome: string, value: unknown) {
  if (outcome === 'success') target.resolve(value)
  else target.reject(new ApiError('late failure'))
  await flush()
}

async function openView(page: Page, id: string) {
  await action(page, id, 'tpl-view').trigger('click')
  await flush()
}
/** 關閉與下一次開窗在同一輪更新內發生：兩次開窗仍要各取一次明細 */
async function reopen(page: Page, id: string) {
  const next = action(page, id, 'tpl-view').element
  closeView()
  next.click()
  await flush()
}

/** 檢視視窗還在等明細：沒有列、沒有「無資料」、沒有錯誤 */
function expectViewLoading(name: string) {
  expect(viewed()).toBe(name)
  expect(modalLoading()).toBe(true)
  expect(params()).toEqual([])
  expect(modal()!.textContent).not.toContain(NO_DATA)
  expect(modalTexts('[role=alert]')).toEqual([])
}
function expectViewRows(name: string, param: string) {
  expect(viewed()).toBe(name)
  expect(modalLoading()).toBe(false)
  expect(params()).toEqual([[param, `${param}-value`]])
  expect(modalTexts('[role=alert]')).toEqual([])
}

function expectNoWriteControl(page: Page) {
  expect(toolbar(page)).toEqual([])
  expect(page.findAll('input[type=checkbox]')).toHaveLength(0)
  expect(page.findAll('[data-action]').map(b => b.attributes('data-action'))).toEqual(rowsOf(page).map(() => 'tpl-view'))
  expect(page.findComponent(TemplateFormModal).exists()).toBe(false)
}

/** 分組收合與檢視照常可用 */
async function expectReadsWork(page: Page) {
  expect(openGroups(page)).toBe(2)
  const header = page.findAll('.ant-collapse-header')[1]
  await header.trigger('click')
  expect(openGroups(page)).toBe(1)
  await header.trigger('click')
  expect(openGroups(page)).toBe(2)

  await openView(page, 'c')
  expect(details.at(-1)!.id).toBe('c')
  await settle(details.at(-1)!, detail('c', 'gzip'))
  expectViewRows('tpl-c', 'gzip')
  closeView()
  await flush()
  expect(modal()).toBeNull()
}

/** 資料已到、不可寫：n 是提示數（等角色時 0，角色有結果後 1） */
async function expectReadOnly(page: Page, n: number) {
  expectNoWriteControl(page)
  expect(rowButtons(page)).toEqual([[VIEW], [VIEW], [VIEW]])
  // 每列一顆眼睛圖示，沒有文字
  expect(page.findAll('[data-action=tpl-view]').map(b => [b.text(), b.find('.anticon-eye').exists()])).toEqual(Array(3).fill(['', true]))
  expect(page.findAll('.group-title').map(title => title.text())).toEqual(['Proxy', 'Custom'])
  expect(page.findAll('table')[0].findAll('thead th').map(th => th.text())).toEqual(['Name', 'Parameter count', 'Auto-apply to', 'Operation'])
  const cells = rowsOf(page).map(tr => tr.findAll('td').slice(0, 3).map(td => td.text()))
  expect(cells.map(([name, count]) => [name, count])).toEqual([['tpl-a', '2'], ['tpl-b', '1'], ['tpl-c', '5']])
  expect(rowsOf(page)[0].findAll('.ant-tag').map(tag => tag.text())).toEqual(['http (global)', 'bogus'])
  expect(cells.slice(1).map(cell => cell[2])).toEqual(['(none)', '(none)'])
  expect(notices(page).map(notice => notice.text())).toEqual(Array(n).fill(NOTICE))
  await expectReadsWork(page)
  // 沒有任何 POST：allowedDefs、addOver、del 都算
  expect(fetchMock).not.toHaveBeenCalled()
}

function expectWritable(page: Page) {
  expect(toolbar(page)).toEqual(['Add parameter template', 'Delete batches'])
  expect(rowButtons(page)).toEqual([['Edit', 'Delete'], ['Edit', 'Delete'], ['Edit', 'Delete']])
  expect(page.findAll('[data-action=tpl-view]')).toHaveLength(0)
  // 兩組各一個全選，加三列
  expect(page.findAll('input[type=checkbox]')).toHaveLength(5)
  expect(notices(page)).toHaveLength(0)
}

/** 開頁、資料已到、角色未回：每列是檢視 */
async function mountPending() {
  const page = mountPage()
  await settle(pages[0], DATA)
  return page
}

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({
    'templateStr.add': 'Add parameter template', 'templateStr.view': VIEW, 'templateStr.name': 'Name', 'templateStr.group': 'Group',
    'templateStr.def': 'Auto-apply to', 'templateStr.paramCount': 'Parameter count', 'templateStr.defNone': '(none)', 'templateStr.defHttpLabel': 'http (global)',
    'templateGroup.proxy': 'Proxy', 'templateGroup.custom': 'Custom', 'commonStr.delAll': 'Delete batches', 'commonStr.edit': 'Edit', 'commonStr.del': 'Delete',
    'commonStr.close': 'Close', 'commonStr.name': 'Name', 'commonStr.value': 'Value', 'commonStr.operation': 'Operation', 'commonStr.noData': NO_DATA,
    'spaStr.reload': 'Reload', 'spaStr.readOnlyConfigPages': NOTICE,
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  role = deferred()
  pages = []
  details = []
  vi.mocked(get).mockImplementation((url, query) => {
    if (url === ROLE_URL) return role.promise as Promise<never>
    if (url === DATA_URL) {
      pages.push(deferred())
      return pages.at(-1)!.promise as Promise<never>
    }
    if (url === DETAIL_URL) {
      details.push({ ...deferred(), id: query?.id })
      return details.at(-1)!.promise as Promise<never>
    }
    return Promise.reject(new Error(`unexpected GET ${url}`))
  })
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, status: '200', obj: null })))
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
  await settle(pages[0], DATA)
  await expectReadOnly(page, 0)
})

it('pending turns read only with one notice', async () => {
  const page = await mountPending()
  await expectReadOnly(page, 0)
  await settle(role, { superAdmin: false })
  await expectReadOnly(page, 1)
  // 提示在分組之前
  expect(notices(page)[0].element.compareDocumentPosition(page.get('.ant-collapse').element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // 同時證明記錄器抓得到提示，下面超管的 0 次才有意義
  expect(noticesSinceMount()).toBe(1)
})

it('never shows the notice to a super admin', async () => {
  const page = await mountPending()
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
  const page = await mountPending()
  answer(role)
  await flush()
  await expectReadOnly(page, 1)
  expect(notifyError).not.toHaveBeenCalled()
  expect(page.find('.ant-alert-error').exists()).toBe(false)
  expect(calls(ROLE_URL)).toHaveLength(1)
})

it('role first, limited', async () => {
  const page = mountPage()
  await settle(role, { superAdmin: false })
  expectNoWriteControl(page)
  expect(notices(page)).toHaveLength(0)
  // 空清單也算拿到資料
  await settle(pages[0], pageData([]))
  expectNoWriteControl(page)
  expect(page.get('.ant-empty').text()).toContain(NO_DATA)
  expect(notices(page).map(notice => notice.text())).toEqual([NOTICE])
})

it('role first, super admin', async () => {
  const page = mountPage()
  await settle(role, { superAdmin: true })
  // 照原載入畫面：工具列在，還沒有分組
  expect(toolbar(page)).toEqual(['Add parameter template', 'Delete batches'])
  expect(page.find('.ant-collapse').exists()).toBe(false)
  await settle(pages[0], DATA)
  expectWritable(page)
  expect(noticesSinceMount()).toBe(0)
})

it.each([[false, 1], [true, 0]])('reload after data failure keeps one role request (superAdmin %s)', async (superAdmin, expected) => {
  const page = mountPage()
  await settle(role, { superAdmin })
  pages[0].reject(new ApiError(''))
  await flush()
  expect(page.findAll('.ant-alert-error')).toHaveLength(1)
  expect(page.find('.ant-collapse').exists()).toBe(false)
  expect(notices(page)).toHaveLength(0)
  await page.findAll('button').find(b => b.text() === 'Reload')!.trigger('click')
  expect(calls(DATA_URL)).toHaveLength(2)
  await settle(pages[1], DATA)
  expect(page.find('.ant-alert-error').exists()).toBe(false)
  if (superAdmin) expectWritable(page)
  else await expectReadOnly(page, 1)
  expect(noticesSinceMount()).toBe(expected)
  expect(calls(DATA_URL)).toHaveLength(2)
  expect(calls(ROLE_URL)).toHaveLength(1)
})

it('write controls carry data-action', async () => {
  const page = await mountPending()
  await settle(role, { superAdmin: true })
  const actions = (selector: string) => page.findAll(`${selector} [data-action]`).map(b => [b.attributes('data-action'), nameOf(b)])
  expect(actions('.spa-toolbar')).toEqual([['add', 'Add parameter template'], ['del-many', 'Delete batches']])
  expect(actions('tr[data-row-key=a]')).toEqual([['edit', 'Edit'], ['del', 'Delete']])
})

it.each(Object.keys(CLOSE_WAYS))('closing by %s returns focus to the row', async (way) => {
  const page = await mountPending()
  await openView(page, 'b')
  await settle(details[0], detail('b', 'gzip'))
  CLOSE_WAYS[way]()
  await flush()
  expect(modal()).toBeNull()
  expect(document.activeElement).toBe(action(page, 'b', 'tpl-view').element)
})

it.each(['success', 'failure'])('stale response first, other row (%s)', async (outcome) => {
  const page = await mountPending()
  await openView(page, 'a')
  await reopen(page, 'b')
  expect(details.map(request => request.id)).toEqual(['a', 'b'])
  // 關 A 的還焦點不能落在 B 開窗之後
  expect(document.activeElement).not.toBe(action(page, 'a', 'tpl-view').element)
  const focused = document.activeElement
  await finish(details[0], outcome, detail('a', 'old'))
  expectViewLoading('tpl-b')
  expect(document.activeElement).toBe(focused)
  expect(notifyError).not.toHaveBeenCalled()
  await settle(details[1], detail('b', 'new'))
  expectViewRows('tpl-b', 'new')
})

it.each(['success', 'failure'])('stale response last, other row (%s)', async (outcome) => {
  const page = await mountPending()
  await openView(page, 'a')
  await reopen(page, 'b')
  await settle(details[1], detail('b', 'new'))
  expectViewRows('tpl-b', 'new')
  const focused = document.activeElement
  await finish(details[0], outcome, detail('a', 'old'))
  expectViewRows('tpl-b', 'new')
  expect(document.activeElement).toBe(focused)
  expect(notifyError).not.toHaveBeenCalled()
})

it.each([
  ['first request first', 'success'], ['first request first', 'failure'],
  ['second request first', 'success'], ['second request first', 'failure'],
])('stale response, same row (%s, %s)', async (order, outcome) => {
  const page = await mountPending()
  await openView(page, 'a')
  await reopen(page, 'a')
  expect(details.map(request => request.id)).toEqual(['a', 'a'])
  const focused = document.activeElement
  if (order === 'first request first') {
    await finish(details[0], outcome, detail('a', 'old'))
    expectViewLoading('tpl-a')
    await settle(details[1], detail('a', 'new'))
  } else {
    await settle(details[1], detail('a', 'new'))
    await finish(details[0], outcome, detail('a', 'old'))
  }
  expectViewRows('tpl-a', 'new')
  expect(document.activeElement).toBe(focused)
  expect(notifyError).not.toHaveBeenCalled()
})

it.each(['close', 'leave page', 'become super admin'].flatMap(way => [[way, 'success'], [way, 'failure']]))(
  'stale response after leaving (%s, %s)', async (way, outcome) => {
    const page = await mountPending()
    await openView(page, 'a')
    if (way === 'close') closeView()
    else if (way === 'leave page') page.unmount()
    else role.resolve({ superAdmin: true })
    await flush()
    expect(modal()).toBeNull()
    // 使用者已經移到別處
    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    elsewhere.focus()
    await finish(details[0], outcome, detail('a', 'old'))
    expect(modal()).toBeNull()
    expect(document.activeElement).toBe(elsewhere)
    expect(notifyError).not.toHaveBeenCalled()
    expect(details).toHaveLength(1)
    elsewhere.remove()
  })

it.each<[string, () => void]>([
  ['false', () => role.resolve({ superAdmin: false })],
  ['failure', () => role.reject(new ApiError('role failed'))],
  ['true', () => role.resolve({ superAdmin: true })],
])('view stays or closes when role settles (%s)', async (answer, settleRole) => {
  const page = await mountPending()
  await openView(page, 'a')
  const before = modal()
  const focused = document.activeElement
  settleRole()
  await flush()
  expect(notifyError).not.toHaveBeenCalled()
  if (answer === 'true') {
    expect(modal()).toBeNull()
    expectWritable(page)
    // 只移焦點，不替使用者開編輯
    expect(document.activeElement).toBe(action(page, 'a', 'edit').element)
    expect(page.findComponent(TemplateFormModal).exists()).toBe(false)
    expect(details).toHaveLength(1)
    return
  }
  // 同一個視窗留著，不重新取
  expect(modal()).toBe(before)
  expect(document.activeElement).toBe(focused)
  expectViewLoading('tpl-a')
  await settle(details[0], detail('a', 'gzip'))
  expectViewRows('tpl-a', 'gzip')
  expect(details).toHaveLength(1)
})
