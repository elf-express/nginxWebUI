import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal, Table, type TablePaginationConfig } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import DiffModal from '../../shared/components/DiffModal.vue'
import PagedTable from '../../shared/components/PagedTable.vue'
import BackupDialog from './BackupDialog.vue'
import * as api from './api'

vi.mock('./api')
enableAutoUnmount(afterEach)
const row = { id: 'one', time: 'today', content: 'new' }
const pre = { id: 'two', time: 'yesterday', content: 'old' }
const beforeAction = vi.fn(async () => {})
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (el: Element) => style(el))
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.mocked(api.fetchBakPage).mockResolvedValue({ curr: 1, limit: 10, count: 12, records: [row] })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function show(canWrite = true) {
  const w = mount(BackupDialog, {
    props: { open: false, beforeAction, canWrite },
    global: { stubs: {
      AModal: { props: ['open', 'title'], template: '<div v-if="open">{{ title }}<slot /></div>' },
      PreviewModal: true, DiffModal: true,
    } },
  })
  await w.setProps({ open: true })
  await flushPromises()
  return w
}
function act(w: Awaited<ReturnType<typeof show>>, action: string) {
  return w.get('[data-action=bak-' + action + ']').trigger('click')
}
async function confirm(key: string) {
  const args = vi.mocked(Modal.confirm).mock.lastCall![0]
  expect(args.content).toBe(key)
  expect(args.okButtonProps?.danger).toBe(true)
  await args.onOk!()
  await flushPromises()
}
it('title clear button and columns', async () => {
  const w = await show()
  expect(w.text()).toContain('bakStr.bakFile')
  expect(w.get('[data-action=bak-clear]').text()).toBe('bakStr.clear')
  expect(w.findAll('th').map(el => el.text())).toEqual(['commonStr.createTime', 'commonStr.operation'])
  expect(w.findAll('[data-row-id=one]')).toHaveLength(4)
})
it('table body scrolls inside the viewport so the pagination stays visible', async () => {
  const w = await show()
  expect(w.getComponent(PagedTable).props('scroll')).toStrictEqual({ y: 'calc(100vh - 360px)' })
})
it('opening reloads page one', async () => {
  const w = await show()
  expect(api.fetchBakPage).toHaveBeenCalledExactlyOnceWith({ curr: 1 })
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  expect(api.fetchBakPage).toHaveBeenLastCalledWith({ curr: 1, limit: 10 })
})
it('paging changes page and size', async () => {
  const w = await show()
  const pagination = w.getComponent(Table).props('pagination') as TablePaginationConfig
  pagination.onChange!(2, 20)
  await flushPromises()
  expect(api.fetchBakPage).toHaveBeenLastCalledWith({ curr: 2, limit: 20 })
})
it('load failure shows errorInfo and reload', async () => {
  vi.mocked(api.fetchBakPage).mockRejectedValueOnce(Error())
  const w = await show()
  expect(w.text()).toContain('commonStr.errorInfo')
  await act(w, 'reload')
  await flushPromises()
  expect(w.find('[data-action=bak-content]').exists()).toBe(true)
})
it.each(['new', ''])('content opens preview with text (%s)', async content => {
  vi.mocked(api.fetchBakContent).mockResolvedValue({ ...row, content })
  const w = await show()
  await act(w, 'content')
  await flushPromises()
  expect(api.fetchBakContent).toHaveBeenCalledWith(row.id)
  expect(w.getComponent(PreviewModal).props()).toMatchObject({ open: true, text: content })
})
it.each(['missing', 'network'])('content %s shows errorInfo without modal', async problem => {
  if (problem === 'network') vi.mocked(api.fetchBakContent).mockRejectedValue(Error())
  else vi.mocked(api.fetchBakContent).mockResolvedValue(undefined)
  const w = await show()
  await act(w, 'content')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  expect(w.findComponent(PreviewModal).exists() && w.getComponent(PreviewModal).props('open')).toBe(false)
})
it('compare passes times as titles', async () => {
  vi.mocked(api.fetchBakCompare).mockResolvedValue({ pre, bak: row })
  const w = await show()
  await act(w, 'compare')
  await flushPromises()
  expect(w.getComponent(DiffModal).props()).toMatchObject({ open: true, title: 'bakStr.compare', before: 'old', after: 'new', baseTextName: 'yesterday', newTextName: 'today', sideBySide: true })
})
it('oldest compare shows backend msg without diff', async () => {
  vi.mocked(api.fetchBakCompare).mockRejectedValue(new ApiError('oldest'))
  const w = await show()
  await act(w, 'compare')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('oldest')
  expect(w.findComponent(DiffModal).exists() && w.getComponent(DiffModal).props('open')).toBe(false)
})
it('restore confirms then flushes then restores', async () => {
  const w = await show()
  let finish!: () => void
  beforeAction.mockImplementationOnce(() => new Promise(done => { finish = done }))
  await act(w, 'restore')
  expect(api.restoreBak).not.toHaveBeenCalled()
  const done = confirm('bakStr.restoreNotice')
  expect(api.restoreBak).not.toHaveBeenCalled()
  finish()
  await done
  expect(api.restoreBak).toHaveBeenCalledWith(row.id)
})
it('restore success shows operationSuccess reloads and emits restored', async () => {
  const w = await show()
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(message.success).toHaveBeenCalledWith('bakStr.operationSuccess')
  expect(message.warning).not.toHaveBeenCalled()
  expect(api.fetchBakPage).toHaveBeenCalledTimes(2)
  expect(w.emitted('restored')).toHaveLength(1)
  expect(w.emitted('close')).toBeUndefined()
})
it('restore skipped check shows a separate warning', async () => {
  vi.mocked(api.restoreBak).mockResolvedValue('skip text')
  const w = await show()
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(message.success).toHaveBeenCalledWith('bakStr.operationSuccess')
  expect(message.warning).toHaveBeenCalledOnce()
  expect(message.warning).toHaveBeenCalledWith('skip text')
  expect(w.emitted('restored')).toHaveLength(1)
})
// Ruling: 失敗訊息的位置依 Spec D 節「呈現」由 toast 改到對話框內（toast 會把 <br> 當字面印出）。
it('restore refused shows backend msg', async () => {
  vi.mocked(api.restoreBak).mockRejectedValue(new ApiError('unsupported'))
  const w = await show()
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(w.get('[data-role=bak-restore-error]').text()).toContain('unsupported')
  expect(message.error).not.toHaveBeenCalled()
  expect(w.emitted('restored')).toBeUndefined()
})
it('restore check failure shows each line as text', async () => {
  vi.mocked(api.restoreBak).mockRejectedValue(new ApiError('head<br>nginx: [emerg] &lt;b&gt;bad&lt;/b&gt;'))
  const w = await show()
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  const box = w.get('[data-role=bak-restore-error]')
  expect(box.findAll('.command-output > div').map(el => el.text())).toEqual(['head', 'nginx: [emerg] <b>bad</b>'])
  expect(box.find('b').exists()).toBe(false)
  expect(box.text()).not.toContain('<br>')
  expect(box.text()).not.toContain('&lt;')
})
it('restore failure after closing the dialog is still shown', async () => {
  let fail!: (reason: unknown) => void
  vi.mocked(api.restoreBak).mockReturnValue(new Promise((_, reject) => { fail = reject }))
  const w = await show()
  await act(w, 'restore')
  const pending = vi.mocked(Modal.confirm).mock.lastCall![0].onOk!()
  await flushPromises()
  await w.setProps({ open: false })
  fail(new ApiError('head<br>nginx: [emerg] &lt;b&gt;bad&lt;/b&gt;'))
  await pending
  await flushPromises()
  expect(message.error).toHaveBeenCalledOnce()
  const arg = vi.mocked(message.error).mock.calls[0][0] as { content: unknown; duration: number } | unknown
  const content = (arg as { content?: unknown }).content ?? arg
  const shown = mount({ render: () => content as never })
  expect(shown.findAll('.command-output > div').map(el => el.text())).toEqual(['head', 'nginx: [emerg] <b>bad</b>'])
  expect(shown.find('b').exists()).toBe(false)
  await w.setProps({ open: true })
  await flushPromises()
  expect(w.find('[data-role=bak-restore-error]').exists()).toBe(false)
})
it('restore failure after reopening goes to the dialog', async () => {
  let fail!: (reason: unknown) => void
  vi.mocked(api.restoreBak).mockReturnValue(new Promise((_, reject) => { fail = reject }))
  const w = await show()
  await act(w, 'restore')
  const pending = vi.mocked(Modal.confirm).mock.lastCall![0].onOk!()
  await flushPromises()
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  await flushPromises()
  fail(new ApiError('late'))
  await pending
  await flushPromises()
  expect(w.get('[data-role=bak-restore-error]').text()).toContain('late')
  expect(message.error).not.toHaveBeenCalled()
})
it('next restore and reopening clear the error', async () => {
  vi.mocked(api.restoreBak).mockRejectedValueOnce(new ApiError('first'))
  const w = await show()
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(w.find('[data-role=bak-restore-error]').exists()).toBe(true)
  vi.mocked(api.restoreBak).mockResolvedValueOnce(undefined)
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(w.find('[data-role=bak-restore-error]').exists()).toBe(false)
  vi.mocked(api.restoreBak).mockRejectedValueOnce(new ApiError('second'))
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(w.find('[data-role=bak-restore-error]').exists()).toBe(true)
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  await flushPromises()
  expect(w.find('[data-role=bak-restore-error]').exists()).toBe(false)
})
it('a new restore clears the previous error before beforeAction and canRestore', async () => {
  vi.mocked(api.restoreBak).mockRejectedValueOnce(new ApiError('first'))
  const w = await show()
  let saved = true
  await w.setProps({ canRestore: () => saved })
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(w.find('[data-role=bak-restore-error]').exists()).toBe(true)
  await act(w, 'restore')
  beforeAction.mockImplementationOnce(async () => { saved = false })
  await confirm('bakStr.restoreNotice')
  expect(w.find('[data-role=bak-restore-error]').exists()).toBe(false)
  expect(message.error).toHaveBeenCalledWith('confStr.nginxPathInvalid')
})
it('restore network error still uses notifyError', async () => {
  vi.mocked(api.restoreBak).mockRejectedValue(new TypeError())
  const w = await show()
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(message.error).toHaveBeenCalledOnce()
  expect(w.find('[data-role=bak-restore-error]').exists()).toBe(false)
})
it.each([['del', 'commonStr.confirmDel'], ['clear', 'bakStr.clearNotice']])('%s confirm removes rows', async (action, key) => {
  const w = await show()
  vi.mocked(api.fetchBakPage).mockResolvedValue({ curr: 1, limit: 10, count: 0, records: [] })
  await act(w, action)
  await confirm(key)
  if (action === 'del') expect(api.removeBak).toHaveBeenCalledWith(row.id)
  else expect(api.clearBaks).toHaveBeenCalledOnce()
  expect(w.find('[data-row-id=one]').exists()).toBe(false)
})
it.each(['restore', 'del', 'clear'])('cancel sends nothing (%s)', async action => {
  const w = await show()
  await act(w, action)
  expect(Modal.confirm).toHaveBeenCalledOnce()
  expect(api.restoreBak).not.toHaveBeenCalled()
  expect(api.removeBak).not.toHaveBeenCalled()
  expect(api.clearBaks).not.toHaveBeenCalled()
})

it('rechecks the saved path after confirmation and flush, and keeps other actions available', async () => {
  const w = await show()
  let saved = true
  await w.setProps({ canRestore: () => saved })
  await act(w, 'restore')
  beforeAction.mockImplementationOnce(async () => { saved = false })
  await confirm('bakStr.restoreNotice')
  expect(api.restoreBak).not.toHaveBeenCalled()
  expect(w.emitted('restored')).toBeUndefined()
  await act(w, 'content')
  expect(api.fetchBakContent).toHaveBeenCalledWith(row.id)
  saved = true
  await w.setProps({ canRestore: () => saved })
  await act(w, 'restore')
  await confirm('bakStr.restoreNotice')
  expect(api.restoreBak).toHaveBeenCalledWith(row.id)
})

it('read only keeps content and compare only', async () => {
  vi.mocked(api.fetchBakPage).mockResolvedValue({ curr: 1, limit: 10, count: 2, records: [row, pre] })
  const w = await show(false)
  expect(w.find('[data-action=bak-clear]').exists()).toBe(false)
  for (const id of ['one', 'two']) {
    expect(w.findAll('[data-row-id=' + id + ']').map(el => el.attributes('data-action'))).toEqual(['bak-content', 'bak-compare'])
  }
})
