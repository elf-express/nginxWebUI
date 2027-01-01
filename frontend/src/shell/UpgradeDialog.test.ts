import { flushPromises, mount } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../shared/http'
import { setShellMessages } from './i18n'
import UpgradeDialog from './UpgradeDialog.vue'
import type { UpgradeStatus } from './types'

const messages = {
  'commonStr.errorInfo': 'Generic error',
  'shellStr.upgradeTitle': 'Online upgrade', 'shellStr.upgradeCurrent': 'Current version', 'shellStr.upgradeNew': 'New version',
  'shellStr.upgradeIntroHa': 'Pair introduction', 'shellStr.upgradeIntroVip': 'VIP warning', 'shellStr.upgradeIntroSingle': 'Single introduction',
  'shellStr.upgradeNotes': 'View what is new', 'shellStr.upgradeLater': 'Later', 'shellStr.upgradeStart': 'Start upgrade',
  'shellStr.upgradeInstall': 'Update the Compose file first', 'shellStr.upgradeInstructions': 'View upgrade instructions',
  'shellStr.upgradeSuperOnly': 'Super administrators only', 'shellStr.upgradeClose': 'Close window',
  'shellStr.upgradeConfirmTitle': 'Confirm the upgrade to {0}', 'shellStr.upgradePasswordFor': 'Enter the password of {0}.',
  'shellStr.upgradePassword': 'Password', 'shellStr.upgradeCode': 'Two-step code', 'shellStr.upgradeCodeHint': '6 digits',
  'shellStr.upgradeCancel': 'Cancel', 'shellStr.upgradeConfirm': 'Confirm upgrade',
  'shellStr.upgradeMixedTitle': 'Different versions', 'shellStr.upgradePrimaryNode': 'Primary node {0}', 'shellStr.upgradeStandbyNode': 'Standby node {0}',
  'shellStr.upgradeVersionUnknown': 'Unknown', 'shellStr.upgradeMixedWhy': 'Lost contact', 'shellStr.upgradeMixedHow': 'Only the primary node is upgraded',
  'shellStr.upgradePrimaryOnly': 'Upgrade the primary node',
}
// 明顯的假值
const FAKE_PASSWORD = 'fake-password-for-test'
const FAKE_CODE = '000000'
const URL = 'https://github.com/elf-express/nginxWebUI/releases/tag/v2.0'
const single: UpgradeStatus = {
  jobId: null, state: 'idle', from: null, to: null, steps: [], reason: null, warnings: [], backupPath: null, nodes: null,
  syncPaused: false, installed: true, codeRequired: false,
}
/** 備節點排在前面：畫面要看 role，不能靠順序 */
const nodes = (primary: string | null, standby: string | null): UpgradeStatus['nodes'] => [
  { ip: '192.0.2.2', role: 'standby', version: standby }, { ip: '192.0.2.1', role: 'primary', version: primary },
]
const pair: UpgradeStatus = { ...single, nodes: nodes('1.0', '1.0') }
const mixed: UpgradeStatus = { ...pair, syncPaused: true, nodes: nodes('1.0', '2.0') }

const start = vi.fn<(version: string, password: string, code: string) => Promise<void>>()
type Props = InstanceType<typeof UpgradeDialog>['$props']
const open = async (props: Partial<Props> = {}) => {
  const wrapper = mount(UpgradeDialog, {
    props: { open: true, update: { version: '2.0', url: URL }, status: single, admin: { name: 'root', type: 0 }, currentVersion: '1.0', start, ...props },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const title = () => dialog().querySelector('.ant-modal-title')!.textContent
const buttons = () => Array.from(dialog().querySelectorAll<HTMLElement>('.shell-upgrade-foot > *')).map(element => element.textContent!.trim())
const button = (name: string) => Array.from(dialog().querySelectorAll('button')).find(item => item.textContent!.trim() === name)
const press = async (name: string) => { button(name)!.click(); await flushPromises() }
const versions = () => Array.from(dialog().querySelectorAll('.shell-upgrade-versions > div')).map(cell => Array.from(cell.children).map(child => child.textContent))
/** 用 label 找欄位，同時驗證 label 有接上 */
const field = (label: string) => {
  const found = Array.from(dialog().querySelectorAll('label')).find(item => item.textContent === label)
  return found ? dialog().querySelector<HTMLInputElement>(`#${found.htmlFor}`) : null
}
const fill = async (label: string, value: string) => {
  const input = field(label)!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}
const enter = async (label: string, init: KeyboardEventInit = {}) => {
  field(label)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true, ...init }))
  await flushPromises()
}
const expectReleaseLink = (text: string) => {
  const links = dialog().querySelectorAll('a')
  expect(links).toHaveLength(1)
  expect(links[0]!.textContent).toBe(text)
  expect(links[0]!.hasAttribute('data-shell-update-link')).toBe(true)
  expect(['href', 'target', 'rel'].map(name => links[0]!.getAttribute(name))).toEqual([URL, '_blank', 'noopener noreferrer'])
}
function deferred() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

beforeEach(() => { vi.clearAllMocks(); start.mockReset().mockResolvedValue(undefined); setShellMessages(messages) })
afterEach(() => { Modal.destroyAll(); document.body.innerHTML = ''; localStorage.clear(); sessionStorage.clear(); setShellMessages({}) })

describe('UpgradeDialog', () => {
  it('explains the Compose file when the upgrader is missing', async () => {
    // 沒裝優先於異版
    const wrapper = await open({ status: { ...mixed, installed: false } })
    expect(title()).toBe('Online upgrade')
    expect(dialog().textContent).toContain('Update the Compose file first')
    expectReleaseLink('View upgrade instructions')
    expect(buttons()).toEqual(['Close window', 'View upgrade instructions'])
    wrapper.unmount()
  })

  it.each([['unknown status', null], ['different versions', mixed]] as const)('limited accounts cannot start: %s', async (_, status) => {
    const wrapper = await open({ status, admin: { name: 'limited', type: 1 } })
    expect(title()).toBe('Online upgrade')
    expect(dialog().textContent).toContain('Super administrators only')
    expectReleaseLink('View what is new')
    expect(buttons()).toEqual(['Close window', 'View what is new'])
    wrapper.unmount()
  })

  it('single host and pair have their own introduction', async () => {
    const wrapper = await open()
    expect(dialog().textContent).toContain('Single introduction')
    expect(dialog().textContent).not.toContain('Pair introduction')
    expect(buttons()).toEqual(['Later', 'Start upgrade'])
    await wrapper.setProps({ status: pair })
    expect(dialog().textContent).toContain('Pair introduction')
    expect(dialog().textContent).toContain('VIP warning')
    expect(dialog().textContent).not.toContain('Single introduction')
    expect(buttons()).toEqual(['View what is new', 'Later', 'Start upgrade'])
    expect(versions()).toEqual([['Current version', '1.0'], ['New version', '2.0']])
    wrapper.unmount()
  })

  it('has no corner close button but Esc and the mask still close it', async () => {
    const wrapper = await open()
    expect(document.querySelector('.ant-modal-close')).toBeNull()
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    document.querySelector<HTMLElement>('.ant-modal-wrap')!.click()
    expect(wrapper.emitted('update:open')).toEqual([[false], [false]])
    wrapper.unmount()
  })

  it('asks for the code only when required', async () => {
    const wrapper = await open()
    await press('Start upgrade')
    expect(title()).toBe('Confirm the upgrade to 2.0')
    expect(dialog().textContent).toContain('Enter the password of root.')
    expect(buttons()).toEqual(['Cancel', 'Confirm upgrade'])
    expect(dialog().querySelectorAll('input')).toHaveLength(1)
    const password = field('Password')!
    expect([password.type, password.autocomplete]).toEqual(['password', 'current-password'])
    expect(document.activeElement).toBe(password)
    expect(button('Confirm upgrade')!.disabled).toBe(true)
    await fill('Password', FAKE_PASSWORD)
    await press('Confirm upgrade')
    expect(start.mock.calls).toEqual([['2.0', FAKE_PASSWORD, '']])

    await wrapper.setProps({ status: { ...single, codeRequired: true } })
    await press('Start upgrade')
    const code = field('Two-step code')!
    expect([code.placeholder, code.getAttribute('inputmode'), code.autocomplete, code.maxLength]).toEqual(['6 digits', 'numeric', 'one-time-code', 6])
    // 欄位下方沒有說明文字：提示只在 placeholder，欄位後面直接是按鈕列
    expect(dialog().textContent).not.toContain('6 digits')
    expect(code.nextElementSibling!.className).toBe('shell-upgrade-foot')
    await fill('Password', FAKE_PASSWORD)
    expect(button('Confirm upgrade')!.disabled).toBe(true)
    await enter('Password')
    expect(start).toHaveBeenCalledTimes(1)
    await fill('Two-step code', FAKE_CODE)
    await press('Confirm upgrade')
    expect(start.mock.calls[1]).toEqual(['2.0', FAKE_PASSWORD, FAKE_CODE])
    wrapper.unmount()
  })

  it('shows the error under the password and allows another try', async () => {
    start.mockRejectedValueOnce(new ApiError('Wrong name or password'))
    const wrapper = await open({ status: { ...single, codeRequired: true } })
    await press('Start upgrade')
    expect(field('Password')!.getAttribute('aria-invalid')).toBeNull()
    expect(field('Password')!.getAttribute('aria-describedby')).toBeNull()
    await fill('Password', FAKE_PASSWORD)
    await fill('Two-step code', FAKE_CODE)
    await press('Confirm upgrade')

    const password = field('Password')!
    const error = password.nextElementSibling!
    expect([error.textContent, error.getAttribute('role')]).toEqual(['Wrong name or password', 'alert'])
    expect([password.getAttribute('aria-invalid'), password.getAttribute('aria-describedby')]).toEqual(['true', error.id])
    expect(password.classList.contains('ant-input-status-error')).toBe(true)
    expect([password.value, field('Two-step code')!.value]).toEqual(['', ''])
    expect(document.activeElement).toBe(password)

    await fill('Password', FAKE_PASSWORD)
    await fill('Two-step code', FAKE_CODE)
    const second = deferred()
    start.mockReturnValueOnce(second.promise)
    await press('Confirm upgrade')
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    second.resolve()
    await flushPromises()
    expect(start).toHaveBeenCalledTimes(2)
    expect(title()).toBe('Online upgrade')
    wrapper.unmount()
  })

  it.each([['no backend message', new ApiError('', 502), 'Generic error'], ['another failure', new TypeError('raw detail'), 'Generic error'], ['an expired session', new SessionExpiredError('/adminPage/login'), undefined]] as const)('shows the right error for %s', async (_, reason, text) => {
    start.mockRejectedValueOnce(reason)
    const wrapper = await open()
    await press('Start upgrade')
    await fill('Password', FAKE_PASSWORD)
    await press('Confirm upgrade')
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(text)
    expect(dialog().textContent).not.toContain('raw detail')
    wrapper.unmount()
  })

  it('sends only once', async () => {
    const first = deferred()
    start.mockReturnValueOnce(first.promise)
    const wrapper = await open()
    await press('Start upgrade')
    await fill('Password', FAKE_PASSWORD)
    // 同一輪連按兩次，畫面還來不及停用按鈕
    const confirm = button('Confirm upgrade')!
    confirm.click()
    confirm.click()
    await flushPromises()
    expect(button('Confirm upgrade')!.disabled).toBe(true)
    // 已送出，取消不了
    expect(button('Cancel')!.disabled).toBe(true)
    await fill('Password', FAKE_PASSWORD)
    expect(button('Confirm upgrade')!.disabled).toBe(true)
    await enter('Password')
    // 關窗再開也不能在送出中重送
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await press('Start upgrade')
    await fill('Password', FAKE_PASSWORD)
    await enter('Password')
    expect(start).toHaveBeenCalledTimes(1)
    first.reject(new ApiError('Busy'))
    await flushPromises()
    expect(button('Confirm upgrade')!.disabled).toBe(false)
    wrapper.unmount()
  })

  it('clears the password and the code as soon as they are sent and keeps them nowhere', async () => {
    const pending = deferred()
    start.mockReturnValueOnce(pending.promise)
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name => vi.spyOn(console, name).mockImplementation(() => {}))
    const wrapper = await open({ status: { ...single, codeRequired: true } })
    await press('Start upgrade')
    await fill('Password', FAKE_PASSWORD)
    await fill('Two-step code', FAKE_CODE)
    await enter('Two-step code')
    expect(start).toHaveBeenCalledTimes(1)
    expect([field('Password')!.value, field('Two-step code')!.value]).toEqual(['', ''])
    pending.reject(new Error(FAKE_PASSWORD))
    await flushPromises()
    for (const secret of [FAKE_PASSWORD, FAKE_CODE]) {
      expect(document.documentElement.outerHTML).not.toContain(secret)
      expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(secret)
      expect(JSON.stringify(logs.map(log => log.mock.calls.map(call => call.map(String))))).not.toContain(secret)
    }
    logs.forEach(log => log.mockRestore())
    wrapper.unmount()
  })

  it('Enter sends the form but not while an input method is composing', async () => {
    const wrapper = await open()
    await press('Start upgrade')
    await enter('Password')
    expect(start).not.toHaveBeenCalled()
    await fill('Password', FAKE_PASSWORD)
    await enter('Password', { isComposing: true })
    await enter('Password', { keyCode: 229 })
    expect(start).not.toHaveBeenCalled()
    await enter('Password')
    expect(start).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it.each([['Start upgrade', 'Online upgrade', pair], ['Upgrade the primary node', 'Different versions', mixed]] as const)('cancel after "%s" goes back and clears the fields', async (name, before, status) => {
    start.mockRejectedValueOnce(new ApiError('Refused'))
    const wrapper = await open({ status: { ...status, codeRequired: true } })
    await press(name)
    await fill('Password', FAKE_PASSWORD)
    await fill('Two-step code', FAKE_CODE)
    await press('Confirm upgrade')
    await fill('Password', FAKE_PASSWORD)
    await fill('Two-step code', FAKE_CODE)
    await press('Cancel')
    expect(title()).toBe(before)
    expect(dialog().querySelector('input')).toBeNull()
    expect(document.activeElement).toBe(button(name))
    await press(name)
    expect([field('Password')!.value, field('Two-step code')!.value]).toEqual(['', ''])
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    wrapper.unmount()
  })

  it('reopening starts from the first screen with empty fields', async () => {
    start.mockRejectedValueOnce(new ApiError('Refused'))
    const wrapper = await open()
    await press('Start upgrade')
    await fill('Password', FAKE_PASSWORD)
    await press('Confirm upgrade')
    await fill('Password', FAKE_PASSWORD)
    await wrapper.setProps({ open: false })
    await flushPromises()
    // 關窗當下就清掉，不等下次打開
    expect(field('Password')?.value ?? '').toBe('')
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(title()).toBe('Online upgrade')
    await press('Start upgrade')
    expect(field('Password')!.value).toBe('')
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    wrapper.unmount()
  })

  it.each([['1.0', '2.0', '1.0', '2.0'], [null, '2.0', 'Unknown', '2.0'], ['1.0', null, '1.0', 'Unknown']] as const)('different versions show both nodes: %s and %s', async (primary, standby, primaryText, standbyText) => {
    const wrapper = await open({ status: { ...mixed, nodes: nodes(primary, standby) } })
    expect(title()).toBe('Different versions')
    expect(versions()).toEqual([['Primary node 192.0.2.1', primaryText], ['Standby node 192.0.2.2', standbyText]])
    expect(dialog().textContent).toContain('Lost contact')
    expect(dialog().querySelector('.ant-alert-warning')!.textContent).toBe('Only the primary node is upgraded')
    expect(dialog().querySelector('.ant-alert-warning')!.getAttribute('role')).toBe('note')
    for (const text of ['Pair introduction', 'VIP warning', 'Current version']) expect(dialog().textContent).not.toContain(text)
    expect(buttons()).toEqual(['Later', 'Upgrade the primary node'])
    await press('Upgrade the primary node')
    expect(title()).toBe('Confirm the upgrade to 2.0')
    expect(dialog().querySelector('.shell-upgrade-versions')).toBeNull()
    expect(dialog().querySelector('.ant-alert-warning')).toBeNull()
    wrapper.unmount()
  })

  it.each([['sync is not paused', { ...mixed, syncPaused: false }], ['both run the same version', { ...mixed, nodes: nodes('1.0', '1.0') }]] as const)('keeps the normal start screen when %s', async (_, status) => {
    const wrapper = await open({ status })
    expect(title()).toBe('Online upgrade')
    expect(buttons()).toEqual(['View what is new', 'Later', 'Start upgrade'])
    wrapper.unmount()
  })
})
