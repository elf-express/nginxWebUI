import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import BlockEditorModal from '../../shared/components/BlockEditorModal.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import TemplatePicker from '../../shared/components/TemplatePicker.vue'
import { ApiError, get } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import type { StreamRow } from './api'
import DirectiveModal from './DirectiveModal.vue'
import GuideModal from './GuideModal.vue'
import StreamPage from './StreamPage.vue'

// 只換 get（角色與清單的回應時間由測試控制）；post 走真的 http.ts，寫入次數在 fetch 計
vi.mock('../../shared/http', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../shared/http')>(), get: vi.fn(),
}))
enableAutoUnmount(afterEach)

const ROLE_URL = '/adminPage/protectionCert/role'
const DATA_URL = '/adminPage/stream/pageData'
const PREVIEW_URL = '/adminPage/main/preview'
const NOTICE = 'View only. Adding, editing and deleting are limited to super administrators.'
const WRITE_MODALS = [BlockEditorModal, DirectiveModal, GuideModal, TemplatePicker]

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

const ROWS: StreamRow[] = [
  { id: 'a', name: 'proxy_timeout', value: '10s', configMode: 'legacy', rawContent: null },
  { id: 'b', name: 'server', value: null, configMode: 'block', rawContent: 'listen 9000;' },
]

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
  return mount(StreamPage, { attachTo: host })
}

type Page = ReturnType<typeof mountPage>
const toolbar = (page: Page) => page.findAll('.spa-toolbar button').map(b => b.text())
const rowsOf = (page: Page) => page.findAll('tr.ant-table-row')
const rowButtons = (page: Page) => rowsOf(page).map(tr => tr.findAll('button').map(b => b.text()))
const button = (page: Page, label: string) => page.findAll('button').find(b => b.text() === label)!
const notices = (page: Page) => page.findAll('.config-pages-readonly')

async function settle(target: Deferred, value: unknown) {
  target.resolve(value)
  await flushPromises()
}

function expectNoWriteControl(page: Page) {
  expect(toolbar(page)).toEqual(['Preview'])
  expect(rowButtons(page).flat()).toEqual([])
  expect(page.findAll('input[type=checkbox]')).toHaveLength(0)
  for (const modal of WRITE_MODALS) expect(page.findComponent(modal).exists()).toBe(false)
}

async function expectPreviewWorks(page: Page) {
  await button(page, 'Preview').trigger('click')
  await flushPromises()
  expect(page.findComponent(PreviewModal).exists()).toBe(true)
  expect(document.querySelector('.ant-modal .code-text')!.textContent).toBe('stream conf')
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
  expect(rowsOf(page)[0].text()).toContain('proxy_timeout')
  expect(rowsOf(page)[0].text()).toContain('10s')
  expect(rowsOf(page)[1].get('pre').text()).toBe('listen 9000;')
  expect(page.findAll('thead th').map(th => th.text())).toEqual(['Name', 'Value', 'Operation'])
  expect(notices(page).map(notice => notice.text())).toEqual(Array(n).fill(NOTICE))
  await expectPreviewWorks(page)
  expect(writes()).toEqual([])
}

function expectWritable(page: Page) {
  expect(toolbar(page)).toEqual([
    'Add stream parameter', 'Add single-line directive', 'Easy Configuration wizard', 'Add template as parameters', 'Preview', 'Delete batches',
  ])
  expect(rowButtons(page)).toEqual([['Edit', 'Delete', 'Up', 'Down'], ['Edit', 'Delete', 'Up', 'Down']])
  expect(page.findAll('input[type=checkbox]')).toHaveLength(3)
  for (const modal of WRITE_MODALS) expect(page.findComponent(modal).exists()).toBe(true)
  expect(notices(page)).toHaveLength(0)
}

beforeEach(() => {
  vi.resetAllMocks()
  setMessages({
    'stream.add': 'Add stream parameter', 'blockEditorStr.addDirective': 'Add single-line directive', 'httpStr.guide': 'Easy Configuration wizard',
    'upstreamStr.selectTemplateAsParam': 'Add template as parameters', 'commonStr.preview': 'Preview', 'commonStr.close': 'Close',
    'commonStr.delAll': 'Delete batches', 'commonStr.edit': 'Edit', 'commonStr.del': 'Delete', 'commonStr.up': 'Up', 'commonStr.down': 'Down',
    'commonStr.name': 'Name', 'commonStr.value': 'Value', 'commonStr.operation': 'Operation', 'commonStr.noData': 'No data available',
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
  vi.mocked(get).mockImplementation((url) => {
    if (url === ROLE_URL) return role.promise as Promise<never>
    if (url !== DATA_URL) return Promise.reject(new Error(`unexpected GET ${url}`))
    pages.push(deferred())
    return pages.at(-1)!.promise as Promise<never>
  })
  fetchMock.mockImplementation(async url => new Response(JSON.stringify({ success: true, status: '200', obj: url === PREVIEW_URL ? 'stream conf' : null })))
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
  await settle(pages[0], ROWS)
  await expectReadOnly(page, 0)
})

it('pending turns read only with one notice', async () => {
  const page = mountPage()
  await settle(pages[0], ROWS)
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
  await settle(pages[0], ROWS)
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
  await settle(pages[0], ROWS)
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
  await settle(pages[0], [])
  expectNoWriteControl(page)
  expect(page.get('tbody').text()).toContain('No data available')
  expect(notices(page).map(notice => notice.text())).toEqual([NOTICE])
})

it('role first, super admin', async () => {
  const page = mountPage()
  await settle(role, { superAdmin: true })
  // 照原載入畫面
  expect(toolbar(page)).toContain('Add stream parameter')
  expect(page.find('.ant-spin-spinning').exists()).toBe(true)
  await settle(pages[0], ROWS)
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
  await settle(pages[1], ROWS)
  expect(page.find('.ant-alert-error').exists()).toBe(false)
  if (superAdmin) expectWritable(page)
  else await expectReadOnly(page, 1)
  expect(noticesSinceMount()).toBe(expected)
  expect(calls(DATA_URL)).toHaveLength(2)
  expect(calls(ROLE_URL)).toHaveLength(1)
})

it('write controls carry data-action', async () => {
  const page = mountPage()
  await settle(pages[0], ROWS)
  await settle(role, { superAdmin: true })
  const actions = (selector: string) => page.findAll(`${selector} [data-action]`).map(b => [b.attributes('data-action'), b.text()])
  expect(actions('.spa-toolbar')).toEqual([
    ['add-block', 'Add stream parameter'], ['add', 'Add single-line directive'], ['guide', 'Easy Configuration wizard'],
    ['pick-template', 'Add template as parameters'], ['preview', 'Preview'], ['del-many', 'Delete batches'],
  ])
  expect(actions('tr[data-row-key=a]')).toEqual([['edit', 'Edit'], ['del', 'Delete']])
})
