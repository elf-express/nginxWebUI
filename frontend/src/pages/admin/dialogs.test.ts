import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { message, Modal, Select, TreeSelect } from 'ant-design-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

// 假密碼；斷言只比布林，失敗時不印出內容
const strong = 'Abcd1234'

async function typeTwice(wrapper: VueWrapper, passId: string, repeatId: string) {
  for (const id of [passId, repeatId]) {
    expect(wrapper.find('#' + id).exists(), id).toBe(true)
    await wrapper.get('#' + id).setValue(strong)
  }
}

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
  await flushPromises()
  expect(wrapper.get('#admin-account-name').attributes('aria-invalid')).toBe('true')
  expect(wrapper.text()).toContain('loginStr.error1')
  expect(message.warning).not.toHaveBeenCalled()
  expect(saveAdmin).not.toHaveBeenCalled()
  expect(wrapper.findComponent(TreeSelect).exists()).toBe(false)
  await wrapper.get('#admin-account-name').setValue('limited')
  await typeTwice(wrapper, 'admin-account-pass', 'admin-account-repeat')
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
  expect(saveAdmin).toHaveBeenCalledOnce()
  const [form, pass] = vi.mocked(saveAdmin).mock.lastCall!
  expect(form).toEqual({ ...initial, name: 'limited', api: true, type: 1, parentId: expect.any(Array) })
  expect(pass === strong).toBe(true)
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

it('sends only the account and the new password, once, and handles a failed write', async () => {
  vi.mocked(changePass).mockRejectedValueOnce(new Error('offline'))
  const wrapper = mount(PassModal, { props: { admin }, global })
  const dialog = wrapper.getComponent(FormModal)
  expect(wrapper.get('#admin-pass-name').attributes('readonly')).toBeDefined()
  expect(wrapper.findComponent(Select).exists()).toBe(false)
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(changePass).not.toHaveBeenCalled()
  await typeTwice(wrapper, 'admin-pass', 'admin-pass-repeat')
  dialog.vm.$emit('submit')
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(changePass).toHaveBeenCalledOnce()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  expect(wrapper.emitted('saved')).toBeUndefined()
  dialog.vm.$emit('submit')
  await flushPromises()
  expect(changePass).toHaveBeenCalledTimes(2)
  const args = vi.mocked(changePass).mock.lastCall!
  expect([args.length, args[0], args[1] === strong]).toEqual([2, 'a', true])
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

describe('live dialogs', () => {
  const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>('.ant-modal-wrap ' + selector)
  const wrap = () => document.querySelector<HTMLElement>('.ant-modal-wrap')!
  const ok = () => find<HTMLButtonElement>('.ant-modal-footer button:last-child')!
  const left = () => find<HTMLButtonElement>('.ant-modal-footer button:first-child')!
  const live = () => find('[role="status"]')
  const labels = () => [...document.querySelectorAll('.ant-modal-wrap label')].map(label => label.textContent)
  /** 右上角 X、Esc、點遮罩、左鈕 */
  const closings = [
    () => find('.ant-modal-close')!.click(),
    () => wrap().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })),
    () => wrap().click(),
    () => left().click(),
  ]

  function field(id: string) {
    const input = document.getElementById(id) as HTMLInputElement | null
    expect(input !== null, `#${id} exists`).toBe(true)
    return input!
  }
  async function type(id: string, value: string) {
    const input = field(id)
    input.value = value
    input.dispatchEvent(new Event('input'))
    await flushPromises()
  }
  async function submit() {
    left().focus()
    ok().click()
    await flushPromises()
  }
  const described = (id: string) => (field(id).getAttribute('aria-describedby') ?? '').split(' ')
    .map(part => document.getElementById(part)).filter(element => element !== null)
  const errorOf = (id: string) => ({
    invalid: field(id).getAttribute('aria-invalid'),
    text: described(id).find(element => element.closest('[role="alert"]'))?.textContent,
  })
  /** antd 的錯誤清單已是 alert，再包一層會讓報讀器唸兩次 */
  const alertsOf = (id: string) => field(id).closest('.ant-form-item')!.querySelectorAll('[role="alert"]').length
  const wrong = (text: string) => ({ invalid: 'true', text })
  const fine = { invalid: null, text: undefined }

  async function openPass() {
    const wrapper = mount(PassModal, { props: { admin } })
    await flushPromises()
    return wrapper
  }
  async function openAccount(form: AdminForm) {
    const wrapper = mount(AdminFormModal, { props: { initial: form, tree } })
    await flushPromises()
    return wrapper
  }
  async function openAdd() {
    const wrapper = await openAccount(initial)
    await type('admin-account-name', 'editor')
    return wrapper
  }

  beforeEach(() => { document.body.innerHTML = '' })

  describe.each([
    { name: 'change password', passId: 'admin-pass', repeatId: 'admin-pass-repeat', label: 'adminStr.passNew', open: openPass, request: changePass },
    { name: 'add account', passId: 'admin-account-pass', repeatId: 'admin-account-repeat', label: 'adminStr.pass', open: openAdd, request: saveAdmin },
  ])('passwords of the $name dialog', ({ passId, repeatId, label, open, request }) => {
    const send = vi.mocked(request as (...args: unknown[]) => Promise<void>)
    const holds = (pass: string, repeat: string) => field(passId).value === pass && field(repeatId).value === repeat

    it('asks for the password twice, starting empty', async () => {
      await open()
      for (const [id, text] of [[passId, label], [repeatId, 'loginStr.repeatPass']]) {
        const input = field(id)
        expect(['type', 'autocomplete', 'placeholder'].map(name => input.getAttribute(name) || null)).toEqual(['password', 'new-password', null])
        expect(input.value === '').toBe(true)
        expect(errorOf(id)).toEqual(fine)
        const caption = find(`label[for="${id}"]`)!
        expect([caption.textContent, caption.classList.contains('ant-form-item-required')]).toEqual([text, true])
      }
      expect(described(repeatId).map(element => element.textContent)).toEqual(['loginStr.tips'])
      expect(left().textContent).toBe('commonStr.close')
    })

    it.each([
      { name: 'both are empty', pass: '', repeat: '', at: 'pass', key: 'loginStr.error2' },
      { name: 'only the second is filled in', pass: '', repeat: strong, at: 'pass', key: 'loginStr.error2' },
      { name: 'the second is empty', pass: strong, repeat: '', at: 'repeat', key: 'loginStr.error2' },
      { name: 'they differ', pass: strong, repeat: 'Abcd1235', at: 'repeat', key: 'loginStr.error3' },
      { name: 'they differ and are weak', pass: 'abcd', repeat: 'abce', at: 'repeat', key: 'loginStr.error3' },
      { name: 'they are weak', pass: 'abcd', repeat: 'abcd', at: 'pass', key: 'loginStr.tips' },
    ])('does not send when $name', async ({ pass, repeat, at, key }) => {
      const wrapper = await open()
      await type(passId, pass)
      await type(repeatId, repeat)
      expect([errorOf(passId), errorOf(repeatId)]).toEqual([fine, fine])
      await submit()
      const [bad, good] = at === 'pass' ? [passId, repeatId] : [repeatId, passId]
      expect(errorOf(bad)).toEqual(wrong(key))
      expect(alertsOf(bad)).toBe(1)
      expect(errorOf(good)).toEqual(fine)
      expect(document.activeElement?.id).toBe(bad)
      expect(holds(pass, repeat)).toBe(true)
      expect(described(repeatId)[0]?.textContent).toBe('loginStr.tips')
      expect(send).not.toHaveBeenCalled()
      expect(wrapper.emitted()).toEqual({})
    })

    it('clears the error of the edited field only and checks the new values', async () => {
      const wrapper = await open()
      await type(passId, strong)
      await type(repeatId, 'Abcd1235')
      const region = live()
      await submit()
      await type(passId, 'Efgh5678')
      expect(errorOf(repeatId)).toEqual(wrong('loginStr.error3'))
      expect(region?.textContent).toBe('')
      await type(repeatId, 'Efgh567')
      expect(errorOf(repeatId)).toEqual(fine)
      expect(holds('Efgh5678', 'Efgh567')).toBe(true)
      expect(live() === region).toBe(true)
      expect(region?.textContent).toBe('commonStr.errorCleared')

      await submit()
      expect(errorOf(repeatId)).toEqual(wrong('loginStr.error3'))
      expect(region?.textContent).toBe('')
      await type(repeatId, 'Efgh5678')
      await submit()
      expect(send).toHaveBeenCalledOnce()
      expect(send.mock.lastCall![1] === 'Efgh5678').toBe(true)
      expect(wrapper.emitted('saved')).toHaveLength(1)
    })

    it.each([
      ['a refusal', () => new ApiError('refused'), 'refused'],
      ['a connection failure', () => new Error('offline'), 'commonStr.errorInfo'],
    ])('notifies %s and keeps the input', async (_, failure, text) => {
      send.mockRejectedValueOnce(failure())
      const wrapper = await open()
      await type(passId, strong)
      await type(repeatId, strong)
      await submit()
      expect(message.error).toHaveBeenCalledExactlyOnceWith(text)
      expect(message.success).not.toHaveBeenCalled()
      expect([errorOf(passId), errorOf(repeatId)]).toEqual([fine, fine])
      expect(holds(strong, strong)).toBe(true)
      expect(wrapper.emitted()).toEqual({})
    })

    it('cannot be closed, edited or sent again while submitting', async () => {
      let refuse!: (error: Error) => void
      send.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject }))
      const wrapper = await open()
      await type(passId, strong)
      await type(repeatId, strong)
      await submit()
      const locked = () => [passId, repeatId].map(id => field(id).readOnly || field(id).disabled)
      expect(ok().classList.contains('ant-btn-loading')).toBe(true)
      expect([left().disabled, ...locked()]).toEqual([true, true, true])
      expect(find('[aria-busy="true"]')).not.toBeNull()
      for (const close of closings) close()
      expect(wrapper.emitted()).toEqual({})
      await submit()
      // ant 的按鈕載入中自己會擋點擊，這裡直接測視窗的防護
      wrapper.getComponent(FormModal).vm.$emit('submit')
      await flushPromises()
      expect(send).toHaveBeenCalledOnce()
      expect(wrapper.emitted()).toEqual({})

      refuse(new ApiError('refused'))
      await flushPromises()
      expect([left().disabled, ...locked()]).toEqual([false, false, false])
      for (const close of closings) close()
      expect(wrapper.emitted('close')).toHaveLength(4)
    })
  })

  it('changes only the password and reports success', async () => {
    const wrapper = await openPass()
    expect(labels()).toEqual(['adminStr.name', 'adminStr.passNew', 'loginStr.repeatPass'])
    expect(document.activeElement?.id).toBe('admin-pass')
    await type('admin-pass', strong)
    await type('admin-pass-repeat', strong)
    await submit()
    expect(message.success).toHaveBeenCalledExactlyOnceWith('commonStr.success')
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('puts the two password fields after the name when adding', async () => {
    await openAdd()
    expect(labels()).toEqual(['adminStr.name', 'adminStr.pass', 'loginStr.repeatPass', 'adminStr.api', 'adminStr.userType'])
    expect(document.activeElement?.id).toBe('admin-account-name')
  })

  it('edits an account without asking for or sending a password', async () => {
    const wrapper = await openAccount(limited)
    expect(labels()).toEqual(['adminStr.name', 'adminStr.api', 'adminStr.userType', 'adminStr.remotePermission'])
    expect(find('input[type="password"]')).toBeNull()
    await submit()
    expect(saveAdmin).toHaveBeenCalledOnce()
    expect(vi.mocked(saveAdmin).mock.lastCall![1]).toBeUndefined()
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it.each([
    ['adding', initial],
    ['editing', { ...limited, name: ' ' }],
  ])('shows a missing name below the field when %s', async (_, form) => {
    await openAccount(form)
    await submit()
    expect(errorOf('admin-account-name')).toEqual(wrong('loginStr.error1'))
    expect(alertsOf('admin-account-name')).toBe(1)
    expect(document.querySelectorAll('.ant-modal-wrap [aria-invalid="true"]')).toHaveLength(1)
    expect(document.activeElement?.id).toBe('admin-account-name')
    expect(message.warning).not.toHaveBeenCalled()
    expect(saveAdmin).not.toHaveBeenCalled()

    await type('admin-account-name', 'editor')
    expect(errorOf('admin-account-name')).toEqual(fine)
    expect(live()?.textContent).toBe('commonStr.errorCleared')
  })
})
