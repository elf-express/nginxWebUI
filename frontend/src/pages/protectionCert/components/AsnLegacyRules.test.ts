import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../../shared/http'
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

it('hidden when list empty', async () => {
  vi.mocked(fetchAsnRules).mockResolvedValueOnce([])
  expect((await legacy()).find('details').exists()).toBe(false)
  // 回應沒有 obj 時也當成空的
  vi.mocked(fetchAsnRules).mockResolvedValueOnce(undefined as never)
  const w = await legacy()
  expect(w.find('details').exists()).toBe(false)
  expect(w.find('.ant-alert').exists()).toBe(false)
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
  expect(fetchAsnRules).toHaveBeenCalledTimes(2)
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
  expect(fetchAsnRules).toHaveBeenCalledTimes(1)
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
