import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { deleteDenyAllow, fetchDenyAllowDetail } from '../api'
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
  vi.mocked(deleteDenyAllow).mockReset().mockResolvedValue()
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
const confirmOk = async () => {
  await vi.mocked(Modal.confirm).mock.calls.at(-1)![0].onOk!()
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
