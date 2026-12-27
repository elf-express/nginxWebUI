import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, Switch, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import OkModal from '../../../shared/components/OkModal.vue'
import { ApiError, SessionExpiredError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { nodeOutdatedMessage } from '../../../shared/loadFailure'
import {
  applyCert, deleteCerts, downloadCert, fetchCertDetail, fetchCertPage, fetchCertTxtValue, saveCert, setCertAutoRenew,
} from '../api'
import { SECRET_FIELDS, formatCertTime } from '../certForm'
import CertFormModal from '../components/CertFormModal.vue'
import CertTxtModal from '../components/CertTxtModal.vue'
import type { CertRow, CertTxtRecord, Page } from '../types'
import CertTab from './CertTab.vue'

vi.mock('../api', () => ({
  applyCert: vi.fn(), deleteCerts: vi.fn(), downloadCert: vi.fn(), fetchCertDetail: vi.fn(), fetchCertPage: vi.fn(),
  fetchCertTxtValue: vi.fn(), saveCert: vi.fn(), setCertAutoRenew: vi.fn(), uploadCertFile: vi.fn(),
}))
vi.mock('../../../shared/loadFailure')
enableAutoUnmount(afterEach)

const cert = (id: string, extra: Partial<CertRow> = {}): CertRow => ({
  id, domain: `${id}.com`, type: 0, encryption: 'RSA', dnsType: 'cf', pem: null, key: null, autoRenew: 1,
  ...Object.fromEntries(SECRET_FIELDS.map((f) => [`${f}Set`, false])), ...extra,
} as CertRow)
const rows = () => [
  cert('a', { makeTime: 1766034123000, endTime: 1773810123000 }),
  cert('b', { type: 2, pem: '/c/<i>b</i>.pem', key: '/c/b.key', autoRenew: 0 }),
  cert('c', { type: 1, dnsType: 'ali', pem: '/c/c.pem', key: '/c/c.key' }),
]
const page = (records: CertRow[], extra: Partial<Page<CertRow>> = {}): Page<CertRow> =>
  ({ records, count: records.length, curr: 1, limit: 10, ...extra })
const record: CertTxtRecord = { domain: 'd', type: 'CNAME', value: 'v' }

beforeEach(() => {
  setMessages({})
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const fn of [applyCert, deleteCerts, setCertAutoRenew]) vi.mocked(fn).mockReset().mockResolvedValue()
  vi.mocked(downloadCert).mockReset()
  vi.mocked(nodeOutdatedMessage).mockReset().mockResolvedValue(null)
  vi.mocked(saveCert).mockReset().mockResolvedValue(cert('a'))
  vi.mocked(fetchCertTxtValue).mockReset().mockResolvedValue([record])
  vi.mocked(fetchCertDetail).mockReset().mockImplementation(async (id) => cert(id))
  vi.mocked(fetchCertPage).mockReset().mockImplementation(async () => page(rows()))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const AModal = {
  props: ['open', 'title'], emits: ['cancel'],
  template: '<div v-if="open" class="dlg"><h3>{{ title }}</h3><slot /><footer><slot name="footer" /></footer></div>',
}
/** real＝用真的表單對話框（只把 antd Modal 換成行內），驗讀取中與送出中的互動 */
async function tab(superAdmin = true, real = false) {
  const w = mount(CertTab, {
    props: { superAdmin }, global: { stubs: { AModal, ...(real ? {} : { CertFormModal: true, CertTxtModal: true }) } },
  })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof tab>>
const actions = (w: W, name: string) => w.findAll(`button[data-action="${name}"]`)
const click = async (w: W, name: string, index = 0) => {
  await actions(w, name)[index].trigger('click')
  await flushPromises()
}
const rowsOf = (w: W) => w.findAll('tbody tr.ant-table-row')
const inRow = (w: W, row: number, name: string) => rowsOf(w)[row].find(`button[data-action="${name}"]`)
const cell = (w: W, row: number, col: number) => rowsOf(w)[row].findAll('td')[col]
const confirmText = (index = -1) => vi.mocked(Modal.confirm).mock.calls.at(index)![0].content
const confirmOk = async (index = -1) => {
  await vi.mocked(Modal.confirm).mock.calls.at(index)![0].onOk!()
  await flushPromises()
}
const form = (w: W) => w.getComponent(CertFormModal)
const disabled = (w: W, name: string) => actions(w, name).map((b) => b.attributes('disabled') !== undefined)
const switches = (w: W) => w.findAllComponents(Switch)
const toggle = async (w: W, index: number, on: boolean) => {
  switches(w)[index].vm.$emit('update:checked', on)
  await flushPromises()
}
const check = (w: W, index: number) => w.findAll('tbody input[type=checkbox]')[index].setValue(true)
const checked = (w: W) => w.findAll<HTMLInputElement>('tbody input[type=checkbox]').map((b) => b.element.checked)
function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it('toolbar and columns for super admin', async () => {
  vi.mocked(fetchCertPage).mockResolvedValue(page([]))
  const w = await tab()
  const toolbar = w.get('.cert-toolbar')
  expect(toolbar.findAll('button, input, .cert-tips').map((el) => el.attributes('aria-label') ?? el.text())).toEqual([
    'certStr.add', 'commonStr.delAll', 'certStr.domain', 'commonStr.search', 'certStr.tips',
  ])
  expect(w.findAll('thead th').map((th) => th.text())).toEqual([
    '', 'certStr.domain', 'certStr.getWay', 'certStr.dnsProvider', 'certStr.signTime', 'certStr.certPath', 'certStr.isAuto', 'commonStr.operation',
  ])
  expect(w.get('tbody').text()).toContain('commonStr.noData')
  expect(fetchCertPage).toHaveBeenCalledExactlyOnceWith({ curr: 1, keywords: '' })
  await click(w, 'cert-add')
  expect(form(w).props()).toMatchObject({ open: true, mode: 'add', readonly: false })
})

it('restricted hides write controls', async () => {
  vi.mocked(fetchCertPage).mockImplementation(async () => page(rows(), { count: 25 }))
  const w = await tab(false)
  for (const name of ['cert-add', 'cert-del-many', 'cert-records', 'cert-apply', 'cert-renew', 'cert-download', 'cert-clone', 'cert-del']) {
    expect([name, actions(w, name)]).toEqual([name, []])
  }
  expect(w.find('input[type=checkbox]').exists()).toBe(false)
  expect(switches(w).map((s) => s.props('disabled'))).toEqual([true, true])
  expect(actions(w, 'cert-edit')).toHaveLength(3)
  await click(w, 'cert-edit', 1)
  expect(form(w).props()).toMatchObject({ open: true, mode: 'edit', certId: 'b', readonly: true })
  await click(w, 'cert-search')
  await w.get('.ant-pagination-item-2').trigger('click')
  expect(fetchCertPage).toHaveBeenLastCalledWith({ curr: 2, limit: 10, keywords: '' })
})

it('search goes to page one', async () => {
  vi.mocked(fetchCertPage).mockImplementation(async (q) => page(rows(), { count: 30, curr: q.curr, limit: q.limit ?? 10 }))
  const w = await tab()
  await w.get('.ant-pagination-item-3').trigger('click')
  await flushPromises()
  await w.get('.cert-toolbar input').setValue('b.com')
  // 還沒按搜尋前翻頁，沿用上次的條件
  await w.get('.ant-pagination-item-2').trigger('click')
  await flushPromises()
  expect(fetchCertPage).toHaveBeenLastCalledWith({ curr: 2, limit: 10, keywords: '' })
  await click(w, 'cert-search')
  expect(fetchCertPage).toHaveBeenLastCalledWith({ curr: 1, limit: 10, keywords: 'b.com' })
  await w.get('.ant-pagination-item-2').trigger('click')
  await flushPromises()
  expect(fetchCertPage).toHaveBeenLastCalledWith({ curr: 2, limit: 10, keywords: 'b.com' })
  await w.get('.cert-toolbar input').setValue('c')
  await w.get('.cert-toolbar input').trigger('keydown', { key: 'Enter', keyCode: 13 })
  await flushPromises()
  expect(fetchCertPage).toHaveBeenLastCalledWith({ curr: 1, limit: 10, keywords: 'c' })
})

const replace = vi.fn()
function fakeLocation() {
  replace.mockReset()
  vi.stubGlobal('window', Object.create(window, {
    location: { value: { pathname: '/adminPage/protectionCert', search: '?spa=1', replace } },
  }))
}

it('certPage 404 on a remote node shows node outdated', async () => {
  fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
  vi.mocked(fetchCertPage).mockRejectedValueOnce(new ApiError('', 404))
  const w = await tab()
  expect(w.get('.ant-alert-error').text()).toContain('OUTDATED')
  expect(w.text()).not.toContain('commonStr.errorInfo')
  expect(actions(w, 'cert-reload')[0].text()).toBe('spaStr.reload')
  expect(replace).not.toHaveBeenCalled()
  expect(fetchCertPage).toHaveBeenCalledTimes(1)
  await click(w, 'cert-reload')
  expect(fetchCertPage).toHaveBeenCalledTimes(2)
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(w.text()).not.toContain('OUTDATED')
  expect(rowsOf(w)).toHaveLength(3)
})

it('certPage 404 on local shows errorInfo', async () => {
  fakeLocation()
  vi.mocked(fetchCertPage).mockRejectedValueOnce(new ApiError('', 404))
  const w = await tab()
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  expect(actions(w, 'cert-reload')[0].text()).toBe('spaStr.reload')
  expect(replace).not.toHaveBeenCalled()
})

it('certPage 404 after unmount asks nothing', async () => {
  fakeLocation()
  const read = deferred<Page<CertRow>>()
  vi.mocked(fetchCertPage).mockReturnValue(read.promise)
  const w = await tab()
  w.unmount()
  read.reject(new ApiError('', 404))
  await flushPromises()
  expect(nodeOutdatedMessage).not.toHaveBeenCalled()
  expect(replace).not.toHaveBeenCalled()
})

it('stale 404 shows no notice', async () => {
  fakeLocation()
  const old = deferred<Page<CertRow>>()
  const newer = deferred<Page<CertRow>>()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
  vi.mocked(fetchCertPage).mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise)
  const w = await tab()
  await click(w, 'cert-search')
  old.reject(new ApiError('', 404))
  await flushPromises()
  newer.reject(new ApiError('', 500))
  await flushPromises()
  expect(fetchCertPage).toHaveBeenCalledTimes(2)
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  expect(w.text()).not.toContain('OUTDATED')
  expect(nodeOutdatedMessage).not.toHaveBeenCalled()
  expect(replace).not.toHaveBeenCalled()
})

it('404 overtaken while asking the node shows no notice', async () => {
  const asked = deferred<string | null>()
  const newer = deferred<Page<CertRow>>()
  vi.mocked(nodeOutdatedMessage).mockReturnValueOnce(asked.promise)
  vi.mocked(fetchCertPage).mockRejectedValueOnce(new ApiError('', 404)).mockReturnValueOnce(newer.promise)
  const w = await tab()
  await click(w, 'cert-search')
  asked.resolve('OUTDATED')
  await flushPromises()
  newer.reject(new ApiError('', 500))
  await flushPromises()
  expect(nodeOutdatedMessage).toHaveBeenCalledTimes(1)
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  expect(w.text()).not.toContain('OUTDATED')
})

it('load error shows errorInfo and reload', async () => {
  fakeLocation()
  vi.mocked(fetchCertPage).mockRejectedValueOnce(new ApiError('', 500))
  const w = await tab()
  expect(replace).not.toHaveBeenCalled()
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  expect(actions(w, 'cert-reload')[0].text()).toBe('spaStr.reload')
  await click(w, 'cert-reload')
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(rowsOf(w)).toHaveLength(3)
})

it('row cells', async () => {
  const w = await tab()
  const texts = (row: number) => rowsOf(w)[row].findAll('td').map((td) => td.text())
  expect(texts(0).slice(1, 4)).toEqual(['a.com(RSA)', 'certStr.byApply', 'Cloudflare Global'])
  expect(cell(w, 0, 4).findAll('div').map((d) => d.text())).toEqual([
    `certStr.signTime : ${formatCertTime(1766034123000)}`, `certStr.endTime : ${formatCertTime(1773810123000)}`,
  ])
  expect(cell(w, 0, 5).findAll('div').map((d) => d.text())).toEqual(['pem:', 'key:'])
  expect(cell(w, 0, 7).findAll('button').map((b) => b.text())).toEqual([
    'commonStr.apply', 'commonStr.edit', 'commonStr.clone', 'commonStr.del',
  ])
  expect(texts(1).slice(1, 5)).toEqual(['b.com(RSA)', 'certStr.byDns', '', ''])
  expect(cell(w, 1, 5).findAll('div').map((d) => d.text())).toEqual(['pem: /c/<i>b</i>.pem', 'key: /c/b.key'])
  expect(cell(w, 1, 5).find('i').exists()).toBe(false)
  expect(cell(w, 1, 7).findAll('button').map((b) => b.text())).toEqual([
    'certStr.hostRecords', 'certStr.renew', 'commonStr.edit', 'certStr.download', 'commonStr.clone', 'commonStr.del',
  ])
  expect(texts(2).slice(1, 4)).toEqual(['c.com', 'certStr.manualUp', ''])
  expect(texts(2)[6]).toBe('')
  expect(switches(w).map((s) => s.props('checked'))).toEqual([true, false])
  expect(cell(w, 2, 7).findAll('button').map((b) => b.text())).toEqual([
    'commonStr.edit', 'certStr.download', 'commonStr.clone', 'commonStr.del',
  ])
})

it('checkbox and switch names', async () => {
  const w = await tab()
  expect(w.get('thead input[type=checkbox]').attributes('aria-label')).toBe('remoteStr.selectAll')
  expect(w.findAll('tbody input[type=checkbox]').map((b) => b.attributes('aria-label'))).toEqual([
    'certStr.domain a.com', 'certStr.domain b.com', 'certStr.domain c.com',
  ])
  expect(w.findAll('button[role=switch]').map((b) => b.attributes('aria-label'))).toEqual(['certStr.isAuto a.com', 'certStr.isAuto b.com'])
  expect(switches(w)[0].props()).toMatchObject({ checkedChildren: 'ON', unCheckedChildren: 'OFF' })
})

it.each([
  ['cert-apply', 'certStr.confirm1', 'issue', 'a', 'certStr.applySuccess'],
  ['cert-renew', 'certStr.confirm2', 'renew', 'b', 'certStr.renewSuccess'],
] as const)('%s confirm disables and ok reloads', async (name, question, type, id, done) => {
  const sent = deferred()
  vi.mocked(applyCert).mockReturnValueOnce(sent.promise)
  const w = await tab()
  await click(w, name)
  expect(confirmText()).toBe(question)
  expect(applyCert).not.toHaveBeenCalled()
  // 確認後確認框立即關閉，申請在背景進行
  await confirmOk()
  expect(applyCert).toHaveBeenCalledExactlyOnceWith(id, type)
  expect([...disabled(w, 'cert-apply'), ...disabled(w, 'cert-renew')]).toEqual([true, true])
  expect(actions(w, name)[0].classes()).toContain('ant-btn-loading')
  expect(w.findAll('.ant-btn-loading')).toHaveLength(1)
  const row = id === 'a' ? 0 : 1
  const off = (index: number) => cell(w, index, 7).findAll('button').map((b) => b.attributes('disabled') !== undefined)
  expect(new Set(off(row))).toEqual(new Set([true]))
  expect(new Set(off(2))).toEqual(new Set([false]))
  // 批量刪除可能含申請中的那筆
  expect(disabled(w, 'cert-del-many')).toEqual([true])
  expect(w.findComponent(OkModal).exists()).toBe(false)
  sent.resolve()
  await flushPromises()
  expect(new Set(off(row))).toEqual(new Set([false]))
  expect(w.getComponent(OkModal).text()).toContain(done)
  expect(fetchCertPage).toHaveBeenCalledTimes(1)
  w.getComponent(OkModal).vm.$emit('submit')
  await flushPromises()
  expect(w.findComponent(OkModal).exists()).toBe(false)
  expect(fetchCertPage).toHaveBeenCalledTimes(2)
})

it('closing the success dialog also reloads', async () => {
  const w = await tab()
  await click(w, 'cert-apply')
  await confirmOk()
  w.getComponent(OkModal).vm.$emit('cancel')
  await flushPromises()
  expect(w.findComponent(OkModal).exists()).toBe(false)
  expect(fetchCertPage).toHaveBeenCalledTimes(2)
})

it.each([
  ['backend msg', new ApiError('<b>fail</b>'), [['<b>fail</b>']]],
  ['empty msg', new ApiError('', 500), [['commonStr.errorInfo']]],
  ['network error', new TypeError('Failed to fetch'), [['commonStr.errorInfo']]],
  ['session expired', new SessionExpiredError(), []],
])('apply failure text: %s', async (_, error, shown) => {
  vi.mocked(applyCert).mockRejectedValueOnce(error)
  const w = await tab()
  await click(w, 'cert-apply')
  await confirmOk()
  expect(vi.mocked(Modal.error).mock.calls.map(([config]) => [config.content])).toEqual(shown)
  expect(w.findComponent(OkModal).exists()).toBe(false)
  expect(disabled(w, 'cert-apply')).toEqual([false])
})

it('host records confirm then modal', async () => {
  const w = await tab()
  await click(w, 'cert-records')
  expect(confirmText()).toBe('certStr.hostRecords')
  expect(fetchCertTxtValue).not.toHaveBeenCalled()
  await confirmOk()
  expect(fetchCertTxtValue).toHaveBeenCalledExactlyOnceWith('b')
  expect(w.getComponent(CertTxtModal).props()).toMatchObject({ open: true, records: [record] })
  w.getComponent(CertTxtModal).vm.$emit('close')
  await flushPromises()
  expect(w.getComponent(CertTxtModal).props('open')).toBe(false)
  vi.mocked(fetchCertTxtValue).mockRejectedValueOnce(new ApiError('<b>no</b>'))
  await click(w, 'cert-records')
  await confirmOk()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('<b>no</b>')
  expect(w.getComponent(CertTxtModal).props('open')).toBe(false)
})

it('only the latest host records are shown', async () => {
  vi.mocked(fetchCertPage).mockResolvedValue(page([cert('a', { type: 2 }), cert('b', { type: 2 })]))
  const first = deferred<CertTxtRecord[]>()
  vi.mocked(fetchCertTxtValue).mockReturnValueOnce(first.promise)
  const w = await tab()
  await click(w, 'cert-records', 0)
  void vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
  await click(w, 'cert-records', 1)
  await confirmOk()
  first.resolve([{ ...record, domain: 'old' }])
  await flushPromises()
  expect(w.getComponent(CertTxtModal).props('records')).toEqual([record])
})

it('download opens url', async () => {
  const w = await tab()
  await click(w, 'cert-download', 1)
  expect(downloadCert).toHaveBeenCalledExactlyOnceWith('c')
  expect(Modal.confirm).not.toHaveBeenCalled()
})

it('autoRenew failure reverts', async () => {
  const sent = deferred()
  vi.mocked(setCertAutoRenew).mockReturnValueOnce(sent.promise)
  const w = await tab()
  await toggle(w, 0, false)
  expect(setCertAutoRenew).toHaveBeenCalledExactlyOnceWith('a', 0)
  expect(switches(w)[0].props()).toMatchObject({ checked: false, disabled: true })
  // 送出中不重複送
  await toggle(w, 0, true)
  expect(setCertAutoRenew).toHaveBeenCalledTimes(1)
  sent.reject(new ApiError('no'))
  await flushPromises()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('no')
  expect(switches(w)[0].props()).toMatchObject({ checked: true, disabled: false })
})

it('autoRenew success keeps value selection and list', async () => {
  const w = await tab()
  await check(w, 2)
  await toggle(w, 1, true)
  expect(setCertAutoRenew).toHaveBeenCalledExactlyOnceWith('b', 1)
  expect(switches(w)[1].props()).toMatchObject({ checked: true, disabled: false })
  expect(checked(w)).toEqual([false, false, true])
  expect(fetchCertPage).toHaveBeenCalledTimes(1)
  // 已存成開，再關失敗要回到「開」而不是列表讀到的舊值
  vi.mocked(setCertAutoRenew).mockRejectedValueOnce(new ApiError('no'))
  await toggle(w, 1, false)
  expect(switches(w)[1].props('checked')).toBe(true)
  // 重讀後以伺服器為準
  await click(w, 'cert-search')
  expect(switches(w)[1].props('checked')).toBe(false)
})

it('list read started before a toggle is saved is read again', async () => {
  const w = await tab()
  const read = deferred<Page<CertRow>>()
  const sent = deferred()
  vi.mocked(fetchCertPage).mockReturnValueOnce(read.promise)
    .mockResolvedValueOnce(page([cert('a', { autoRenew: 0 })]))
  vi.mocked(setCertAutoRenew).mockReturnValueOnce(sent.promise)
  await toggle(w, 0, false)
  await click(w, 'cert-search')
  sent.resolve()
  await flushPromises()
  read.resolve(page(rows()))
  await flushPromises()
  expect(fetchCertPage).toHaveBeenCalledTimes(3)
  expect(switches(w).map((s) => s.props('checked'))).toEqual([false])
})

it('list read during a toggle keeps the pending value', async () => {
  const sent = deferred()
  vi.mocked(setCertAutoRenew).mockReturnValueOnce(sent.promise)
  const w = await tab()
  await toggle(w, 0, false)
  await click(w, 'cert-search')
  expect(switches(w)[0].props()).toMatchObject({ checked: false, disabled: true })
  sent.resolve()
  await flushPromises()
  expect(switches(w)[0].props()).toMatchObject({ checked: false, disabled: false })
})

it('delete confirm', async () => {
  const w = await tab()
  await click(w, 'cert-del', 1)
  expect(confirmText()).toBe('commonStr.confirmDel')
  expect(deleteCerts).not.toHaveBeenCalled()
  vi.mocked(fetchCertPage).mockResolvedValue(page([rows()[0]]))
  await confirmOk()
  expect(deleteCerts).toHaveBeenCalledExactlyOnceWith(['b'])
  expect(rowsOf(w)).toHaveLength(1)
})

it('deleting the last row of a page goes back one page', async () => {
  vi.mocked(fetchCertPage).mockImplementation(async (q) => page([cert('a')], { count: 11, curr: q.curr, limit: 10 }))
  const w = await tab()
  await w.get('.ant-pagination-item-2').trigger('click')
  await flushPromises()
  await click(w, 'cert-del')
  await confirmOk()
  expect(fetchCertPage).toHaveBeenLastCalledWith({ curr: 1, limit: 10, keywords: '' })
})

it('stacked confirms act once', async () => {
  const w = await tab()
  for (const [name, fn] of [['cert-del', deleteCerts], ['cert-apply', applyCert], ['cert-records', fetchCertTxtValue]] as const) {
    vi.mocked(Modal.confirm).mockClear()
    await click(w, name)
    await click(w, name)
    await confirmOk(0)
    await confirmOk(1)
    expect(fn).toHaveBeenCalledTimes(1)
  }
})

it('delete failure keeps selection and list', async () => {
  vi.mocked(deleteCerts).mockRejectedValueOnce(new ApiError('<i>no</i>'))
  const w = await tab()
  await check(w, 0)
  await click(w, 'cert-del-many')
  await confirmOk()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('<i>no</i>')
  expect(checked(w)).toEqual([true, false, false])
  expect(fetchCertPage).toHaveBeenCalledTimes(1)
})

it('batch delete checks selection first', async () => {
  const w = await tab()
  await click(w, 'cert-del-many')
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
  await w.get('thead input[type=checkbox]').setValue(true)
  await click(w, 'cert-del-many')
  expect(confirmText()).toBe('commonStr.confirmDel')
  // 刪除成功但重讀失敗，也不能留著已刪的勾選
  vi.mocked(fetchCertPage).mockRejectedValueOnce(new ApiError('', 500))
  await confirmOk()
  expect(deleteCerts).toHaveBeenCalledExactlyOnceWith(['a', 'b', 'c'])
  expect(fetchCertPage).toHaveBeenCalledTimes(2)
  expect(checked(w)).toEqual([false, false, false])
})

it('changing the list clears the selection', async () => {
  const w = await tab()
  await check(w, 0)
  await click(w, 'cert-search')
  expect(checked(w)).toEqual([false, false, false])
})

it('clone confirm opens clone form', async () => {
  const w = await tab()
  await click(w, 'cert-clone', 1)
  expect(confirmText()).toBe('serverStr.confirmClone')
  expect(form(w).props('open')).toBe(false)
  await confirmOk()
  expect(form(w).props()).toMatchObject({ open: true, mode: 'clone', certId: 'b', readonly: false })
  form(w).vm.$emit('saved')
  form(w).vm.$emit('close')
  await flushPromises()
  expect(form(w).props('open')).toBe(false)
  expect(fetchCertPage).toHaveBeenCalledTimes(2)
})

const shown = (w: W) => (w.find('.dlg').exists() ? w.get<HTMLInputElement>('#cert-domain').element.value || 'add' : null)

it('late detail does not replace a newer form', async () => {
  const read = deferred<CertRow | null>()
  vi.mocked(fetchCertDetail).mockReturnValueOnce(read.promise)
  const w = await tab(true, true)
  await click(w, 'cert-edit', 0)
  expect(shown(w)).toBeNull()
  await click(w, 'cert-edit', 1)
  read.resolve(cert('a'))
  await flushPromises()
  expect(shown(w)).toBe('b.com')
})

it.each([
  ['cert-del', true], ['cert-apply', true], ['cert-clone', true], ['cert-records', true], ['cert-del-many', false],
] as const)('%s drops the pending edit when its confirm opens', async (name, opens) => {
  const read = deferred<CertRow | null>()
  vi.mocked(fetchCertDetail).mockReturnValueOnce(read.promise)
  const w = await tab(true, true)
  await click(w, 'cert-edit')
  await click(w, name)
  expect(Modal.confirm).toHaveBeenCalledTimes(opens ? 1 : 0)
  read.resolve(cert('a'))
  await flushPromises()
  // 沒有勾選時批量刪除不開確認框，讀取中的編輯照常
  expect(shown(w)).toBe(opens ? null : 'a.com')
})

it.each(['cert-del', 'cert-apply', 'cert-records'])('edit started while the %s confirm is open is dropped on confirm', async (name) => {
  const read = deferred<CertRow | null>()
  vi.mocked(fetchCertDetail).mockReturnValueOnce(read.promise)
  const w = await tab(true, true)
  await click(w, name)
  await click(w, 'cert-edit', 2)
  void vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
  read.resolve(cert('c'))
  await flushPromises()
  expect(w.find('#cert-domain').exists()).toBe(false)
})

it.each([['the deleted row', 0, null], ['another row', 1, 'b.com']] as const)('edit opened during delete: %s', async (_, row, left) => {
  for (const pending of [true, false]) {
    vi.mocked(Modal.confirm).mockClear()
    const sent = deferred()
    const read = deferred<CertRow | null>()
    vi.mocked(deleteCerts).mockReturnValueOnce(sent.promise)
    const w = await tab(true, true)
    await click(w, 'cert-del')
    void vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
    vi.mocked(fetchCertDetail).mockReturnValueOnce(read.promise)
    await click(w, 'cert-edit', row)
    if (!pending) read.resolve(cert(['a', 'b'][row]))
    await flushPromises()
    sent.resolve()
    await flushPromises()
    read.resolve(cert(['a', 'b'][row]))
    await flushPromises()
    expect(shown(w)).toBe(left)
  }
})

it('deleting the row while its save is sending leaves the form to the save', async () => {
  const sent = deferred()
  const save = deferred<CertRow>()
  vi.mocked(deleteCerts).mockReturnValueOnce(sent.promise)
  vi.mocked(saveCert).mockReturnValueOnce(save.promise)
  vi.mocked(fetchCertDetail).mockResolvedValue(cert('a', { type: 2 }))
  const w = await tab(true, true)
  await click(w, 'cert-del')
  void vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
  await click(w, 'cert-edit')
  await click(w, 'cert-submit')
  sent.resolve()
  await flushPromises()
  expect(shown(w)).toBe('a.com')
  save.reject(new ApiError('gone'))
  await flushPromises()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('gone')
  expect(shown(w)).toBe('a.com')
})

it('responses after unmount show nothing', async () => {
  for (const error of [undefined, new ApiError('late')]) {
    vi.mocked(Modal.confirm).mockClear()
    const apply = deferred()
    const renew = deferred()
    const records = deferred<CertTxtRecord[]>()
    vi.mocked(applyCert).mockReturnValueOnce(apply.promise)
    vi.mocked(setCertAutoRenew).mockReturnValueOnce(renew.promise)
    vi.mocked(fetchCertTxtValue).mockReturnValueOnce(records.promise)
    const w = await tab()
    await toggle(w, 0, false)
    await click(w, 'cert-records')
    void vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
    await click(w, 'cert-apply')
    await confirmOk()
    w.unmount()
    if (error) for (const d of [apply, renew, records]) d.reject(error)
    else { apply.resolve(); renew.resolve(); records.resolve([record]) }
    await flushPromises()
  }
  expect(Modal.error).not.toHaveBeenCalled()
  expect(message.error).not.toHaveBeenCalled()
  expect(fetchCertPage).toHaveBeenCalledTimes(2)
})
