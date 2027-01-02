import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { usePagedList } from '../../shared/list/usePagedList'
import { disableTotp, enableTotp, fetchDetail, fetchGroupTree, removeAdmins, setupTotp, type AdminDetail, type AdminRow } from './api'
import AccountPanel from './AccountPanel.vue'
import AdminFormModal from './AdminFormModal.vue'
import PassModal from './PassModal.vue'
import QrModal from './QrModal.vue'
import TotpDisableModal from './TotpDisableModal.vue'
import TotpResetModal from './TotpResetModal.vue'
import TotpSetupModal from './TotpSetupModal.vue'
import TotpTestModal from './TotpTestModal.vue'
import DownloadAppModal from './DownloadAppModal.vue'

vi.mock('./api', () => ({
  fetchDetail: vi.fn(), fetchGroupTree: vi.fn(), removeAdmins: vi.fn(),
  setupTotp: vi.fn(), enableTotp: vi.fn(), disableTotp: vi.fn(),
}))

enableAutoUnmount(afterEach)

const detail: AdminDetail = { id: '1', name: '<b>x</b>', auth: true, api: false, type: 0 }
const records: AdminRow[] = [
  { id: '1', name: '<b>x</b>', auth: true, keySet: true, self: true, api: false, type: 0 },
  { id: '2', name: 'limited', auth: false, keySet: false, self: false, api: true, type: 1 },
  { id: '3', name: 'missing', auth: true, keySet: false, self: false, api: false, type: 1 },
]

function mountPanel(stubs: Record<string, true> = {}) {
  const load = vi.fn(async () => ({ count: 3, curr: 1, limit: 10, records }))
  const list = usePagedList(load)
  list.records.value = records
  const wrapper = mount(AccountPanel, {
    props: { list },
    global: { stubs: { AdminFormModal: true, PassModal: true, QrModal: true, TotpTestModal: true, DownloadAppModal: true, ...stubs } },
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
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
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

it('shows "not set" whenever there is no key, even if two-step verification is on', () => {
  const [enabled, disabled, missing] = mountPanel().wrapper.findAll('tbody tr')
  expect(enabled.text()).not.toContain('adminStr.totpNotSet')
  expect(disabled.text()).toContain('adminStr.totpNotSet')
  expect(missing.text()).toContain('adminStr.totpNotSet')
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

const totpButtons = (root: Element) => [...root.querySelectorAll('tbody tr')].map(row => row.querySelectorAll('td:last-child button')[2] as HTMLButtonElement)

it('names the two-step button after its state and account, between change password and delete', () => {
  const { wrapper } = mountPanel()
  const labels = (row: number) => wrapper.findAll('tbody tr')[row].findAll('td:last-child button').map(button => button.text())
  expect(labels(0)).toEqual(['commonStr.edit', 'commonStr.editPass', 'adminStr.totpDisable', 'commonStr.del'])
  expect(labels(1)).toEqual(['commonStr.edit', 'commonStr.editPass', 'adminStr.totpSetup', 'commonStr.del'])
  expect(totpButtons(wrapper.element).map(button => button.getAttribute('aria-label')))
    .toEqual(['adminStr.totpDisable · <b>x</b>', 'adminStr.totpSetup · limited', 'adminStr.totpDisable · missing'])
})

it.each([
  ['the own account', 0, TotpDisableModal, { id: '1' }],
  ['an account without two-step verification', 1, TotpSetupModal, { id: '2' }],
  ['another account', 2, TotpResetModal, { id: '3', name: 'missing' }],
])('opens the right two-step dialog for %s', async (_, row, dialog, props) => {
  const { wrapper } = mountPanel({ TotpDisableModal: true, TotpSetupModal: true, TotpResetModal: true })
  totpButtons(wrapper.element)[row].click()
  await flushPromises()
  const opened = [TotpDisableModal, TotpSetupModal, TotpResetModal].filter(item => wrapper.findComponent(item).exists())
  expect(opened).toEqual([dialog])
  expect(wrapper.getComponent(dialog as typeof TotpResetModal).props()).toEqual(props)
})

describe('focus after a dialog closes', () => {
  const dialogCount = () => document.querySelectorAll('.ant-modal-wrap').length
  const rowButton = (row: number, index: number) =>
    document.querySelectorAll('tbody tr')[row].querySelectorAll<HTMLButtonElement>('td:last-child button')[index]
  async function press(button: HTMLElement) {
    button.focus()
    button.click()
    await flushPromises()
  }
  const closeDialog = () => press(document.querySelector<HTMLElement>('.ant-modal-close')!)
  const submit = () => press(document.querySelector<HTMLElement>('.ant-modal-footer button:last-child')!)
  async function typeCode(id: string) {
    const input = document.getElementById(id) as HTMLInputElement
    input.value = '308144'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
  }

  /** 真的視窗、掛在 document 上；next 是重新讀取後的列 */
  function mountLive(next: AdminRow[] = records) {
    const load = vi.fn(async () => ({ count: next.length, curr: 1, limit: 10, records: next }))
    const list = usePagedList(load)
    list.records.value = records
    mount(AccountPanel, { props: { list }, attachTo: document.body })
    return { list, load }
  }

  beforeEach(() => {
    vi.mocked(setupTotp).mockResolvedValue({ setupId: 's', key: 'FAKE', qr: 'data:image/png;base64,FAKE' })
    vi.mocked(enableTotp).mockResolvedValue({ ok: true })
    vi.mocked(disableTotp).mockResolvedValue({ ok: true })
  })

  it.each([
    ['edit', 1, 0], ['change password', 1, 1], ['setup', 1, 2], ['turn off', 0, 2], ['turn off for another account', 2, 2],
  ])('returns to the %s button', async (_, row, index) => {
    const { load } = mountLive()
    await press(rowButton(row, index))
    expect(dialogCount()).toBe(1)
    await closeDialog()
    expect(dialogCount()).toBe(0)
    expect(document.activeElement).toBe(rowButton(row, index))
    expect(load).not.toHaveBeenCalled()
  })

  it('returns to the add button', async () => {
    mountLive()
    const add = document.querySelector<HTMLButtonElement>('.account-toolbar button')!
    await press(add)
    expect(dialogCount()).toBe(1)
    await closeDialog()
    expect(document.activeElement).toBe(add)
  })

  it('reloads after setup and stays on the same account whose button now turns it off', async () => {
    const next = records.map(row => row.id === '2' ? { ...row, auth: true, keySet: true } : row)
    const { load } = mountLive(next)
    await press(rowButton(1, 2))
    await typeCode('totp-code')
    await submit()
    expect(dialogCount()).toBe(0)
    expect(load).toHaveBeenCalledOnce()
    expect(rowButton(1, 2).textContent).toBe('adminStr.totpDisable')
    expect(document.activeElement).toBe(rowButton(1, 2))
  })

  it('finds the button again when the reload replaces the rows', async () => {
    const { list, load } = mountLive()
    load.mockImplementationOnce(async () => {
      list.records.value = []
      await flushPromises()
      expect(document.activeElement).toBe(document.body)
      return { count: 2, curr: 1, limit: 10, records: [records[2], { ...records[0], auth: false, keySet: false }] }
    })
    const old = rowButton(0, 2)
    await press(old)
    await typeCode('totp-off-code')
    await submit()
    await flushPromises()
    expect(old.isConnected).toBe(false)
    expect(rowButton(1, 2).getAttribute('aria-label')).toBe('adminStr.totpSetup · <b>x</b>')
    expect(document.activeElement).toBe(rowButton(1, 2))
  })

  it('does not take focus back when the user has moved on during the reload', async () => {
    let finish!: () => void
    const { load } = mountLive()
    load.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ count: 3, curr: 1, limit: 10, records: [...records] })
    }))
    await press(rowButton(2, 2))
    await submit()
    expect(document.activeElement).toBe(rowButton(2, 2))
    rowButton(0, 0).focus()
    finish()
    await flushPromises()
    expect(document.activeElement).toBe(rowButton(0, 0))
  })

  it('accepts that the account is no longer on the page', async () => {
    const { load } = mountLive([records[0]])
    await press(rowButton(2, 2))
    await submit()
    expect(load).toHaveBeenCalledOnce()
    expect(document.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(console.error).not.toHaveBeenCalled()
  })
})
