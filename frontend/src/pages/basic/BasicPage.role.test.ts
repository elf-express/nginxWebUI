import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, get, post } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import BasicFormModal from './BasicFormModal.vue'
import BasicPage from './BasicPage.vue'
import type { PageData } from './store'

// get：角色與清單的回應時間由測試控制；post：只計次。其餘用真的 http.ts
vi.mock('../../shared/http', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../shared/http')>(), get: vi.fn(), post: vi.fn(),
}))
enableAutoUnmount(afterEach)

const ROLE_URL = '/adminPage/protectionCert/role'
const DATA_URL = '/adminPage/basic/pageData'
const NOTICE = 'View only. Adding, editing and deleting are limited to super administrators.'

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

const calls = (url: string) => vi.mocked(get).mock.calls.filter(([called]) => called === url)
const writes = () => vi.mocked(post).mock.calls

// store 會就地改 enable，每次給新的一份
const data = (): PageData => ({
  basicList: [
    { id: 'a', name: 'worker_processes', value: 'auto' },
    { id: 'b', name: 'events', value: 'worker_connections 1024;' },
  ],
  moduleList: [
    { id: 'm1', name: 'ngx_stream_module.so', descrKey: 'descrStream', enable: false },
    { id: 'm2', name: 'ngx_stream_geoip2_module.so', descrKey: 'descrStreamGeoip2', enable: false },
  ],
  modulesOnDisk: ['ngx_stream_module.so', 'ngx_stream_geoip2_module.so'],
  isLinux: true,
})
const EMPTY: PageData = { basicList: [], moduleList: [], modulesOnDisk: [], isLinux: false }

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
  return mount(BasicPage, { attachTo: host, global: { plugins: [createPinia()] } })
}

type Page = ReturnType<typeof mountPage>
const toolbar = (page: Page) => page.findAll('.spa-toolbar button').map(b => b.text())
const headers = (page: Page, table: string) => page.findAll(`${table} thead th`).map(th => th.text())
const rowsOf = (page: Page, table: string) => page.findAll(`${table} tr.ant-table-row`)
const cells = (page: Page, table: string) => rowsOf(page, table).map(tr => tr.findAll('td').map(td => td.text()))
const rowButtons = (page: Page) => rowsOf(page, '.basic-table').map(tr => tr.findAll('button').map(b => b.text()))
const button = (page: Page, label: string) => page.findAll('button').find(b => b.text() === label)!
const notices = (page: Page) => page.findAll('.config-pages-readonly')
const switches = (page: Page) => page.findAll('.module-table [role=switch]')
const switchStates = (page: Page) =>
  switches(page).map(s => ({ disabled: s.attributes('disabled') !== undefined, checked: s.attributes('aria-checked') }))

async function settle(target: Deferred, value: unknown) {
  target.resolve(value)
  await flushPromises()
}

/** trigger() 會跳過停用的元素，這裡直接派送事件，證明停用時點了也不送 */
async function forceClick(page: Page, index: number) {
  switches(page)[index].element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await flushPromises()
}

function expectLegacyLink(page: Page) {
  const link = page.get('.spa-toolbar a')
  expect([link.text(), link.attributes('href')]).toEqual(['Switch to classic UI', '?legacy=1'])
}

function expectModuleTable(page: Page) {
  expect(headers(page, '.module-table')).toEqual(['Module Name', 'Description', 'Status'])
  expect(cells(page, '.module-table').map(texts => texts.slice(0, 2))).toEqual([
    ['ngx_stream_module.so', 'TCP/UDP proxy core'], ['ngx_stream_geoip2_module.so', 'Stream GeoIP2'],
  ])
}

function expectNoWriteControl(page: Page) {
  expect(toolbar(page)).toEqual([])
  expectLegacyLink(page)
  expect(rowButtons(page).flat()).toEqual([])
  expect(page.findAll('input[type=checkbox]')).toHaveLength(0)
  expect(page.findComponent(BasicFormModal).exists()).toBe(false)
}

/** 資料已到、不可寫：n 是提示數（等角色時 0，角色有結果後 1） */
function expectReadOnly(page: Page, n: number) {
  expectNoWriteControl(page)
  // 沒有勾選欄；操作欄保留但空白
  expect(headers(page, '.basic-table')).toEqual(['Name', 'Value', 'Operation'])
  expect(cells(page, '.basic-table')).toEqual([['worker_processes', 'auto', ''], ['events', 'worker_connections 1024;', '']])
  expectModuleTable(page)
  expect(switchStates(page)).toEqual([{ disabled: true, checked: 'false' }, { disabled: true, checked: 'false' }])
  expect(notices(page).map(notice => notice.text())).toEqual(Array(n).fill(NOTICE))
  expect(writes()).toEqual([])
}

function expectWritable(page: Page) {
  expect(toolbar(page)).toEqual(['Add basic parameter', 'Delete batches'])
  expectLegacyLink(page)
  expect(rowButtons(page)).toEqual([['Edit', 'Delete', 'Up', 'Down'], ['Edit', 'Delete', 'Up', 'Down']])
  expect(page.findAll('input[type=checkbox]')).toHaveLength(3)
  expect(page.findComponent(BasicFormModal).exists()).toBe(true)
  expectModuleTable(page)
  expect(switchStates(page)).toEqual([{ disabled: false, checked: 'false' }, { disabled: false, checked: 'false' }])
  expect(notices(page)).toHaveLength(0)
}

beforeEach(() => {
  vi.resetAllMocks()
  setMessages({
    'basicStr.add': 'Add basic parameter', 'commonStr.delAll': 'Delete batches', 'commonStr.edit': 'Edit', 'commonStr.del': 'Delete',
    'commonStr.up': 'Up', 'commonStr.down': 'Down', 'commonStr.name': 'Name', 'commonStr.value': 'Value', 'commonStr.operation': 'Operation',
    'commonStr.noData': 'No data available', 'moduleStr.moduleName': 'Module Name', 'moduleStr.description': 'Description',
    'moduleStr.status': 'Status', 'moduleStr.descrStream': 'TCP/UDP proxy core', 'moduleStr.descrStreamGeoip2': 'Stream GeoIP2',
    'spaStr.legacyLink': 'Switch to classic UI', 'spaStr.reload': 'Reload', 'spaStr.readOnlyConfigPages': NOTICE,
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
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
  expectReadOnly(page, 0)
})

it('pending turns read only with one notice', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  expectReadOnly(page, 0)
  await settle(role, { superAdmin: false })
  expectReadOnly(page, 1)
  // 麵包屑 → 提示 → 工具列 → 清單
  const order = ['.spa-breadcrumb', '.config-pages-readonly', '.spa-toolbar', '.basic-table'].map(selector => page.get(selector).element)
  for (const [i, element] of order.slice(1).entries()) {
    expect(order[i].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }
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
  expectReadOnly(page, 1)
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
  await settle(pages[0], EMPTY)
  expectNoWriteControl(page)
  expect(page.get('.basic-table tbody').text()).toContain('No data available')
  expect(notices(page).map(notice => notice.text())).toEqual([NOTICE])
})

it('role first, super admin', async () => {
  const page = mountPage()
  await settle(role, { superAdmin: true })
  // 照原載入畫面
  expect(toolbar(page)).toContain('Add basic parameter')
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
  else expectReadOnly(page, 1)
  expect(noticesSinceMount()).toBe(expected)
  expect(calls(DATA_URL)).toHaveLength(2)
  expect(calls(ROLE_URL)).toHaveLength(1)
})

it('module switches are disabled while pending', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  await forceClick(page, 0)
  await forceClick(page, 1)
  expect(writes()).toEqual([])
  expect(switchStates(page)).toEqual([{ disabled: true, checked: 'false' }, { disabled: true, checked: 'false' }])
})

it('module switch works after role is confirmed', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  expect(switchStates(page).map(s => s.disabled)).toEqual([true, true])
  await settle(role, { superAdmin: true })
  await switches(page)[0].trigger('click')
  await flushPromises()
  expect(writes()).toEqual([['/adminPage/basic/setModuleEnable', { id: 'm1', enable: 1 }]])
  expect(switchStates(page)).toEqual([{ disabled: false, checked: 'true' }, { disabled: false, checked: 'false' }])
  expect(noticesSinceMount()).toBe(0)
})

it.each([false, true])('module switch by role', async (superAdmin) => {
  const page = mountPage()
  await settle(role, { superAdmin })
  await settle(pages[0], data())
  await forceClick(page, 0)
  // 可寫時只點第一顆，另一顆不能跟著變
  if (!superAdmin) await forceClick(page, 1)
  expect(writes()).toEqual(superAdmin ? [['/adminPage/basic/setModuleEnable', { id: 'm1', enable: 1 }]] : [])
  expect(switchStates(page)).toEqual([
    { disabled: !superAdmin, checked: String(superAdmin) }, { disabled: !superAdmin, checked: 'false' },
  ])
})

it('write controls carry data-action', async () => {
  const page = mountPage()
  await settle(pages[0], data())
  await settle(role, { superAdmin: true })
  const actions = (selector: string) => page.findAll(`${selector} [data-action]`).map(b => [b.attributes('data-action'), b.text()])
  expect(actions('.spa-toolbar')).toEqual([['add', 'Add basic parameter'], ['del-many', 'Delete batches']])
  expect(actions('tr[data-row-key=a]')).toEqual([['edit', 'Edit'], ['del', 'Delete'], ['move-up', 'Up'], ['move-down', 'Down']])
})
