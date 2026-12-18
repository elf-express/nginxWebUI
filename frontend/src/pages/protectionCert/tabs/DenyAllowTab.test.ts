import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { deleteDenyAllow, fetchDenyAllowDetail, saveDenyAllow } from '../api'
import DenyAllowModal from '../components/DenyAllowModal.vue'
import type { DenyAllowDetail, DenyAllowRow, DenyAllowType } from '../types'
import DenyAllowTab from './DenyAllowTab.vue'

vi.mock('../api', () => ({ deleteDenyAllow: vi.fn(), fetchDenyAllowDetail: vi.fn(), saveDenyAllow: vi.fn() }))
enableAutoUnmount(afterEach)

const rows = (): DenyAllowRow[] => [
  { id: '1', name: 'bl-a', ipCount: 2, lastFetchAtStr: '2026-12-18 03:00' },
  { id: '2', name: '<b>bl-b</b>', ipCount: 0 },
]
const detail = (id = '1'): DenyAllowDetail => ({
  id, name: `n${id}`, ip: '1.1.1.1\n2.2.2.2', sourceUrl: null, fetchTime: null, type: 'deny',
})

beforeEach(() => {
  setMessages({})
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const fn of [deleteDenyAllow, saveDenyAllow]) vi.mocked(fn).mockReset().mockResolvedValue()
  vi.mocked(fetchDenyAllowDetail).mockReset().mockImplementation(async (id) => detail(id))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const AModal = { props: ['open', 'title'], template: '<div v-if="open" class="dlg"><h3>{{ title }}</h3><slot /><footer><slot name="footer" /></footer></div>' }
function tab(props: Partial<{ type: DenyAllowType; rows: DenyAllowRow[]; superAdmin: boolean }> = {}) {
  return mount(DenyAllowTab, { props: { type: 'deny', rows: rows(), superAdmin: true, ...props }, global: { stubs: { AModal } } })
}
type W = ReturnType<typeof tab>
const actions = (w: W, name: string) => w.findAll(`button[data-action="${name}"]`)
const click = async (w: W, name: string, index = 0) => {
  await actions(w, name)[index].trigger('click')
  await flushPromises()
}
const cells = (w: W, row: number) => w.findAll('tbody tr.ant-table-row')[row].findAll('td').map((td) => td.text())
const confirmOk = async (index = -1) => {
  await vi.mocked(Modal.confirm).mock.calls.at(index)![0].onOk!()
  await flushPromises()
}

it('toolbar note and columns', async () => {
  const w = tab()
  expect(actions(w, 'da-add')[0].text()).toBe('commonStr.add')
  expect(actions(w, 'da-del-many')[0].text()).toBe('commonStr.delAll')
  expect(w.text()).toContain('denyAllowStr.globalNote')
  expect(w.findAll('thead th').map((th) => th.text())).toEqual([
    '', 'denyAllowStr.name', 'denyAllowStr.ipCount', 'denyAllowStr.lastFetchAt', 'denyAllowStr.scope', 'commonStr.operation',
  ])
  expect(w.get('thead input[type=checkbox]').attributes('aria-label')).toBe('remoteStr.selectAll')
  expect(w.findAll('tbody input[type=checkbox]').map((b) => b.attributes('aria-label'))).toEqual(['bl-a', '<b>bl-b</b>'])
  expect(cells(w, 0)).toEqual(['', 'bl-a', '2', '2026-12-18 03:00', 'denyAllowStr.globalScope', 'commonStr.editcommonStr.del'])
  await click(w, 'da-add')
  expect(w.get('h3').text()).toBe('commonStr.add')
  expect(w.getComponent(DenyAllowModal).props()).toMatchObject({ open: true, type: 'deny', detail: null, superAdmin: true })
})

it('never fetched and global scope', () => {
  const w = tab({ type: 'allow' })
  expect(cells(w, 1)).toEqual(['', '<b>bl-b</b>', '0', 'denyAllowStr.neverFetched', 'denyAllowStr.globalScope', 'commonStr.editcommonStr.del'])
  expect(w.findAll('.ant-tag-green')).toHaveLength(2)
  expect(w.find('td b').exists()).toBe(false)
})

it('empty shows noData', () => {
  expect(tab({ rows: [] }).get('tbody').text()).toContain('commonStr.noData')
})

it('edit loads detail and saved closes and reloads', async () => {
  const w = tab()
  await click(w, 'da-edit', 1)
  expect(fetchDenyAllowDetail).toHaveBeenCalledExactlyOnceWith('2')
  expect(w.get('h3').text()).toBe('commonStr.edit')
  expect(w.getComponent(DenyAllowModal).props('detail')).toEqual(detail('2'))
  w.getComponent(DenyAllowModal).vm.$emit('saved')
  await flushPromises()
  expect(w.find('.dlg').exists()).toBe(false)
  expect(w.emitted('reload-page-data')).toEqual([[]])
})

it('delete confirms then reloads page data', async () => {
  const w = tab()
  await w.findAll('tbody input[type=checkbox]')[0].setValue(true)
  await click(w, 'da-del')
  expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({ content: 'commonStr.confirmDel' }))
  expect(deleteDenyAllow).not.toHaveBeenCalled()
  await confirmOk()
  expect(deleteDenyAllow).toHaveBeenCalledExactlyOnceWith(['1'])
  expect(w.emitted('reload-page-data')).toEqual([[]])
  expect(w.findAll<HTMLInputElement>('tbody input[type=checkbox]').map((b) => b.element.checked)).toEqual([false, false])
})

it('batch delete unselected warns without confirm', async () => {
  const w = tab()
  await click(w, 'da-del-many')
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
  expect(deleteDenyAllow).not.toHaveBeenCalled()
})

it('batch delete joins ids', async () => {
  const w = tab()
  await w.get('thead input[type=checkbox]').setValue(true)
  await click(w, 'da-del-many')
  expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({ content: 'commonStr.confirmDel' }))
  await confirmOk()
  // 逗號串接由 api.test.ts 的 deleteDenyAllow joins ids 驗
  expect(deleteDenyAllow).toHaveBeenCalledExactlyOnceWith(['1', '2'])
  expect(w.emitted('reload-page-data')).toEqual([[]])
  await click(w, 'da-del-many')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
})

it('delete failure keeps selection and shows msg', async () => {
  vi.mocked(deleteDenyAllow).mockRejectedValue(new ApiError('<i>no</i>'))
  const w = tab()
  await w.findAll('tbody input[type=checkbox]')[1].setValue(true)
  await click(w, 'da-del-many')
  await confirmOk()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('<i>no</i>')
  expect(w.emitted('reload-page-data')).toBeUndefined()
  expect(w.findAll<HTMLInputElement>('tbody input[type=checkbox]')[1].element.checked).toBe(true)
})

const checked = (w: W) => w.findAll<HTMLInputElement>('tbody input[type=checkbox]').map((b) => b.element.checked)

it('stacked single delete confirms send once', async () => {
  const w = tab()
  await click(w, 'da-del')
  await click(w, 'da-del')
  expect(Modal.confirm).toHaveBeenCalledTimes(2)
  await confirmOk(0)
  await confirmOk(1)
  expect(deleteDenyAllow).toHaveBeenCalledExactlyOnceWith(['1'])
  expect(w.emitted('reload-page-data')).toEqual([[]])
})

it('stacked batch delete confirms send once and keep newly checked rows', async () => {
  const w = tab()
  await w.findAll('tbody input[type=checkbox]')[0].setValue(true)
  await click(w, 'da-del-many')
  await click(w, 'da-del-many')
  expect(Modal.confirm).toHaveBeenCalledTimes(2)
  await confirmOk(0)
  expect(checked(w)).toEqual([false, false])
  await w.findAll('tbody input[type=checkbox]')[1].setValue(true)
  await confirmOk(1)
  expect(deleteDenyAllow).toHaveBeenCalledExactlyOnceWith(['1'])
  expect(checked(w)).toEqual([false, true])
  expect(w.emitted('reload-page-data')).toEqual([[]])
})

it.each(['da-del', 'da-del-many'])('%s second confirm still works after the first is cancelled', async (name) => {
  const w = tab()
  await w.findAll('tbody input[type=checkbox]')[0].setValue(true)
  await click(w, name)
  await click(w, name)
  // 取消第一框＝不呼叫它的 onOk
  await confirmOk(1)
  expect(deleteDenyAllow).toHaveBeenCalledExactlyOnceWith(['1'])
})

it.each(['da-del', 'da-del-many'])('%s can delete again after failure and after success', async (name) => {
  vi.mocked(deleteDenyAllow).mockRejectedValueOnce(new ApiError('no'))
  const w = tab()
  for (const times of [1, 2, 3]) {
    await w.findAll('tbody input[type=checkbox]')[0].setValue(true)
    await click(w, name)
    await confirmOk()
    expect(deleteDenyAllow).toHaveBeenCalledTimes(times)
  }
  expect(message.error).toHaveBeenCalledExactlyOnceWith('no')
  expect(w.emitted('reload-page-data')).toEqual([[], []])
})

it('detail failure shows errorInfo and reload', async () => {
  vi.mocked(fetchDenyAllowDetail).mockRejectedValueOnce(new ApiError('', 500)).mockResolvedValueOnce(undefined as never)
  const w = tab()
  await click(w, 'da-edit')
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  expect(actions(w, 'da-reload')[0].text()).toBe('spaStr.reload')
  expect(w.find('.dlg').exists()).toBe(false)
  // 遠端舊版節點找不到時回 success:true、沒有 obj，也要當失敗，不能開成「新增」
  await click(w, 'da-reload')
  expect(w.find('.ant-alert-error').exists()).toBe(true)
  expect(w.find('.dlg').exists()).toBe(false)
  await click(w, 'da-reload')
  expect(fetchDenyAllowDetail).toHaveBeenCalledTimes(3)
  expect(fetchDenyAllowDetail).toHaveBeenLastCalledWith('1')
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(w.get('h3').text()).toBe('commonStr.edit')
})

it('late detail does not replace a newer dialog', async () => {
  let done!: (d: DenyAllowDetail) => void
  let fail!: (e: Error) => void
  vi.mocked(fetchDenyAllowDetail)
    .mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
    .mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  const w = tab()
  await click(w, 'da-edit', 0)
  await click(w, 'da-edit', 1)
  await click(w, 'da-add')
  done(detail('1'))
  fail(new ApiError('', 500))
  await flushPromises()
  expect(w.get('h3').text()).toBe('commonStr.add')
  expect(w.find('.ant-alert-error').exists()).toBe(false)
})

it.each(['da-del', 'da-del-many'].flatMap((name) => ['detail', 'no obj', 'failure'].map((late) => [name, late])))(
  'late detail is ignored after %s is confirmed: %s', async (name, late) => {
    let done!: (d: DenyAllowDetail) => void
    let fail!: (e: Error) => void
    vi.mocked(fetchDenyAllowDetail).mockReturnValueOnce(new Promise((resolve, reject) => { done = resolve; fail = reject }))
    const w = tab()
    await w.findAll('tbody input[type=checkbox]')[0].setValue(true)
    // 確認框開著時才點別列的編輯：開確認框時的作廢管不到，要靠確認那一刻
    await click(w, name)
    await click(w, 'da-edit', 1)
    await confirmOk()
    expect(deleteDenyAllow).toHaveBeenCalledExactlyOnceWith(['1'])
    if (late === 'failure') fail(new ApiError('', 500))
    else done(late === 'detail' ? detail('2') : undefined as never)
    await flushPromises()
    expect(w.find('.dlg').exists()).toBe(false)
    expect(w.find('.ant-alert-error').exists()).toBe(false)
  },
)

it('late detail is ignored while the delete is still sending', async () => {
  let done!: (d: DenyAllowDetail) => void
  vi.mocked(fetchDenyAllowDetail).mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
  vi.mocked(deleteDenyAllow).mockReturnValueOnce(new Promise(() => {}))
  const w = tab()
  await click(w, 'da-del')
  await click(w, 'da-edit')
  void vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
  done(detail('1'))
  await flushPromises()
  expect(w.find('.dlg').exists()).toBe(false)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
/** 按刪除並確認，停在送出中；batch 用批量刪第一列 */
async function sendDelete(w: W, batch = false) {
  const sent = deferred<void>()
  vi.mocked(deleteDenyAllow).mockReturnValueOnce(sent.promise)
  if (batch) await w.findAll('tbody input[type=checkbox]')[0].setValue(true)
  await click(w, batch ? 'da-del-many' : 'da-del')
  void vi.mocked(Modal.confirm).mock.calls.at(-1)![0].onOk!()
  await flushPromises()
  expect(deleteDenyAllow).toHaveBeenLastCalledWith(['1'])
  return sent
}
const shown = (w: W) => (w.find('.dlg').exists() ? w.getComponent(DenyAllowModal).props('detail')?.id ?? 'add' : null)

it.each(['da-del', 'da-del-many'].flatMap((name) => ['detail', 'no obj', 'failure'].map((late) => [name, late])))(
  '%s drops the pending edit when the confirm opens: %s', async (name, late) => {
    const read = deferred<DenyAllowDetail>()
    vi.mocked(fetchDenyAllowDetail).mockReturnValueOnce(read.promise)
    const w = tab()
    await w.findAll('tbody input[type=checkbox]')[0].setValue(true)
    await click(w, 'da-edit')
    await click(w, name)
    expect(Modal.confirm).toHaveBeenCalledTimes(1)
    if (late === 'failure') read.reject(new ApiError('late'))
    else read.resolve(late === 'detail' ? detail('1') : undefined as never)
    await flushPromises()
    expect(shown(w)).toBeNull()
    expect(w.find('.ant-alert-error').exists()).toBe(false)
    expect(message.error).not.toHaveBeenCalled()
    // 取消＝不呼叫 onOk；之後同一列、別列的編輯都照常開窗
    for (const [row, id] of [[0, '1'], [1, '2']] as const) {
      await click(w, 'da-edit', row)
      expect(shown(w)).toBe(id)
      await click(w, 'da-close')
      expect(shown(w)).toBeNull()
    }
    expect(deleteDenyAllow).not.toHaveBeenCalled()
  },
)

it('batch delete without selection keeps the pending edit', async () => {
  const read = deferred<DenyAllowDetail>()
  vi.mocked(fetchDenyAllowDetail).mockReturnValueOnce(read.promise)
  const w = tab()
  await click(w, 'da-edit')
  await click(w, 'da-del-many')
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
  read.resolve(detail('1'))
  await flushPromises()
  expect(shown(w)).toBe('1')
})

it.each(['da-del', 'da-del-many'])('%s success clears the detail failure of the deleted row', async (name) => {
  vi.mocked(fetchDenyAllowDetail).mockRejectedValueOnce(new ApiError('', 500))
  const w = tab()
  await click(w, 'da-edit')
  expect(w.find('.ant-alert-error').exists()).toBe(true)
  const sent = await sendDelete(w, name === 'da-del-many')
  expect(w.find('.ant-alert-error').exists()).toBe(true)
  sent.resolve()
  await flushPromises()
  expect(w.find('.ant-alert-error').exists()).toBe(false)
})

it.each([['deleting another row', 1, true], ['a failed delete', 0, false]])('detail failure stays after %s', async (_, row, ok) => {
  vi.mocked(fetchDenyAllowDetail).mockRejectedValueOnce(new ApiError('', 500))
  const w = tab()
  await click(w, 'da-edit', row)
  const sent = await sendDelete(w)
  if (ok) sent.resolve()
  else sent.reject(new ApiError('no'))
  await flushPromises()
  expect(w.find('.ant-alert-error').exists()).toBe(true)
})

it.each([false, true].flatMap((batch) => ['detail', 'failure'].map((late) => [batch, late] as const)))(
  'edit of the row being deleted is dropped once deleted batch=%s: %s', async (batch, late) => {
    const w = tab()
    const sent = await sendDelete(w, batch)
    const read = deferred<DenyAllowDetail>()
    vi.mocked(fetchDenyAllowDetail).mockReturnValueOnce(read.promise)
    await click(w, 'da-edit')
    sent.resolve()
    await flushPromises()
    if (late === 'failure') read.reject(new ApiError('', 500))
    else read.resolve(detail('1'))
    await flushPromises()
    expect(shown(w)).toBeNull()
    expect(w.find('.ant-alert-error').exists()).toBe(false)
  },
)

it.each([['another row', 1, true, '2'], ['the same row but the delete fails', 0, false, '1']] as const)(
  'edit during delete still opens for %s', async (_, row, ok, id) => {
    const w = tab()
    const sent = await sendDelete(w)
    const read = deferred<DenyAllowDetail>()
    vi.mocked(fetchDenyAllowDetail).mockReturnValueOnce(read.promise)
    await click(w, 'da-edit', row)
    if (ok) sent.resolve()
    else sent.reject(new ApiError('no'))
    await flushPromises()
    read.resolve(detail(id))
    await flushPromises()
    expect(shown(w)).toBe(id)
  },
)

it.each([
  ['closes the deleted row', 'da-edit', 0, true, null],
  ['keeps another row', 'da-edit', 1, true, '2'],
  ['keeps add', 'da-add', 0, true, 'add'],
  ['keeps the row when the delete fails', 'da-edit', 0, false, '1'],
] as const)('open dialog after delete: %s', async (_, open, row, ok, id) => {
  for (const batch of [false, true]) {
    const w = tab()
    await click(w, open, row)
    const sent = await sendDelete(w, batch)
    expect(shown(w)).not.toBeNull()
    if (ok) sent.resolve()
    else sent.reject(new ApiError('no'))
    await flushPromises()
    expect(shown(w)).toBe(id)
  }
})

it.each([true, false])('deleting the row while its save is sending leaves the dialog to the save, saved=%s', async (saved) => {
  const save = deferred<void>()
  vi.mocked(saveDenyAllow).mockReturnValueOnce(save.promise)
  const w = tab()
  await click(w, 'da-edit')
  await click(w, 'da-submit')
  expect(saveDenyAllow).toHaveBeenCalledTimes(1)
  const sent = await sendDelete(w)
  sent.resolve()
  await flushPromises()
  expect(shown(w)).toBe('1')
  expect(w.emitted('reload-page-data')).toHaveLength(1)
  if (saved) save.resolve()
  else save.reject(new ApiError('bad'))
  await flushPromises()
  expect(shown(w)).toBe(saved ? null : '1')
  expect(w.emitted('reload-page-data')).toHaveLength(saved ? 2 : 1)
  expect(vi.mocked(message.error).mock.calls).toEqual(saved ? [] : [['bad']])
  expect(actions(w, 'da-submit').map((b) => b.attributes('disabled'))).toEqual(saved ? [] : [undefined])
})

it.each(['da-del', 'da-del-many'])('%s only unchecks deleted rows', async (name) => {
  let sent!: () => void
  vi.mocked(deleteDenyAllow).mockReturnValueOnce(new Promise((resolve) => { sent = resolve }))
  const w = tab()
  await w.findAll('tbody input[type=checkbox]')[0].setValue(true)
  await click(w, name)
  const sending = vi.mocked(Modal.confirm).mock.calls[0][0].onOk!()
  // 送出期間新勾的列
  await w.findAll('tbody input[type=checkbox]')[1].setValue(true)
  sent()
  await sending
  await flushPromises()
  expect(deleteDenyAllow).toHaveBeenCalledExactlyOnceWith(['1'])
  expect(checked(w)).toEqual([false, true])
})

it('limited hides add delete and checkboxes keeps edit', async () => {
  const w = tab({ superAdmin: false })
  for (const name of ['da-add', 'da-del-many', 'da-del']) expect(actions(w, name)).toHaveLength(0)
  expect(w.find('input[type=checkbox]').exists()).toBe(false)
  expect(w.findAll('thead th')).toHaveLength(5)
  expect(w.text()).toContain('denyAllowStr.globalNote')
  expect(actions(w, 'da-edit')).toHaveLength(2)
  await click(w, 'da-edit')
  expect(w.getComponent(DenyAllowModal).props('superAdmin')).toBe(false)
  expect(w.findAll('.dlg footer button').map((b) => b.text())).toEqual(['commonStr.close'])
  await w.get('.dlg footer button').trigger('click')
  expect(w.find('.dlg').exists()).toBe(false)
})
