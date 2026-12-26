import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal, Select, TreeSelect } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import FormModal from '../../shared/components/FormModal.vue'
import { ApiError } from '../../shared/http'
import { changePass, fetchTotpSecret, saveAdmin, testAuth, type AdminForm, type AdminDetail } from './api'
import AdminFormModal from './AdminFormModal.vue'
import DownloadAppModal from './DownloadAppModal.vue'
import PassModal from './PassModal.vue'
import QrModal from './QrModal.vue'
import TotpTestModal from './TotpTestModal.vue'

vi.mock('./api', () => ({ changePass: vi.fn(), fetchTotpSecret: vi.fn(), saveAdmin: vi.fn(), testAuth: vi.fn() }))

enableAutoUnmount(afterEach)

const global = { stubs: { AModal: { template: '<div><slot /></div>' } } }
const initial: AdminForm = { id: '', name: '', api: false, type: 0, parentId: [] }
const limited: AdminForm = { ...initial, id: 'a', name: 'limited', type: 1 }
const tree = [{
  title: 'P', value: 'p', key: 'p', children: [
    { title: 'C1', value: 'c1', key: 'c1', children: [{ title: 'G', value: 'g', key: 'g' }] },
    { title: 'C2', value: 'c2', key: 'c2' },
  ],
}]
const admin: AdminDetail = { id: 'a', name: 'name', api: false, type: 1, auth: true }

function mountGroups(parentId: string[]) {
  const wrapper = mount(AdminFormModal, { props: { initial: { ...limited, parentId }, tree }, global })
  return { groups: wrapper.getComponent(TreeSelect), dialog: wrapper.getComponent(FormModal) }
}

const sortedValues = (nodes: unknown) => (nodes as { value: string }[]).map(node => node.value).sort()
const savedGroups = () => [...vi.mocked(saveAdmin).mock.lastCall![0].parentId].sort()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  for (const kind of ['error', 'success', 'warning'] as const) {
    vi.spyOn(message, kind).mockImplementation(vi.fn())
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('checks the name and submits a checked group with all its descendants', async () => {
  const wrapper = mount(AdminFormModal, { props: { initial, tree }, global })
  const dialog = wrapper.getComponent(FormModal)
  dialog.vm.$emit('submit')
  expect(message.warning).toHaveBeenCalledWith('loginStr.error1')
  expect(saveAdmin).not.toHaveBeenCalled()
  expect(wrapper.findComponent(TreeSelect).exists()).toBe(false)
  await wrapper.get('#admin-account-name').setValue('limited')
  const [api, type] = wrapper.findAllComponents(Select)
  api.vm.$emit('update:value', 'true')
  type.vm.$emit('update:value', 1)
  await flushPromises()
  const groups = wrapper.getComponent(TreeSelect)
  expect(groups.props('treeCheckStrictly')).toBe(true)
  expect(groups.props('showCheckedStrategy')).toBe(TreeSelect.SHOW_ALL)
  groups.vm.$emit('update:value', [{ value: 'p' }])
  await flushPromises()
  expect(sortedValues(groups.props('value'))).toEqual(['c1', 'c2', 'g', 'p'])
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(saveAdmin).toHaveBeenCalledExactlyOnceWith({
    ...initial, name: 'limited', api: true, type: 1, parentId: expect.any(Array),
  })
  expect(savedGroups()).toEqual(['c1', 'c2', 'g', 'p'])
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('unchecking a group also unchecks its descendants', async () => {
  const { groups, dialog } = mountGroups(['p', 'c1', 'g', 'c2'])
  groups.vm.$emit('update:value', [{ value: 'p' }, { value: 'g' }, { value: 'c2' }])
  await flushPromises()
  expect(sortedValues(groups.props('value'))).toEqual(['c2', 'p'])
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(savedGroups()).toEqual(['c2', 'p'])
})

it('unchecking the top group clears every group', async () => {
  const { groups, dialog } = mountGroups(['p', 'c1', 'g', 'c2'])
  groups.vm.$emit('update:value', [{ value: 'c1' }, { value: 'g' }, { value: 'c2' }])
  await flushPromises()
  expect(sortedValues(groups.props('value'))).toEqual([])
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(savedGroups()).toEqual([])
})

it('opens an existing account without adding descendants', async () => {
  const { groups, dialog } = mountGroups(['p'])
  expect(groups.props('value')).toEqual([{ value: 'p' }])
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(savedGroups()).toEqual(['p'])
})

it('opens an existing account with checked group IDs and reports a save failure', async () => {
  const tree = [{ title: 'Group', value: 'a', key: 'a' }]
  vi.mocked(saveAdmin).mockRejectedValueOnce(new ApiError('adminStr.nameRepetition'))
  const wrapper = mount(AdminFormModal, {
    props: { initial: { ...initial, id: 'a', name: 'existing', type: 1, parentId: ['a'] }, tree },
    global,
  })
  const dialog = wrapper.getComponent(FormModal)
  expect(dialog.props('title')).toBe('commonStr.edit')
  expect(wrapper.getComponent(TreeSelect).props('value')).toEqual([{ value: 'a' }])
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('adminStr.nameRepetition')
  expect(wrapper.emitted('saved')).toBeUndefined()
  dialog.vm.$emit('cancel')
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('keeps a blank password, starts with the saved auth state and handles a failed write', async () => {
  vi.mocked(changePass).mockRejectedValueOnce(new Error('offline'))
  const wrapper = mount(PassModal, { props: { admin }, global })
  const dialog = wrapper.getComponent(FormModal)
  expect(wrapper.get('#admin-pass-name').attributes('readonly')).toBeDefined()
  expect(wrapper.getComponent(Select).props('value')).toBe('true')
  dialog.vm.$emit('submit')
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(changePass).toHaveBeenCalledExactlyOnceWith('a', '', true)
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  wrapper.getComponent(Select).vm.$emit('update:value', 'false')
  await wrapper.get('#admin-pass').setValue('different')
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(changePass).toHaveBeenLastCalledWith('a', 'different', false)
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('submits TOTP attempts as text and reports success, invalid codes and request failure', async () => {
  vi.mocked(testAuth).mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'))
  const wrapper = mount(TotpTestModal, { props: { id: 'a' }, global })
  const dialog = wrapper.getComponent(FormModal)
  await wrapper.get('#admin-totp-code').setValue('001234')
  dialog.vm.$emit('submit')
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(testAuth).toHaveBeenCalledExactlyOnceWith('a', '001234')
  expect(message.success).toHaveBeenCalledWith('adminStr.testSuccess')
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(message.warning).toHaveBeenCalledWith('adminStr.testFail')
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  dialog.vm.$emit('cancel')
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('shows the two app download QR codes as local images', () => {
  const download = mount(DownloadAppModal, { global })
  expect(download.findAll('img').map(image => image.attributes('alt'))).toEqual(['adminStr.android', 'adminStr.ios'])
  for (const image of download.findAll('img')) {
    expect(image.attributes('src')?.startsWith('/adminPage/admin/qr?url=')).toBe(true)
  }
  download.getComponent(Modal).vm.$emit('cancel')
  expect(download.emitted('close')).toHaveLength(1)
})

it('loads the account QR code and key on open and closes on failure', async () => {
  const props = { id: 'a', name: 'name' }
  const qr = 'data:image/png;base64,AAAA'
  vi.mocked(fetchTotpSecret).mockResolvedValueOnce({ key: 'ABC', qr })
  const wrapper = mount(QrModal, { props, global })
  await flushPromises()
  expect(fetchTotpSecret).toHaveBeenCalledExactlyOnceWith('a')
  const image = wrapper.get('img')
  expect(image.attributes('src') === qr).toBe(true)
  expect(image.classes()).toContain('totp-qr')
  expect(wrapper.get('.totp-secret').text().includes('adminStr.privateKey: ABC')).toBe(true)
  wrapper.getComponent(Modal).vm.$emit('cancel')
  expect(wrapper.emitted('close')).toHaveLength(1)

  vi.mocked(fetchTotpSecret).mockRejectedValueOnce(new Error('offline'))
  const failed = mount(QrModal, { props, global })
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  expect(failed.emitted('close')).toHaveLength(1)
})

it('stays silent when the TOTP secret request fails after the QR dialog is closed', async () => {
  let fail!: (error: Error) => void
  vi.mocked(fetchTotpSecret).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  const wrapper = mount(QrModal, { props: { id: 'a', name: 'name' }, global })
  expect(fetchTotpSecret).toHaveBeenCalledExactlyOnceWith('a')
  wrapper.unmount()
  fail(new Error('offline'))
  await flushPromises()
  expect(message.error).not.toHaveBeenCalled()
  expect(wrapper.emitted('close')).toBeUndefined()
})
