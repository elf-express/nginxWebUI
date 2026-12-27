import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { deleteAsnRules, fetchAsnRules, saveAsnRule, setAsnRuleEnable } from '../api'
import type { AsnRuleRow } from '../types'
import AsnLegacyRules from './AsnLegacyRules.vue'
import AsnRuleModal from './AsnRuleModal.vue'

vi.mock('../api', () => ({ deleteAsnRules: vi.fn(), fetchAsnRules: vi.fn(), saveAsnRule: vi.fn(), setAsnRuleEnable: vi.fn() }))
enableAutoUnmount(afterEach)

const rows = (first = true) => [
  { id: 'r1', asn: '13335', orgName: '<b>o</b>', enable: first },
  { id: 'r2', asn: '64500' },
] as AsnRuleRow[]
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

beforeEach(() => {
  setMessages({})
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  for (const kind of ['warning', 'error'] as const) vi.spyOn(message, kind).mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(fetchAsnRules).mockReset().mockImplementation(async () => rows())
  for (const fn of [deleteAsnRules, saveAsnRule, setAsnRuleEnable]) vi.mocked(fn).mockReset().mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const AModal = {
  props: ['open', 'title'], emits: ['cancel'],
  template: '<div v-if="open" class="dlg"><h3>{{ title }}</h3><button class="x" @click="$emit(\'cancel\')" /><slot /><footer><slot name="footer" /></footer></div>',
}
async function legacy(superAdmin = true) {
  const w = mount(AsnLegacyRules, { props: { superAdmin }, global: { stubs: { AModal } } })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof legacy>>
const buttons = (w: W, name: string) => w.findAll<HTMLButtonElement>(`[data-action=${name}]`).map((b) => b.element)
async function click(w: W, name: string, index = 0) {
  buttons(w, name)[index].click()
  await flushPromises()
}
const switches = (w: W) => w.findAll<HTMLButtonElement>('button[role=switch]')
const on = (w: W) => switches(w).map((s) => s.attributes('aria-checked'))
const boxes = (w: W) => w.findAll<HTMLInputElement>('tbody input[type=checkbox]')
const cells = (w: W, index: number) => w.findAll('tbody tr.ant-table-row')[index].findAll('td').map((td) => td.text())
const confirmOk = async (index = -1) => {
  await vi.mocked(Modal.confirm).mock.calls.at(index)![0].onOk!()
  await flushPromises()
}
const inputs = (w: W) => w.findAll<HTMLInputElement>('.dlg input')

// 回應沒有 obj 時也當成空的
const EMPTY_LISTS = [[], undefined as never]

it('empty list shows add to a super admin', async () => {
  for (const list of EMPTY_LISTS) {
    vi.mocked(fetchAsnRules).mockResolvedValueOnce(list)
    const w = await legacy()
    expect(w.find('details').exists()).toBe(true)
    expect(buttons(w, 'asn-rule-add').map((b) => b.textContent)).toEqual(['commonStr.add'])
    expect(w.findAll('tbody tr.ant-table-row')).toHaveLength(0)
    expect(w.find('.ant-alert').exists()).toBe(false)
  }
})

it('empty list hides the section from a limited account', async () => {
  for (const list of EMPTY_LISTS) {
    vi.mocked(fetchAsnRules).mockResolvedValueOnce(list)
    const w = await legacy(false)
    expect(w.find('details').exists()).toBe(false)
    expect(w.find('.ant-alert').exists()).toBe(false)
  }
})

it('details with toolbar and columns', async () => {
  const w = await legacy()
  expect(w.get('details > summary').text()).toBe('asnStr.legacyTitle')
  expect([buttons(w, 'asn-rule-add')[0].textContent, buttons(w, 'asn-rule-del-many')[0].textContent]).toEqual(['commonStr.add', 'commonStr.delAll'])
  expect(w.findAll('thead th').map((th) => th.text())).toEqual(['', 'asnStr.asn', 'asnStr.orgName', 'asnStr.enable', 'commonStr.operation'])
  expect(w.get('thead input[type=checkbox]').attributes('aria-label')).toBe('remoteStr.selectAll')
  expect(boxes(w).map((b) => b.attributes('aria-label'))).toEqual(['13335', '64500'])
  expect(switches(w).map((s) => s.attributes('aria-label'))).toEqual(['asnStr.enable 13335', 'asnStr.enable 64500'])
  expect(on(w)).toEqual(['true', 'false'])
  expect(cells(w, 0)).toEqual(['', '13335', '<b>o</b>', '', 'commonStr.editcommonStr.del'])
  expect(w.find('td b').exists()).toBe(false)
  await click(w, 'asn-rule-add')
  expect(w.get('.dlg h3').text()).toBe('asnStr.addTitle')
  expect(w.getComponent(AsnRuleModal).props()).toMatchObject({ open: true, rule: null, readonly: false })
})

it('edit title and invalid asn', async () => {
  const w = await legacy()
  await click(w, 'asn-rule-edit')
  expect(w.get('.dlg h3').text()).toBe('asnStr.editTitle')
  expect(inputs(w).map((i) => i.element.value)).toEqual(['13335', '<b>o</b>'])
  expect(w.findAll('.dlg label').map((l) => l.text())).toEqual(['asnStr.asn', 'asnStr.orgName'])
  expect(inputs(w).map((i) => i.attributes('placeholder'))).toEqual(['asnStr.asnTip', 'asnStr.orgTip'])
  await inputs(w)[0].setValue('x')
  await click(w, 'asn-rule-submit')
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('asnStr.invalidAsn')
  expect(saveAsnRule).not.toHaveBeenCalled()
  await inputs(w)[0].setValue(' 13336 ')
  await inputs(w)[1].setValue(' org ')
  await click(w, 'asn-rule-submit')
  expect(saveAsnRule).toHaveBeenCalledExactlyOnceWith({ id: 'r1', asn: '13336', orgName: 'org' })
  expect(w.find('.dlg').exists()).toBe(false)
  // 開頁、編輯前重讀、存檔後重讀
  expect(fetchAsnRules).toHaveBeenCalledTimes(3)
  // 沒有 orgName 的列；重開不留上次的內容
  await click(w, 'asn-rule-edit', 1)
  expect(inputs(w).map((i) => i.element.value)).toEqual(['64500', ''])
  await w.get('.dlg .x').trigger('click')
  await click(w, 'asn-rule-add')
  expect(inputs(w).map((i) => i.element.value)).toEqual(['', ''])
  await inputs(w)[0].setValue('1')
  await click(w, 'asn-rule-submit')
  expect(saveAsnRule).toHaveBeenLastCalledWith({ id: '', asn: '1', orgName: '' })
})

const fresh = () => [{ id: 'r1', asn: '15169', orgName: 'new', enable: true }, { id: 'r2', asn: '64501', orgName: 'two' }] as AsnRuleRow[]

it.each([true, false])('edit rereads and opens the fresh row superAdmin=%s', async (superAdmin) => {
  const w = await legacy(superAdmin)
  const read = deferred<AsnRuleRow[]>()
  vi.mocked(fetchAsnRules).mockReturnValueOnce(read.promise)
  await click(w, 'asn-rule-edit')
  expect(fetchAsnRules).toHaveBeenCalledTimes(2)
  expect(w.find('.dlg').exists()).toBe(false)
  read.resolve(fresh())
  await flushPromises()
  expect(w.get('.dlg h3').text()).toBe('asnStr.editTitle')
  expect(inputs(w).map((i) => i.element.value)).toEqual(['15169', 'new'])
  expect(inputs(w).map((i) => i.element.disabled)).toEqual([!superAdmin, !superAdmin])
  // 表格不重畫
  expect(w.findAll('tbody tr.ant-table-row').map((tr) => tr.text())).toEqual([
    expect.stringContaining('13335'), expect.stringContaining('64500'),
  ])
  expect(fetchAsnRules).toHaveBeenCalledTimes(2)
})

it('edit reread failure notifies without opening', async () => {
  const w = await legacy()
  vi.mocked(fetchAsnRules).mockRejectedValueOnce(new ApiError('down'))
  await click(w, 'asn-rule-edit')
  expect(message.error).toHaveBeenCalledExactlyOnceWith('down')
  vi.mocked(fetchAsnRules).mockRejectedValueOnce(new SessionExpiredError())
  await click(w, 'asn-rule-edit')
  expect(message.error).toHaveBeenCalledTimes(1)
  expect(fetchAsnRules).toHaveBeenCalledTimes(3)
  expect(w.find('.dlg').exists()).toBe(false)
  await click(w, 'asn-rule-edit')
  expect(w.find('.dlg').exists()).toBe(true)
})

it.each([['missing row', [fresh()[1]]], ['no obj', undefined]])('edit with %s shows errorInfo and reloads', async (_, list) => {
  const w = await legacy()
  vi.mocked(fetchAsnRules).mockResolvedValueOnce(list as AsnRuleRow[]).mockResolvedValueOnce([fresh()[1]])
  await click(w, 'asn-rule-edit')
  expect(message.error).toHaveBeenCalledExactlyOnceWith('commonStr.errorInfo')
  expect(w.find('.dlg').exists()).toBe(false)
  expect(fetchAsnRules).toHaveBeenCalledTimes(3)
  expect(boxes(w).map((b) => b.attributes('aria-label'))).toEqual(['64501'])
})

/** 編輯 r1 的重讀還沒回來時做的事，與做完後應該看到的對話框（null＝沒有）；before 是點編輯之前先做的事 */
const meanwhile: Record<string, { before?: (w: W) => Promise<void>; act: (w: W) => Promise<void>; dialog: [string, ...string[]] | null }> = {
  'edit another row': { act: (w) => click(w, 'asn-rule-edit', 1), dialog: ['asnStr.editTitle', '64500', ''] },
  add: { act: (w) => click(w, 'asn-rule-add'), dialog: ['asnStr.addTitle', '', ''] },
  // 確認框先開著才點編輯：開確認框時的作廢管不到，要靠確認那一刻
  'single delete': { before: (w) => click(w, 'asn-rule-del', 1), act: () => confirmOk(), dialog: null },
  'batch delete': {
    before: async (w) => {
      await boxes(w)[1].setValue(true)
      await click(w, 'asn-rule-del-many')
    },
    act: () => confirmOk(),
    dialog: null,
  },
}
it.each(Object.keys(meanwhile).flatMap((name) => ['row', 'missing', 'failure'].map((late) => [name, late])))(
  'late edit reread is ignored after %s: %s', async (name, late) => {
    const w = await legacy()
    await meanwhile[name].before?.(w)
    const read = deferred<AsnRuleRow[]>()
    vi.mocked(fetchAsnRules).mockReturnValueOnce(read.promise)
    await click(w, 'asn-rule-edit')
    expect(fetchAsnRules).toHaveBeenCalledTimes(2)
    await meanwhile[name].act(w)
    const calls = vi.mocked(fetchAsnRules).mock.calls.length
    if (late === 'failure') read.reject(new ApiError('late'))
    else read.resolve(late === 'row' ? fresh() : [])
    await flushPromises()
    const dialog = w.find('.dlg').exists() ? [w.get('.dlg h3').text(), ...inputs(w).map((i) => i.element.value)] : null
    expect(dialog).toEqual(meanwhile[name].dialog)
    expect(w.getComponent(AsnRuleModal).props('rule')?.id).toBe(name === 'edit another row' ? 'r2' : undefined)
    expect(message.error).not.toHaveBeenCalled()
    expect(fetchAsnRules).toHaveBeenCalledTimes(calls)
  },
)

it.each(['row', 'missing', 'failure'])('edit reread after unmount does nothing: %s', async (late) => {
  const w = await legacy()
  const read = deferred<AsnRuleRow[]>()
  vi.mocked(fetchAsnRules).mockReturnValueOnce(read.promise)
  await click(w, 'asn-rule-edit')
  expect(fetchAsnRules).toHaveBeenCalledTimes(2)
  w.unmount()
  if (late === 'failure') read.reject(new ApiError('late'))
  else read.resolve(late === 'row' ? fresh() : [])
  await flushPromises()
  // 卸載後沒有畫面可看，直接看元件狀態
  expect((w.vm as unknown as { modalOpen: boolean }).modalOpen).toBe(false)
  expect(message.error).not.toHaveBeenCalled()
  expect(fetchAsnRules).toHaveBeenCalledTimes(2)
})

/** 按刪除並確認，停在送出中；batch 用批量刪第一列 */
async function sendDelete(w: W, batch = false) {
  const sent = deferred<void>()
  vi.mocked(deleteAsnRules).mockReturnValueOnce(sent.promise)
  if (batch) await boxes(w)[0].setValue(true)
  await click(w, batch ? 'asn-rule-del-many' : 'asn-rule-del')
  void vi.mocked(Modal.confirm).mock.calls.at(-1)![0].onOk!()
  await flushPromises()
  expect(deleteAsnRules).toHaveBeenLastCalledWith(['r1'])
  return sent
}
const shown = (w: W) => (w.find('.dlg').exists() ? w.getComponent(AsnRuleModal).props('rule')?.id ?? 'add' : null)

it.each(['asn-rule-del', 'asn-rule-del-many'].flatMap((name) => ['row', 'missing', 'failure'].map((late) => [name, late])))(
  '%s drops the pending edit when the confirm opens: %s', async (name, late) => {
    const w = await legacy()
    await boxes(w)[0].setValue(true)
    const read = deferred<AsnRuleRow[]>()
    vi.mocked(fetchAsnRules).mockReturnValueOnce(read.promise)
    await click(w, 'asn-rule-edit')
    await click(w, name)
    expect(Modal.confirm).toHaveBeenCalledTimes(1)
    if (late === 'failure') read.reject(new ApiError('late'))
    else read.resolve(late === 'row' ? fresh() : [])
    await flushPromises()
    expect(shown(w)).toBeNull()
    expect(message.error).not.toHaveBeenCalled()
    // 找不到該筆時也不能重讀列表
    expect(fetchAsnRules).toHaveBeenCalledTimes(2)
    // 取消＝不呼叫 onOk；之後同一列、別列的編輯都照常開窗
    for (const [row, id] of [[0, 'r1'], [1, 'r2']] as const) {
      await click(w, 'asn-rule-edit', row)
      expect(shown(w)).toBe(id)
      await click(w, 'asn-rule-close')
      expect(shown(w)).toBeNull()
    }
    expect(deleteAsnRules).not.toHaveBeenCalled()
  },
)

it('batch delete without selection keeps the pending edit', async () => {
  const w = await legacy()
  const read = deferred<AsnRuleRow[]>()
  vi.mocked(fetchAsnRules).mockReturnValueOnce(read.promise)
  await click(w, 'asn-rule-edit')
  await click(w, 'asn-rule-del-many')
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
  read.resolve(fresh())
  await flushPromises()
  expect(shown(w)).toBe('r1')
})

it.each([false, true].flatMap((batch) => ['row', 'missing', 'failure'].map((late) => [batch, late] as const)))(
  'edit of the rule being deleted is dropped once deleted batch=%s: %s', async (batch, late) => {
    const w = await legacy()
    const sent = await sendDelete(w, batch)
    const read = deferred<AsnRuleRow[]>()
    vi.mocked(fetchAsnRules).mockReturnValueOnce(read.promise)
    await click(w, 'asn-rule-edit')
    sent.resolve()
    await flushPromises()
    const calls = vi.mocked(fetchAsnRules).mock.calls.length
    if (late === 'failure') read.reject(new ApiError('late'))
    else read.resolve(late === 'row' ? fresh() : [])
    await flushPromises()
    expect(shown(w)).toBeNull()
    expect(message.error).not.toHaveBeenCalled()
    expect(fetchAsnRules).toHaveBeenCalledTimes(calls)
  },
)

it.each([['another rule', 1, true, 'r2'], ['the same rule but the delete fails', 0, false, 'r1']] as const)(
  'edit during delete still opens for %s', async (_, row, ok, id) => {
    const w = await legacy()
    const sent = await sendDelete(w)
    const read = deferred<AsnRuleRow[]>()
    vi.mocked(fetchAsnRules).mockReturnValueOnce(read.promise)
    await click(w, 'asn-rule-edit', row)
    if (ok) sent.resolve()
    else sent.reject(new ApiError('no'))
    await flushPromises()
    read.resolve(fresh())
    await flushPromises()
    expect(shown(w)).toBe(id)
  },
)

it.each([
  ['closes the deleted rule', 'asn-rule-edit', 0, true, null],
  ['keeps another rule', 'asn-rule-edit', 1, true, 'r2'],
  ['keeps add', 'asn-rule-add', 0, true, 'add'],
  ['keeps the rule when the delete fails', 'asn-rule-edit', 0, false, 'r1'],
] as const)('open dialog after delete: %s', async (_, open, row, ok, id) => {
  for (const batch of [false, true]) {
    const w = await legacy()
    await click(w, open, row)
    const sent = await sendDelete(w, batch)
    expect(shown(w)).not.toBeNull()
    if (ok) sent.resolve()
    else sent.reject(new ApiError('no'))
    await flushPromises()
    expect(shown(w)).toBe(id)
  }
})

it.each([true, false])('deleting the rule while its save is sending leaves the dialog to the save, saved=%s', async (saved) => {
  const save = deferred<void>()
  vi.mocked(saveAsnRule).mockReturnValueOnce(save.promise)
  const w = await legacy()
  await click(w, 'asn-rule-edit')
  await click(w, 'asn-rule-submit')
  expect(saveAsnRule).toHaveBeenCalledTimes(1)
  const sent = await sendDelete(w)
  sent.resolve()
  await flushPromises()
  expect(shown(w)).toBe('r1')
  // 開頁、編輯前重讀、刪除後重讀
  expect(fetchAsnRules).toHaveBeenCalledTimes(3)
  if (saved) save.resolve()
  else save.reject(new ApiError('bad'))
  await flushPromises()
  expect(shown(w)).toBe(saved ? null : 'r1')
  expect(fetchAsnRules).toHaveBeenCalledTimes(saved ? 4 : 3)
  expect(vi.mocked(message.error).mock.calls).toEqual(saved ? [] : [['bad']])
  expect(buttons(w, 'asn-rule-submit').map((b) => b.disabled)).toEqual(saved ? [] : [false])
})

it('save sends once cannot close while sending and stays open on failure', async () => {
  const save = deferred<void>()
  vi.mocked(saveAsnRule).mockReturnValueOnce(save.promise)
  const w = await legacy()
  await click(w, 'asn-rule-edit')
  const submit = buttons(w, 'asn-rule-submit')[0]
  submit.click()
  submit.click()
  await flushPromises()
  expect(submit.disabled).toBe(true)
  await w.get('.dlg .x').trigger('click')
  expect(w.find('.dlg').exists()).toBe(true)
  expect(saveAsnRule).toHaveBeenCalledTimes(1)
  save.reject(new ApiError('dup'))
  await flushPromises()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('dup')
  expect(submit.disabled).toBe(false)
  // 開頁與編輯前重讀；存檔失敗不重讀
  expect(fetchAsnRules).toHaveBeenCalledTimes(2)
  await click(w, 'asn-rule-submit')
  expect(w.find('.dlg').exists()).toBe(false)
})

it('switch sends setEnable and reverts on failure', async () => {
  const first = deferred<void>()
  vi.mocked(setAsnRuleEnable).mockReturnValueOnce(first.promise)
  const w = await legacy()
  const toggle = switches(w)[0].element
  toggle.click()
  toggle.click()
  await flushPromises()
  // 送出中停用，連點只送一次
  expect(setAsnRuleEnable).toHaveBeenCalledExactlyOnceWith('r1', false)
  expect(toggle.disabled).toBe(true)
  expect(on(w)).toEqual(['false', 'false'])
  first.reject(new ApiError('X'))
  await flushPromises()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('X')
  expect(on(w)).toEqual(['true', 'false'])
  expect(toggle.disabled).toBe(false)
  vi.mocked(fetchAsnRules).mockImplementation(async () => rows(false))
  toggle.click()
  await flushPromises()
  expect(setAsnRuleEnable).toHaveBeenCalledTimes(2)
  expect(on(w)).toEqual(['false', 'false'])
  toggle.click()
  await flushPromises()
  expect(setAsnRuleEnable).toHaveBeenLastCalledWith('r1', true)
})

it('switch keeps the saved state when the reload fails', async () => {
  const w = await legacy()
  vi.mocked(fetchAsnRules).mockRejectedValueOnce(new ApiError('', 500))
  switches(w)[0].element.click()
  await flushPromises()
  expect(on(w)).toEqual(['false', 'false'])
  expect(w.find('.ant-alert-error').exists()).toBe(true)
})

it('slow older list does not undo a later switch', async () => {
  const slow = deferred<AsnRuleRow[]>()
  const w = await legacy()
  vi.mocked(fetchAsnRules).mockReturnValueOnce(slow.promise).mockResolvedValueOnce([{ ...rows(false)[0] }, { ...rows()[1], enable: true }])
  switches(w)[0].element.click()
  await flushPromises()
  switches(w)[1].element.click()
  await flushPromises()
  slow.resolve(rows(false))
  await flushPromises()
  expect(on(w)).toEqual(['false', 'true'])
})

it('batch delete unselected warns', async () => {
  const w = await legacy()
  await click(w, 'asn-rule-del-many')
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
  expect(deleteAsnRules).not.toHaveBeenCalled()
})

it('delete confirms once clears selection and reloads', async () => {
  const w = await legacy()
  await w.get('thead input[type=checkbox]').setValue(true)
  await click(w, 'asn-rule-del-many')
  await click(w, 'asn-rule-del-many')
  expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({ content: 'commonStr.confirmDel' }))
  vi.mocked(deleteAsnRules).mockRejectedValueOnce(new ApiError('no'))
  await confirmOk(0)
  await confirmOk(1)
  expect(deleteAsnRules).toHaveBeenCalledExactlyOnceWith(['r1', 'r2'])
  expect(message.error).toHaveBeenCalledExactlyOnceWith('no')
  expect(boxes(w).map((b) => b.element.checked)).toEqual([true, true])
  await click(w, 'asn-rule-del')
  await confirmOk()
  expect(deleteAsnRules).toHaveBeenLastCalledWith(['r1'])
  expect(fetchAsnRules).toHaveBeenCalledTimes(2)
  expect(boxes(w).map((b) => b.element.checked)).toEqual([false, true])
})

it('rules failure shows errorInfo and reload', async () => {
  vi.mocked(fetchAsnRules).mockRejectedValueOnce(new ApiError('', 500))
  const w = await legacy()
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  // 讀取失敗不是「沒有規則」：不顯示 0 列的規則區
  expect(w.find('details').exists()).toBe(false)
  await click(w, 'asn-rules-reload')
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(w.find('details').exists()).toBe(true)
})

it('limited hides add delete disables switch readonly edit', async () => {
  const w = await legacy(false)
  for (const name of ['asn-rule-add', 'asn-rule-del-many', 'asn-rule-del']) expect(buttons(w, name)).toHaveLength(0)
  expect(w.find('input[type=checkbox]').exists()).toBe(false)
  expect(switches(w).map((s) => s.element.disabled)).toEqual([true, true])
  await click(w, 'asn-rule-edit')
  expect(inputs(w).map((i) => i.element.disabled)).toEqual([true, true])
  expect(w.findAll('.dlg footer button').map((b) => b.text())).toEqual(['commonStr.close'])
  await w.get('.dlg footer button').trigger('click')
  expect(w.find('.dlg').exists()).toBe(false)
})
