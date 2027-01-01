import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { usePagedList } from '../../shared/list/usePagedList'
import { fetchDetail, fetchGroupTree, removeAdmins, type AdminDetail, type AdminRow } from './api'
import AccountPanel from './AccountPanel.vue'
import AdminFormModal from './AdminFormModal.vue'
import PassModal from './PassModal.vue'
import QrModal from './QrModal.vue'
import TotpTestModal from './TotpTestModal.vue'
import DownloadAppModal from './DownloadAppModal.vue'

vi.mock('./api', () => ({
  fetchDetail: vi.fn(), fetchGroupTree: vi.fn(), removeAdmins: vi.fn(),
}))

enableAutoUnmount(afterEach)

const detail: AdminDetail = { id: '1', name: '<b>x</b>', auth: true, api: false, type: 0 }
const records: AdminRow[] = [
  { id: '1', name: '<b>x</b>', auth: true, keySet: true, self: true, api: false, type: 0 },
  { id: '2', name: 'limited', auth: false, keySet: false, self: false, api: true, type: 1 },
  { id: '3', name: 'missing', auth: true, keySet: false, self: false, api: false, type: 1 },
]

function mountPanel() {
  const load = vi.fn(async () => ({ count: 3, curr: 1, limit: 10, records }))
  const list = usePagedList(load)
  list.records.value = records
  const wrapper = mount(AccountPanel, {
    props: { list },
    global: { stubs: { AdminFormModal: true, PassModal: true, QrModal: true, TotpTestModal: true, DownloadAppModal: true } },
  })
  function click(key: string) {
    return wrapper.findAll('button').find(button => button.text() === key)!.trigger('click')
  }
  return { wrapper, list, load, click }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.mocked(fetchDetail).mockResolvedValue({ admin: detail, groupIds: ['g'] })
  vi.mocked(fetchGroupTree).mockResolvedValue([{ name: 'Group', value: 'g' }])
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('shows the hidden key label, QR and test only when a key is set', () => {
  const [enabled, disabled, missing] = mountPanel().wrapper.findAll('tbody tr')
  for (const text of ['adminStr.totpKeyHidden', 'adminStr.qr', 'commonStr.test']) {
    expect(enabled.text()).toContain(text)
    expect(disabled.text()).not.toContain(text)
    expect(missing.text()).not.toContain(text)
  }
})

it('renders the name as plain text', () => {
  const row = mountPanel().wrapper.get('tbody tr')
  expect(row.text()).toContain('<b>x</b>')
  expect(row.find('b').exists()).toBe(false)
})

it('warns before batch delete when nothing is selected', async () => {
  await mountPanel().click('commonStr.delAll')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
  expect(removeAdmins).not.toHaveBeenCalled()
})

it('clears the selected account when the visible page changes', async () => {
  const { wrapper, list, click } = mountPanel()
  await wrapper.get('tbody input[type=checkbox]').setValue(true)
  list.records.value = [records[1]]
  await flushPromises()
  await click('commonStr.delAll')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
  expect(removeAdmins).not.toHaveBeenCalled()
})

it.each(['cannotDelSelf', 'cannotDelLastSuper'])('shows the backend refusal %s', async reason => {
  const refusal = 'adminStr.' + reason
  vi.mocked(removeAdmins).mockRejectedValueOnce(new ApiError(refusal))
  await mountPanel().click('commonStr.del')
  expect(Modal.confirm).toHaveBeenCalled()
  await vi.mocked(Modal.confirm).mock.calls[0][0].onOk?.()
  await flushPromises()
  expect(removeAdmins).toHaveBeenCalledWith(['1'])
  expect(message.error).toHaveBeenCalledWith(refusal)
})

it('passes checked IDs to delete only on confirmation and reloads after success', async () => {
  const { wrapper, click, load } = mountPanel()
  await wrapper.get('tbody input[type=checkbox]').setValue(true)
  await click('commonStr.delAll')
  expect(removeAdmins).not.toHaveBeenCalled()
  await vi.mocked(Modal.confirm).mock.calls[0][0].onOk?.()
  expect(removeAdmins).toHaveBeenCalledExactlyOnceWith(['1'])
  expect(load).toHaveBeenCalledExactlyOnceWith({ curr: 1 })
})

it('opens a new form without fetching account detail and reloads after save', async () => {
  const { wrapper, click, load } = mountPanel()
  await click('adminStr.add')
  await flushPromises()
  const dialog = wrapper.getComponent(AdminFormModal)
  expect(fetchDetail).not.toHaveBeenCalled()
  expect(dialog.props('initial')).toEqual({ id: '', name: '', api: false, type: 0, parentId: [] })
  expect(dialog.props('tree')).toEqual([{ key: 'g', title: 'Group', value: 'g' }])
  dialog.vm.$emit('saved')
  await flushPromises()
  expect(wrapper.findComponent(AdminFormModal).exists()).toBe(false)
  expect(load).toHaveBeenCalledOnce()
})

it('fetches fresh detail for editing and changing a password', async () => {
  const { wrapper, click, load } = mountPanel()
  await click('commonStr.edit')
  await flushPromises()
  const form = wrapper.getComponent(AdminFormModal)
  expect(form.props('initial')).toEqual({ id: '1', name: '<b>x</b>', api: false, type: 0, parentId: ['g'] })
  form.vm.$emit('close')
  await flushPromises()
  await click('commonStr.editPass')
  await flushPromises()
  expect(fetchDetail).toHaveBeenCalledTimes(2)
  const password = wrapper.getComponent(PassModal)
  expect(password.props('admin')).toEqual(detail)
  password.vm.$emit('saved')
  await flushPromises()
  expect(load).toHaveBeenCalledOnce()
})

it.each(['commonStr.edit', 'commonStr.editPass'])('reports a failed detail request from %s', async key => {
  vi.mocked(fetchDetail).mockRejectedValueOnce(new Error('offline'))
  const { wrapper, click } = mountPanel()
  await click(key)
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  expect(wrapper.findComponent(AdminFormModal).exists()).toBe(false)
  expect(wrapper.findComponent(PassModal).exists()).toBe(false)
})

it('opens and closes QR, test and app dialogs and opens the PDF', async () => {
  const { wrapper, click } = mountPanel()
  await click('adminStr.qr')
  const qr = wrapper.getComponent(QrModal)
  expect(qr.props()).toEqual({ id: '1', name: '<b>x</b>' })
  qr.vm.$emit('close')
  await flushPromises()
  await click('commonStr.test')
  const totp = wrapper.getComponent(TotpTestModal)
  expect(totp.props('id')).toBe('1')
  totp.vm.$emit('close')
  await flushPromises()
  await click('adminStr.downApk')
  wrapper.getComponent(DownloadAppModal).vm.$emit('close')
  const open = vi.spyOn(window, 'open').mockImplementation(() => null)
  await click('adminStr.readme')
  expect(open).toHaveBeenCalledWith('/img/readme.pdf')
})
