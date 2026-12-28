import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, get, post, SessionExpiredError } from '../../shared/http'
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
const DETAIL_URL = '/adminPage/basic/detail'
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
/** 每次 detail 請求各一個 */
let details: Deferred[]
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

/** 沒有通往舊版頁的連結；比數量，失敗訊息才不會印出整個元素 */
function expectNoLegacyLink(page: Page) {
  expect(page.findAll('a.spa-legacy-link').length).toBe(0)
  expect(page.findAll('a[href*="legacy=1"]').length).toBe(0)
}

function expectModuleTable(page: Page) {
  expect(headers(page, '.module-table')).toEqual(['Module Name', 'Description', 'Status'])
  expect(cells(page, '.module-table').map(texts => texts.slice(0, 2))).toEqual([
    ['ngx_stream_module.so', 'TCP/UDP proxy core'], ['ngx_stream_geoip2_module.so', 'Stream GeoIP2'],
  ])
}

function expectNoWriteControl(page: Page) {
  expect(toolbar(page)).toEqual([])
  // 沒有按鈕時整列收起，不留空白
  expect(page.get('.spa-toolbar').isVisible()).toBe(false)
  expectNoLegacyLink(page)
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
  expect(page.get('.spa-toolbar').isVisible()).toBe(true)
  expectNoLegacyLink(page)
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
    'spaStr.reload': 'Reload', 'spaStr.readOnlyConfigPages': NOTICE,
    'basicStr.edit': 'Edit basic parameter', 'basicStr.nameNotice': 'Name is empty', 'basicStr.valueNotice': 'Value is empty',
    'commonStr.confirmDel': 'Confirm delete?', 'commonStr.submit': 'Submit', 'commonStr.close': 'Close', 'commonStr.unselected': 'Unselected',
    'moduleStr.notOnDisk': 'Not found on disk', 'moduleStr.depAutoEnabled': 'Auto-enabled dependency: {0}',
    'moduleStr.depAutoDisabled': 'Auto-disabled dependent: {0}',
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'info').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  role = deferred()
  pages = []
  details = []
  vi.mocked(get).mockImplementation((url) => {
    if (url === ROLE_URL) return role.promise as Promise<never>
    if (url === DETAIL_URL) {
      details.push(deferred())
      return details.at(-1)!.promise as Promise<never>
    }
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
  // 確認窗不屬於頁面元件，不會跟著卸載；關掉並移除節點，不留到下一則
  Modal.destroyAll()
  document.body.innerHTML = ''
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

// ---- 超級管理員的寫入操作 ----

const BASE = '/adminPage/basic'
const NAMES = ['worker_processes', 'events']
const names = (page: Page) => rowsOf(page, '.basic-table').map(tr => tr.findAll('td')[1].text())
const checked = (page: Page) =>
  rowsOf(page, '.basic-table').map(tr => tr.get<HTMLInputElement>('input[type=checkbox]').element.checked)
// 視窗掛在 body，不在頁面元件裡；關閉後節點仍在，只是隱藏
const shown = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(dialog => dialog.style.display !== 'none') ?? null
const formDialog = () => shown('.ant-modal:not(.ant-modal-confirm)')
const confirmDialog = () => shown('.ant-modal-confirm')
const formOpen = () => formDialog() !== null
const field = (name: 'name' | 'value') => formDialog()!.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#basic-form-${name}`)!
const formState = () => ({
  title: formDialog()!.querySelector('.ant-modal-title')!.textContent, name: field('name').value, value: field('value').value,
})
const dialogButton = (dialog: HTMLElement | null, label: string) =>
  [...dialog!.querySelectorAll('button')].find(b => b.textContent!.trim() === label)!

async function mountWritable(first: PageData = data()) {
  const page = mountPage()
  await settle(role, { superAdmin: true })
  await settle(pages[0], first)
  return page
}

async function click(target: { trigger: (event: string) => Promise<void> } | HTMLElement) {
  if (target instanceof HTMLElement) target.click()
  else await target.trigger('click')
  await flushPromises()
}

const clickRow = (page: Page, index: number, label: string) =>
  click(rowsOf(page, '.basic-table')[index].findAll('button').find(b => b.text() === label)!)

async function selectRow(page: Page, index: number) {
  await rowsOf(page, '.basic-table')[index].get('input[type=checkbox]').setValue(true)
  await flushPromises()
}

async function fill(name: string, value: string) {
  for (const [key, text] of [['name', name], ['value', value]] as const) {
    field(key).value = text
    field(key).dispatchEvent(new Event('input'))
  }
  await flushPromises()
}

/** 清單重抓一次，而且畫面換成新回應的內容 */
async function expectReloaded(page: Page) {
  expect(calls(DATA_URL)).toHaveLength(2)
  await settle(pages[1], { ...data(), basicList: [{ id: 'c', name: 'user', value: 'nginx' }] })
  expect(names(page)).toEqual(['user'])
}

function expectNotReloaded(page: Page) {
  expect(calls(DATA_URL)).toHaveLength(1)
  expect(names(page)).toEqual(NAMES)
}

it('add opens an empty form and sends the new parameter', async () => {
  const page = await mountWritable()
  expect(formOpen()).toBe(false)
  await click(button(page, 'Add basic parameter'))
  expect(formOpen()).toBe(true)
  expect(formState()).toEqual({ title: 'Add basic parameter', name: '', value: '' })
  await fill('user', 'nginx')
  expect(writes()).toEqual([])
  await click(dialogButton(formDialog(), 'Submit'))
  expect(writes()).toEqual([[`${BASE}/addOver`, { id: '', name: 'user', value: 'nginx' }]])
  expect(formOpen()).toBe(false)
  expect(message.warning).not.toHaveBeenCalled()
  await expectReloaded(page)
})

it.each([
  ['empty name', '', 'nginx', 'Name is empty'],
  ['blank name', '  ', 'nginx', 'Name is empty'],
  ['empty value', 'user', '', 'Value is empty'],
  ['blank value', 'user', ' \n', 'Value is empty'],
])('add with %s warns and sends nothing', async (_, name, value, warning) => {
  const page = await mountWritable()
  await click(button(page, 'Add basic parameter'))
  await fill(name, value)
  await click(dialogButton(formDialog(), 'Submit'))
  expect(vi.mocked(message.warning).mock.calls).toEqual([[warning]])
  expect(writes()).toEqual([])
  expect(formOpen()).toBe(true)
  expect(formState()).toEqual({ title: 'Add basic parameter', name, value })
  expectNotReloaded(page)
})

it('failed save keeps the form and can be sent again', async () => {
  const page = await mountWritable()
  await click(button(page, 'Add basic parameter'))
  await fill('user', 'nginx')
  vi.mocked(post).mockRejectedValueOnce(new ApiError('save refused'))
  await click(dialogButton(formDialog(), 'Submit'))
  expect(vi.mocked(message.error).mock.calls).toEqual([['save refused']])
  expect(formOpen()).toBe(true)
  expect(formState()).toEqual({ title: 'Add basic parameter', name: 'user', value: 'nginx' })
  expectNotReloaded(page)
  await click(dialogButton(formDialog(), 'Submit'))
  expect(writes()).toHaveLength(2)
  expect(formOpen()).toBe(false)
  await expectReloaded(page)
})

it('save in flight is not sent twice', async () => {
  const page = await mountWritable()
  await click(button(page, 'Add basic parameter'))
  await fill('user', 'nginx')
  const saving = deferred()
  vi.mocked(post).mockReturnValueOnce(saving.promise as Promise<never>)
  const submit = dialogButton(formDialog(), 'Submit')
  // 連按兩下：第二下時按鈕還沒換成載入中
  submit.click()
  submit.click()
  await flushPromises()
  expect(submit.classList).toContain('ant-btn-loading')
  await click(submit)
  expect(writes()).toHaveLength(1)
  expect(formOpen()).toBe(true)
  expectNotReloaded(page)
  await settle(saving, undefined)
  expect(formOpen()).toBe(false)
  await expectReloaded(page)
})

it('edit loads the detail and saves under the same id', async () => {
  const page = await mountWritable()
  await clickRow(page, 1, 'Edit')
  expect(calls(DETAIL_URL)).toEqual([[DETAIL_URL, { id: 'b' }]])
  expect(formOpen()).toBe(false)
  // 清單是舊的，表單要以 detail 為準
  await settle(details[0], { id: 'b', name: 'events', value: 'worker_connections 4096;' })
  expect(formOpen()).toBe(true)
  expect(formState()).toEqual({ title: 'Edit basic parameter', name: 'events', value: 'worker_connections 4096;' })
  await fill('events', 'worker_connections 8192;')
  await click(dialogButton(formDialog(), 'Submit'))
  expect(writes()).toEqual([[`${BASE}/addOver`, { id: 'b', name: 'events', value: 'worker_connections 8192;' }]])
  expect(formOpen()).toBe(false)
  await expectReloaded(page)
})

it('edit does not open when the detail fails', async () => {
  const page = await mountWritable()
  await clickRow(page, 0, 'Edit')
  details[0].reject(new ApiError('detail refused'))
  await flushPromises()
  expect(vi.mocked(message.error).mock.calls).toEqual([['detail refused']])
  expect(formOpen()).toBe(false)
  expectNotReloaded(page)
})

it('cancelled edit sends nothing and leaves the next add form empty', async () => {
  const page = await mountWritable()
  await clickRow(page, 0, 'Edit')
  await settle(details[0], data().basicList[0])
  await fill('worker_processes', '8')
  await click(dialogButton(formDialog(), 'Close'))
  expect(formOpen()).toBe(false)
  expect(writes()).toEqual([])
  expectNotReloaded(page)
  await click(button(page, 'Add basic parameter'))
  expect(formState()).toEqual({ title: 'Add basic parameter', name: '', value: '' })
  await fill('user', 'nginx')
  await click(dialogButton(formDialog(), 'Submit'))
  expect(writes()).toEqual([[`${BASE}/addOver`, { id: '', name: 'user', value: 'nginx' }]])
})

it('row delete waits for the confirmation', async () => {
  const page = await mountWritable()
  await clickRow(page, 1, 'Delete')
  expect(confirmDialog()!.textContent).toContain('Confirm delete?')
  expect(writes()).toEqual([])
  await click(dialogButton(confirmDialog(), 'Submit'))
  expect(writes()).toEqual([[`${BASE}/del`, { id: 'b' }]])
  await expectReloaded(page)
  expect(confirmDialog()).toBeNull()
})

it('cancelled delete sends nothing', async () => {
  const page = await mountWritable()
  await clickRow(page, 1, 'Delete')
  await click(dialogButton(confirmDialog(), 'Close'))
  expect(confirmDialog()).toBeNull()
  expect(writes()).toEqual([])
  expectNotReloaded(page)
})

it('batch delete without a selection only warns', async () => {
  const page = await mountWritable()
  await click(button(page, 'Delete batches'))
  expect(vi.mocked(message.warning).mock.calls).toEqual([['Unselected']])
  expect(confirmDialog()).toBeNull()
  expect(writes()).toEqual([])
})

it('batch delete sends every selected id and clears the selection', async () => {
  const page = await mountWritable()
  await selectRow(page, 0)
  await selectRow(page, 1)
  expect(checked(page)).toEqual([true, true])
  await click(button(page, 'Delete batches'))
  await click(dialogButton(confirmDialog(), 'Submit'))
  expect(writes()).toEqual([[`${BASE}/del`, { id: 'a,b' }]])
  expect(calls(DATA_URL)).toHaveLength(2)
  // 回應裡兩列都還在，才看得出勾選有沒有清掉
  await settle(pages[1], data())
  expect(checked(page)).toEqual([false, false])
})

it('row delete keeps the other rows selected', async () => {
  const page = await mountWritable()
  await selectRow(page, 0)
  await selectRow(page, 1)
  await clickRow(page, 0, 'Delete')
  await click(dialogButton(confirmDialog(), 'Submit'))
  expect(writes()).toEqual([[`${BASE}/del`, { id: 'a' }]])
  await settle(pages[1], data())
  expect(checked(page)).toEqual([false, true])
})

it('failed delete shows the error and keeps list and selection', async () => {
  const page = await mountWritable()
  await selectRow(page, 0)
  vi.mocked(post).mockRejectedValueOnce(new ApiError('delete refused'))
  await click(button(page, 'Delete batches'))
  await click(dialogButton(confirmDialog(), 'Submit'))
  expect(vi.mocked(message.error).mock.calls).toEqual([['delete refused']])
  expectNotReloaded(page)
  expect(checked(page)).toEqual([true, false])
})

it.each([['Up', 1, 'b', -1], ['Down', 0, 'a', 1]] as const)('move %s sends the order and reloads', async (label, index, id, count) => {
  const page = await mountWritable()
  await clickRow(page, index, label)
  expect(writes()).toEqual([[`${BASE}/setOrder`, { id, count }]])
  await expectReloaded(page)
})

it('failed move shows the error and does not reload', async () => {
  const page = await mountWritable()
  vi.mocked(post).mockRejectedValueOnce(new ApiError('move refused'))
  await clickRow(page, 1, 'Up')
  expect(vi.mocked(message.error).mock.calls).toEqual([['move refused']])
  expectNotReloaded(page)
})

it.each([['failure', new ApiError('gone'), 1], ['session expiry', new SessionExpiredError(), 0]] as const)(
  'reload %s after a write', async (_, error, alerts) => {
    const page = await mountWritable()
    await clickRow(page, 1, 'Up')
    pages[1].reject(error)
    await flushPromises()
    // 登入過期由 http.ts 導頁，頁面不另外顯示載入失敗
    expect(page.findAll('.ant-alert-error')).toHaveLength(alerts)
    expect(page.find('.basic-table').exists()).toBe(alerts === 0)
    expect(message.error).not.toHaveBeenCalled()
  })

it('enabling a module enables its dependency and says so', async () => {
  const page = await mountWritable()
  await click(switches(page)[1])
  expect(writes()).toEqual([[`${BASE}/setModuleEnable`, { id: 'm2', enable: 1 }], [`${BASE}/setModuleEnable`, { id: 'm1', enable: 1 }]])
  expect(switchStates(page).map(s => s.checked)).toEqual(['true', 'true'])
  expect(vi.mocked(message.info).mock.calls).toEqual([['Auto-enabled dependency: ngx_stream_module.so']])
})

it('disabling a module disables its dependent and says so', async () => {
  const first = data()
  for (const module of first.moduleList) module.enable = true
  const page = await mountWritable(first)
  expect(switchStates(page).map(s => s.checked)).toEqual(['true', 'true'])
  await click(switches(page)[0])
  expect(writes()).toEqual([[`${BASE}/setModuleEnable`, { id: 'm1', enable: 0 }], [`${BASE}/setModuleEnable`, { id: 'm2', enable: 0 }]])
  expect(switchStates(page).map(s => s.checked)).toEqual(['false', 'false'])
  expect(vi.mocked(message.info).mock.calls).toEqual([['Auto-disabled dependent: ngx_stream_geoip2_module.so']])
})

it('failed module switch shows the error and follows the server state', async () => {
  const page = await mountWritable()
  vi.mocked(post).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ApiError('module refused'))
  await click(switches(page)[1])
  expect(calls(DATA_URL)).toHaveLength(2)
  // 伺服器其實兩個都存了：和本地只更新一半的狀態不同，才看得出有對齊
  const saved = data()
  for (const module of saved.moduleList) module.enable = true
  await settle(pages[1], saved)
  expect(switchStates(page).map(s => s.checked)).toEqual(['true', 'true'])
  expect(vi.mocked(message.error).mock.calls).toEqual([['module refused']])
  expect(message.info).not.toHaveBeenCalled()
})

it('module missing on disk has tags instead of a switch', async () => {
  const first = data()
  first.modulesOnDisk = ['ngx_stream_geoip2_module.so']
  first.moduleList[1].descrKey = 'descrUnknown'
  const page = await mountWritable(first)
  expect(cells(page, '.module-table')).toEqual([
    ['ngx_stream_module.soNot found on disk', 'TCP/UDP proxy core', 'N/A'],
    // 沒有翻譯的說明留白，不顯示 key
    ['ngx_stream_geoip2_module.so', '', ''],
  ])
  expect(switches(page).map(s => s.attributes('aria-label'))).toEqual(['ngx_stream_geoip2_module.so'])
})
