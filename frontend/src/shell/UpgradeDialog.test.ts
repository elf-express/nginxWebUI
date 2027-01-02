import { flushPromises, mount } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { ApiError, SessionExpiredError } from '../shared/http'
import { setShellMessages } from './i18n'
import UpgradeDialog from './UpgradeDialog.vue'
import { useUpgradeJob } from './upgradeJob'
import type { UpgradeNode, UpgradeStatus, UpgradeStep } from './types'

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
    props: { open: true, update: { version: '2.0', url: URL }, status: single, jobId: null, offline: false, lang: 'en_US', admin: { name: 'root', type: 0 }, currentVersion: '1.0', start, ...props },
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
afterEach(() => { vi.restoreAllMocks(); Modal.destroyAll(); document.body.innerHTML = ''; localStorage.clear(); sessionStorage.clear(); setShellMessages({}) })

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

  it.each(['Password', 'Two-step code'])('typing in "%s" again clears the last error', async name => {
    start.mockRejectedValueOnce(new ApiError('Refused'))
    const wrapper = await open({ status: { ...single, codeRequired: true } })
    await press('Start upgrade')
    await fill('Password', FAKE_PASSWORD)
    await fill('Two-step code', FAKE_CODE)
    await press('Confirm upgrade')
    expect(dialog().querySelector('[role="alert"]')!.textContent).toBe('Refused')
    await fill(name, '1')
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    expect(field('Password')!.getAttribute('aria-invalid')).toBeNull()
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
    // 有些瀏覽器組字中的 Enter 看起來和一般的一樣，只能靠組字事件判斷
    field('Password')!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await enter('Password')
    expect(start).not.toHaveBeenCalled()
    field('Password')!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await flushPromises()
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

/** 讀真的語系檔並解開跳脫字元，驗的是使用者看到的字 */
async function realMessages(filename: string): Promise<Record<string, string>> {
  const fsModule = 'node:fs'
  const { readFileSync } = await import(/* @vite-ignore */ fsModule) as { readFileSync: (file: string, encoding: string) => string }
  const dict: Record<string, string> = {}
  for (const line of readFileSync(`../src/main/resources/${filename}`, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([^#!\s=]+)\s*=\s*(.*)$/)
    if (match) dict[match[1]!] = match[2]!.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
  }
  return dict
}

describe('UpgradeDialog while following a job', () => {
  const PRIMARY = '192.0.2.1'
  const STANDBY = '192.0.2.2'
  const step = (key: string, state: UpgradeStep['state'], node: string | null = null, message: string | null = null): UpgradeStep => ({ key, node, state, message })
  const job = (init: Partial<UpgradeStatus>): UpgradeStatus => ({ ...single, jobId: 'job-1', state: 'running', from: '1.0', to: '2.0', ...init })
  const haJob = (init: Partial<UpgradeStatus>): UpgradeStatus => job({ nodes: nodes('1.0', '1.0'), ...init })
  const haSteps = (...states: UpgradeStep['state'][]): UpgradeStep[] => [
    step('backup', states[0]!), step('upgradeStandby', states[1]!, STANDBY), step('verifyStandby', states[2]!, STANDBY),
    step('upgradePrimary', states[3]!, PRIMARY), step('verifyPrimary', states[4]!, PRIMARY),
  ]
  const allDone = haSteps('done', 'done', 'done', 'done', 'done')
  const show = (status: UpgradeStatus | null, props: Partial<Props> = {}) => open({ status, jobId: 'job-1', ...props })
  const rows = () => Array.from(dialog().querySelectorAll('.shell-upgrade-steps > li')).map(row => Array.from(row.children).map(cell => cell.textContent))
  const tones = () => Array.from(dialog().querySelectorAll('.shell-upgrade-steps > li')).map(row => Array.from(row.children).map(cell => cell.className))
  const notices = () => Array.from(dialog().querySelectorAll('.ant-alert')).map(box => [/ant-alert-(info|warning|error|success)/.exec(box.className)![1], box.textContent])
  const english = () => realMessages('messages_en_US.properties').then(setShellMessages)
  const chinese = () => realMessages('messages_zh_TW.properties').then(setShellMessages)
  const NO_CHANGE = ['info', 'Nothing was changed. The websites work as before.']
  const RECONNECT = ['warning', 'Waiting to reconnect. The upgrade is still running. The latest progress is shown once the connection is back.']
  const KEEPS_GOING = ['info', 'Closing this window does not stop the upgrade. This window comes back by itself after the admin pages restart.']
  const RESULT_TEXT = /Upgraded to|Rolled back to|Not upgraded|needs manual work|Nothing was changed|Backup location/

  beforeEach(english)

  it('shows every step state', async () => {
    const wrapper = await show(job({ steps: [step('backup', 'done'), step('upgradeSelf', 'running'), step('verifySelf', 'waiting')] }))
    expect(title()).toBe('Upgrading to 2.0')
    expect(rows()).toEqual([['Done', 'Back up the database and settings'], ['In progress', 'Upgrade this host'], ['Waiting', 'Check that it works']])
    expect(tones()).toEqual([['ok', ''], ['now', 'now'], ['mut', '']])
    expect(notices()).toEqual([KEEPS_GOING])
    expect(buttons()).toEqual([])

    await wrapper.setProps({ status: haJob({ steps: haSteps('done', 'done', 'done', 'running', 'waiting') }) })
    expect(rows()).toEqual([
      ['Done', 'Back up the database and settings of both nodes'], ['Done', `Upgrade the standby node ${STANDBY}`],
      ['Done', 'Check the standby node and move the VIP to it'], ['In progress', `Upgrade the primary node ${PRIMARY}`],
      ['Waiting', 'Check the primary node and move the VIP back to it'],
    ])

    await wrapper.setProps({ status: haJob({ steps: [
      step('backup', 'done'), step('upgradeStandby', 'done', null, 'alreadyCurrent'), step('verifyStandby', 'done'), step('upgradePrimary', 'failed', null, 'start'),
      step('rollbackPrimary', 'restored', PRIMARY), step('rollbackStandby', 'running', STANDBY), step('constructor', 'running'),
    ] }) })
    // 步驟沒帶 IP 時依 role 補；不認識的步驟略過
    expect(rows()).toEqual([
      ['Done', 'Back up the database and settings of both nodes'], ['Done', `Upgrade the standby node ${STANDBY}: already on the new version`],
      ['Done', 'Check the standby node and move the VIP to it'], ['Failed', `Upgrade the primary node ${PRIMARY}: the new version could not start`],
      ['Restored', 'Roll the primary node back to 1.0'], ['In progress', 'Roll the standby node back to 1.0'],
    ])
    expect(tones().map(row => row[0])).toEqual(['ok', 'ok', 'ok', 'bad', 'ok', 'now'])
    wrapper.unmount()
  })

  it.each([['no status yet', null], ['the status of an older job', { ...single, jobId: 'job-0', state: 'success', to: '1.0', steps: [step('backup', 'done')] }], ['a service that looks missing', { ...single, installed: false }]] as const)('a started job shows empty progress with %s', async (_, status) => {
    const wrapper = await show(status as UpgradeStatus | null)
    expect(title()).toBe('Upgrading to 2.0')
    expect(rows()).toEqual([])
    expect(notices()).toEqual([KEEPS_GOING])
    expect(buttons()).toEqual([])
    expect(dialog().querySelector('a')).toBeNull()
    wrapper.unmount()
  })

  it('only shows reconnecting while offline', async () => {
    const wrapper = await show(haJob({ steps: haSteps('done', 'done', 'done', 'running', 'waiting') }), { offline: true })
    expect(title()).toBe('Upgrading to 2.0')
    expect(rows()).toHaveLength(5)
    expect(notices()).toEqual([RECONNECT])
    expect(dialog().textContent).not.toMatch(RESULT_TEXT)
    await wrapper.setProps({ status: null })
    expect([title(), rows(), notices()]).toEqual(['Upgrading to 2.0', [], [RECONNECT]])
    await wrapper.setProps({ offline: false, status: haJob({ state: 'failed', backupPath: '/backup/1', reason: 'rollback', steps: [step('upgradePrimary', 'failed', PRIMARY, 'start')] }) })
    expect(title()).toBe('The upgrade of the primary node failed and needs manual work')
    expect(rows()).toEqual([['Failed', `Upgrade the primary node ${PRIMARY}: the new version could not start`]])
    expect(notices()).toEqual([['error', 'Backup location: /backup/1']])
    wrapper.unmount()
  })

  it.each([
    ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['502', () => Promise.resolve(new Response('{}', { status: 502 }))],
    ['an HTML answer', () => Promise.resolve(new Response('<html>starting</html>', { status: 200 }))],
    ['an empty answer', () => Promise.resolve(new Response('{"success":true}', { status: 200 }))],
  ] as const)('only shows reconnecting while offline: %s', async (_, answer) => {
    const reply = (status: UpgradeStatus) => () => Promise.resolve(new Response(JSON.stringify({ success: true, obj: status })))
    const fetcher = vi.fn<() => Promise<Response>>(reply(haJob({ steps: haSteps('done', 'done', 'done', 'running', 'waiting') })))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('fetch', fetcher)
    const Host = defineComponent({
      setup() {
        const followed = useUpgradeJob({ enabled: () => true, hasUpdate: () => true, onFound: () => {} })
        return () => h(UpgradeDialog, {
          open: true, update: { version: '2.0', url: URL }, admin: { name: 'root', type: 0 }, currentVersion: '1.0', lang: 'en_US', start: followed.start,
          status: followed.status.value, jobId: followed.jobId.value, offline: followed.offline.value,
        })
      },
    })
    const wrapper = mount(Host, { attachTo: document.body })
    try {
      await vi.waitFor(() => expect(notices()).toEqual([KEEPS_GOING]))
      fetcher.mockImplementation(answer)
      await vi.advanceTimersByTimeAsync(2000)
      await vi.waitFor(() => expect(notices()).toEqual([RECONNECT]))
      expect(title()).toBe('Upgrading to 2.0')
      expect(rows().map(row => row[0])).toEqual(['Done', 'Done', 'Done', 'In progress', 'Waiting'])
      expect(buttons()).toEqual([])
      expect(dialog().textContent).not.toMatch(RESULT_TEXT)
      // 連回後才顯示原作業的結果
      fetcher.mockImplementation(reply(haJob({ state: 'failed', reason: 'rollback', backupPath: '/backup/1', steps: [step('upgradePrimary', 'failed', PRIMARY, 'start')] })))
      await vi.advanceTimersByTimeAsync(2000)
      await vi.waitFor(() => expect(notices()).toEqual([['error', 'Backup location: /backup/1']]))
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('rolled back shows step, reason and version', async () => {
    const wrapper = await show(haJob({ state: 'rolledBack', reason: 'health', steps: [
      step('backup', 'done'), step('upgradeStandby', 'failed', STANDBY, 'health'), step('verifyStandby', 'waiting'), step('upgradePrimary', 'waiting'),
      step('verifyPrimary', 'waiting'), step('rollbackStandby', 'restored', STANDBY),
    ] }))
    expect(title()).toBe('Upgrade failed. Rolled back to 1.0')
    expect(rows()).toEqual([
      ['Done', 'Back up the database and settings of both nodes'],
      ['Failed', `Upgrade the standby node ${STANDBY}: the health check failed after the new version started`], ['Restored', 'Roll the standby node back to 1.0'],
    ])
    const untouched = [['info', 'The primary node was not changed. The websites are not affected.']]
    expect(notices()).toEqual(untouched)
    expect(buttons()).toEqual(['View log', 'Close'])
    // 主節點的步驟根本不存在，也算沒有更動
    await wrapper.setProps({ status: haJob({ state: 'rolledBack', steps: [step('upgradeStandby', 'failed', STANDBY, 'start')] }) })
    expect(notices()).toEqual(untouched)
    // 主節點換過就不能這樣說
    await wrapper.setProps({ status: haJob({ state: 'rolledBack', steps: [step('upgradePrimary', 'failed', PRIMARY, 'start'), step('rollbackPrimary', 'restored', PRIMARY)] }) })
    expect(notices()).toEqual([])
    await wrapper.setProps({ status: job({ state: 'rolledBack', steps: [step('upgradeSelf', 'failed', null, 'start'), step('rollbackSelf', 'restored')] }) })
    expect(rows()).toEqual([['Failed', 'Upgrade this host: the new version could not start'], ['Restored', 'Roll this host back to 1.0']])
    expect(notices()).toEqual([])
    wrapper.unmount()
  })

  it('a rollback without the old version uses the current one', async () => {
    const wrapper = await show(job({ state: 'rolledBack', from: null, steps: [step('upgradeSelf', 'failed', null, 'start'), step('rollbackSelf', 'restored')] }))
    expect(title()).toBe('Upgrade failed. Rolled back to 1.0')
    expect(rows().at(-1)).toEqual(['Restored', 'Roll this host back to 1.0'])
    await wrapper.setProps({ status: haJob({ from: null, steps: [step('rollbackPrimary', 'running', PRIMARY), step('rollbackStandby', 'waiting', STANDBY)] }) })
    expect(rows().map(row => row[1])).toEqual(['Roll the primary node back to 1.0', 'Roll the standby node back to 1.0'])
    wrapper.unmount()
  })

  it('stopped never says rolled back', async () => {
    const wrapper = await show(job({ state: 'stopped', reason: 'pull', steps: [step('backup', 'failed', null, 'pull'), step('upgradeSelf', 'waiting'), step('verifySelf', 'waiting')] }))
    expect(title()).toBe('Not upgraded. Still on 1.0')
    expect(rows()).toEqual([['Failed', 'Back up the database and settings: the new image could not be downloaded']])
    expect(notices()).toEqual([NO_CHANGE])
    expect(buttons()).toEqual(['View log', 'Close'])
    expect(dialog().textContent).not.toMatch(/Rolled back/i)
    await wrapper.setProps({ status: haJob({ state: 'stopped', reason: 'vip', steps: haSteps('done', 'done', 'failed', 'waiting', 'waiting') }) })
    expect(title()).toBe('Not upgraded. Both nodes are still on 1.0')
    // 步驟沒帶原因時用整個作業的原因
    expect(rows()).toEqual([['Failed', 'Check the standby node and move the VIP to it: the VIP did not move in time']])
    expect(dialog().querySelector('.shell-upgrade-versions')).toBeNull()
    expect(dialog().textContent).not.toMatch(/Rolled back/i)
    // 沒有失敗的步驟時只剩原因
    await wrapper.setProps({ status: haJob({ state: 'stopped', reason: 'timeout', steps: haSteps('done', 'waiting', 'waiting', 'waiting', 'waiting') }) })
    expect(rows()).toEqual([['Failed', 'no answer within 30 minutes']])
    wrapper.unmount()
  })

  it.each([
    ['1.0', '2.0', [[`Primary node ${PRIMARY}`, '1.0'], [`Standby node ${STANDBY}`, '2.0']]],
    ['1.0', null, [[`Primary node ${PRIMARY}`, '1.0'], [`Standby node ${STANDBY}`, 'Unknown']]],
    [null, null, []],
  ] as const)('stopped with different versions shows both: %s and %s', async (primary, standby, expected) => {
    const wrapper = await show(haJob({ state: 'stopped', reason: 'vip', syncPaused: true, nodes: nodes(primary, standby), steps: [step('verifyStandby', 'failed', STANDBY, 'vip')] }))
    expect(title()).toBe('Not upgraded')
    expect(versions()).toEqual(expected)
    expect(dialog().textContent).not.toContain('Both nodes')
    expect(notices()).toEqual([NO_CHANGE])
    expect(buttons()).toEqual(['View log', 'Close'])
    wrapper.unmount()
  })

  it('a newer Compose file has its own screen', async () => {
    const stopped = { state: 'stopped', reason: 'compose', steps: [step('backup', 'failed', null, 'compose')] } as const
    const wrapper = await show(haJob({ ...stopped, steps: [...stopped.steps] }))
    expect(title()).toBe('Cannot upgrade to 2.0 from this page')
    expect(dialog().textContent).toContain('Update it on both hosts as described in the upgrade instructions')
    expect(rows()).toEqual([])
    expect(notices()).toEqual([NO_CHANGE])
    expect(buttons()).toEqual(['Close', 'View upgrade instructions'])
    expectReleaseLink('View upgrade instructions')
    await wrapper.setProps({ status: job({ ...stopped, steps: [...stopped.steps] }) })
    expect(dialog().textContent).toContain('Update it as described in the upgrade instructions')
    expect(dialog().textContent).not.toContain('both hosts')
    // 沒有新版資料就沒有連結可給
    await wrapper.setProps({ update: null })
    expect(title()).toBe('Cannot upgrade to 2.0 from this page')
    expect(buttons()).toEqual(['Close'])
    expect(dialog().querySelector('a')).toBeNull()
    wrapper.unmount()
  })

  const primaryFailed = [step('backup', 'done'), step('upgradeStandby', 'done', STANDBY), step('verifyStandby', 'done', STANDBY), step('upgradePrimary', 'failed', PRIMARY, 'start'), step('verifyPrimary', 'waiting')]
  const VIP = `The VIP stays on the standby node ${STANDBY}. The websites are still reachable.`
  const BACKUP = 'Backup location: /backup/20270102-0210'

  it('failed shows the step and backup location', async () => {
    const failed = (steps: UpgradeStep[], init: Partial<UpgradeStatus> = {}) => haJob({ state: 'failed', reason: 'rollback', backupPath: '/backup/20270102-0210', steps, ...init })
    const wrapper = await show(failed([...primaryFailed, step('rollbackPrimary', 'failed', PRIMARY, 'rollback')]))
    expect(title()).toBe('The upgrade of the primary node failed and needs manual work')
    expect(rows().slice(3)).toEqual([['Failed', `Upgrade the primary node ${PRIMARY}: the new version could not start`], ['Failed', 'Roll the primary node back to 1.0']])
    expect(notices()).toEqual([['error', `${VIP} ${BACKUP}`]])
    expect(buttons()).toEqual(['View log', 'Close'])

    // 備節點還沒確認正常、或 VIP 位置不確定：不能說網站仍可連線
    await wrapper.setProps({ status: failed([step('upgradePrimary', 'failed', PRIMARY, 'start')]) })
    expect(notices()).toEqual([['error', BACKUP]])
    await wrapper.setProps({ status: failed(primaryFailed, { reason: 'vip' }) })
    expect(notices()).toEqual([['error', BACKUP]])
    await wrapper.setProps({ status: failed([...primaryFailed, step('rollbackPrimary', 'failed', PRIMARY, 'vip')]) })
    expect(notices()).toEqual([['error', BACKUP]])

    // 主節點先失敗，但真正沒退回的是備節點：以退回失敗的那一台為準
    await wrapper.setProps({ status: failed([...primaryFailed, step('rollbackPrimary', 'restored', PRIMARY), step('rollbackStandby', 'failed', STANDBY, 'standbyLost')]) })
    expect(title()).toBe('The upgrade of the standby node failed and needs manual work')
    expect(rows().at(-1)).toEqual(['Failed', 'Roll the standby node back to 1.0: the standby node is unreachable'])
    expect(notices()).toEqual([['error', BACKUP]])

    await wrapper.setProps({ status: job({ state: 'failed', reason: 'rollback', steps: [step('upgradeSelf', 'failed', null, 'health'), step('rollbackSelf', 'failed', null, 'rollback')] }) })
    expect(title()).toBe('The upgrade failed and needs manual work')
    expect(notices()).toEqual([])
    await wrapper.setProps({ status: failed([]) })
    expect(title()).toBe('The upgrade failed and needs manual work')
    expect(rows()).toEqual([['Failed', 'the rollback failed']])
    wrapper.unmount()
  })

  // 不照契約的步驟：不列出來，也不能讓整個畫面壞掉
  const brokenSteps = [
    ['an unknown state', { key: 'verifyPrimary', node: PRIMARY, state: 'skipped', message: null }], ['a null state', { key: 'verifyPrimary', node: PRIMARY, state: null, message: null }],
    ['an inherited name as its state', { key: 'verifyPrimary', node: PRIMARY, state: 'constructor', message: null }], ['no key', { node: null, state: 'failed', message: null }], ['nothing at all', null],
  ] as const
  it.each(brokenSteps)('a step with %s is left out and the others stay', async (_, broken) => {
    const mix = (steps: UpgradeStep[]) => [broken as unknown as UpgradeStep, ...steps, broken as unknown as UpgradeStep]
    const wrapper = await show(haJob({ steps: mix([step('backup', 'done'), step('upgradeStandby', 'running', STANDBY)]) }))
    expect(rows()).toEqual([['Done', 'Back up the database and settings of both nodes'], ['In progress', `Upgrade the standby node ${STANDBY}`]])
    expect(notices()).toEqual([KEEPS_GOING])
    await wrapper.setProps({ status: haJob({ state: 'failed', reason: 'rollback', backupPath: '/backup/20270102-0210', steps: mix([...primaryFailed, step('rollbackPrimary', 'failed', PRIMARY, 'rollback')]) }) })
    expect(title()).toBe('The upgrade of the primary node failed and needs manual work')
    expect(rows()).toEqual([
      ['Done', 'Back up the database and settings of both nodes'], ['Done', `Upgrade the standby node ${STANDBY}`], ['Done', 'Check the standby node and move the VIP to it'],
      ['Failed', `Upgrade the primary node ${PRIMARY}: the new version could not start`], ['Failed', 'Roll the primary node back to 1.0'],
    ])
    expect(notices()).toEqual([['error', `${VIP} ${BACKUP}`]])
    wrapper.unmount()
  })

  it('a step that is left out still counts against a reassuring sentence', async () => {
    const odd = (key: string, message: string | null) => ({ key, node: PRIMARY, state: 'skipped', message }) as unknown as UpgradeStep
    const wrapper = await show(haJob({ state: 'failed', reason: 'rollback', backupPath: '/backup/20270102-0210', steps: [...primaryFailed, odd('verifyPrimary', 'vip')] }))
    expect(notices()).toEqual([['error', BACKUP]])
    await wrapper.setProps({ status: haJob({ state: 'rolledBack', steps: [step('upgradeStandby', 'failed', STANDBY, 'start'), odd('upgradePrimary', null)] }) })
    expect(title()).toBe('Upgrade failed. Rolled back to 1.0')
    expect(notices()).toEqual([])
    wrapper.unmount()
  })

  it.each(['vip', 'standbyLost', 'vipNotMoved', 'constructor'])('does not say where the VIP is after "%s"', async code => {
    const failed = (reason: string | null, message: string | null) => haJob({ state: 'failed', reason, backupPath: '/backup/20270102-0210', steps: [...primaryFailed, step('rollbackPrimary', 'failed', PRIMARY, message)] })
    const wrapper = await show(failed(code, 'rollback'))
    expect(notices()).toEqual([['error', BACKUP]])
    await wrapper.setProps({ status: failed('rollback', code) })
    expect(notices()).toEqual([['error', BACKUP]])
    // 沒有原因不算
    await wrapper.setProps({ status: failed(null, null) })
    expect(notices()).toEqual([['error', `${VIP} ${BACKUP}`]])
    wrapper.unmount()
  })

  it('a failed rollback without step reasons is not blamed on the upgrade step', async () => {
    const steps = [step('upgradePrimary', 'failed', PRIMARY), step('rollbackPrimary', 'failed', PRIMARY)]
    const wrapper = await show(haJob({ state: 'failed', reason: 'rollback', steps }))
    expect(rows()).toEqual([['Failed', `Upgrade the primary node ${PRIMARY}`], ['Failed', 'Roll the primary node back to 1.0']])
    // 其他原因照舊接在第一個失敗的步驟
    await wrapper.setProps({ status: haJob({ state: 'failed', reason: 'health', steps }) })
    expect(rows()).toEqual([['Failed', `Upgrade the primary node ${PRIMARY}: the health check failed after the new version started`], ['Failed', 'Roll the primary node back to 1.0']])
    wrapper.unmount()
  })

  it('writes the failure in Chinese without extra spaces', async () => {
    await chinese()
    const wrapper = await show(haJob({ state: 'failed', reason: 'rollback', backupPath: '/backup/1', steps: [...primaryFailed, step('rollbackPrimary', 'failed', PRIMARY)] }), { lang: 'zh_TW' })
    expect(title()).toBe('主節點升級失敗，需要人工處理')
    expect(rows().slice(3)).toEqual([['失敗', `升級主節點 ${PRIMARY}：新版無法啟動`], ['失敗', '主節點退回 1.0']])
    expect(notices()).toEqual([['error', `VIP 留在備節點 ${STANDBY}，網站仍可連線。備份位置：/backup/1`]])
    wrapper.unmount()
  })

  it.each([false, true])('names the node whose backup failed (primary listed first: %s)', async primaryFirst => {
    await chinese()
    const both: UpgradeNode[] = [{ ip: '192.168.25.182', role: 'standby', version: '1.0' }, { ip: '192.168.25.181', role: 'primary', version: '1.0' }]
    if (primaryFirst) both.reverse()
    const failedBackup = (node: string | null, message: string) => haJob({ state: 'stopped', reason: message, nodes: both, steps: [step('backup', 'failed', node, message)] })
    const wrapper = await show(failedBackup('192.168.25.181', 'space'), { lang: 'zh_TW' })
    expect(title()).toBe('沒有升級，兩台都維持 1.0')
    expect(rows()).toEqual([['失敗', '備份主節點 192.168.25.181：可用空間不足']])
    await wrapper.setProps({ status: failedBackup('192.168.25.182', 'space') })
    expect(rows()).toEqual([['失敗', '備份備節點 192.168.25.182：可用空間不足']])
    // 備節點沒有給原因時後端用 standbyPrepare
    await wrapper.setProps({ status: failedBackup('192.168.25.182', 'standbyPrepare') })
    expect(rows()).toEqual([['失敗', '備份備節點 192.168.25.182：備節點沒有準備好']])
    for (const unknown of [null, '192.168.25.199']) {
      await wrapper.setProps({ status: failedBackup(unknown, 'backup') })
      expect(rows()).toEqual([['失敗', '備份兩台的資料庫與設定：備份失敗']])
    }
    wrapper.unmount()
  })

  const OLD = ['warning', 'The upgrade service did not change to the new version. The websites are not affected. The log shows the reason.']
  const OLD_PRIMARY = ['warning', 'The upgrade service of the primary node did not change to the new version. The websites are not affected. The log shows the reason.']
  const LOST = ['warning', 'Could not confirm the final result on the standby node.']
  const singleSteps = [step('backup', 'done'), step('upgradeSelf', 'done'), step('verifySelf', 'done')]
  it.each([
    ['single host', job({ warnings: ['upgraderOld'], steps: singleSteps }), [OLD]],
    ['only the primary node', haJob({ warnings: ['upgraderOldPrimary'], nodes: nodes('2.0', '2.0'), steps: allDone }), [OLD_PRIMARY]],
    ['only the standby node', haJob({ warnings: ['upgraderOld'], nodes: nodes('2.0', '2.0'), steps: allDone }), [OLD]],
    ['both nodes', haJob({ warnings: ['upgraderOld'], nodes: nodes('2.0', '2.0'), steps: allDone, reason: null }), [OLD]],
    ['an unclear source', haJob({ warnings: ['upgraderOld'], nodes: nodes('2.0', null), steps: allDone }), [OLD]],
    ['a confirmation that was not delivered', haJob({ warnings: ['confirmLost'], nodes: nodes('2.0', null), syncPaused: true, steps: allDone }), [LOST]],
    ['an answered confirmation whose result timed out', haJob({ warnings: ['confirmLost'], nodes: nodes('2.0', '2.0'), steps: allDone }), [LOST]],
    ['an old service and a lost confirmation', haJob({ warnings: ['upgraderOld', 'confirmLost'], nodes: nodes('2.0', null), steps: allDone }), [OLD, LOST]],
    ['the same two the other way round', haJob({ warnings: ['confirmLost', 'upgraderOld'], nodes: nodes('2.0', null), steps: allDone }), [LOST, OLD]],
  ] as const)('success keeps its warnings: %s', async (name, status, expected) => {
    const wrapper = await show({ ...status, state: 'success' })
    expect(title()).toBe('Upgraded to 2.0')
    expect(rows().map(row => row[0])).toEqual(status.steps.map(() => 'Done'))
    expect(notices()).toEqual(expected)
    expect(buttons()).toEqual(['View log', 'Close'])
    expect(dialog().textContent).not.toMatch(/High availability works normally|failed|Rolled back|Not upgraded|manual work/i)
    if (name !== 'only the primary node') expect(dialog().textContent).not.toContain('service of the primary node')
    wrapper.unmount()
  })

  it('success without warnings only needs to be closed', async () => {
    const wrapper = await show(haJob({ state: 'success', nodes: nodes('2.0', '2.0'), steps: allDone }))
    expect(title()).toBe('Upgraded to 2.0')
    expect(notices()).toEqual([['info', 'The primary node and the standby node both run 2.0. High availability works normally.']])
    expect(buttons()).toEqual(['Close'])
    await wrapper.setProps({ status: job({ state: 'success', steps: singleSteps }) })
    expect(notices()).toEqual([])
    expect(buttons()).toEqual(['Close'])
    wrapper.unmount()
  })

  it('unknown reasons have a text', async () => {
    const wrapper = await show(job({ state: 'stopped', reason: 'pull', steps: [step('backup', 'failed', null, 'toString')] }))
    expect(rows()).toEqual([['Failed', 'Back up the database and settings: unknown reason']])
    await wrapper.setProps({ status: job({ state: 'stopped', reason: 'brandNewCode', steps: [] }) })
    expect(rows()).toEqual([['Failed', 'unknown reason']])
    await wrapper.setProps({ status: job({ state: 'stopped', reason: null, steps: [] }) })
    expect(rows()).toEqual([['Failed', 'unknown reason']])
    await wrapper.setProps({ status: job({ state: 'success', warnings: ['constructor'], steps: singleSteps }) })
    expect(notices()).toEqual([['warning', 'unknown reason']])
    wrapper.unmount()
  })

  it('every code uses its own key', async () => {
    const reasons = ['alreadyCurrent', 'space', 'pull', 'compose', 'backup', 'start', 'health', 'vip', 'rollback', 'interrupted', 'timeout', 'standbyPrepare', 'standbyLost', 'unknown']
    const warnings = ['upgraderOld', 'upgraderOldPrimary', 'confirmTimeout', 'confirmLost']
    const dict = await realMessages('messages_en_US.properties')
    const key = (prefix: string, code: string) => `shellStr.${prefix}${code[0]!.toUpperCase()}${code.slice(1)}`
    expect(Object.keys(dict).filter(name => /^shellStr\.upgradeReason[A-Z]/.test(name)).sort()).toEqual(reasons.map(code => key('upgradeReason', code)).sort())
    expect(Object.keys(dict).filter(name => /^shellStr\.upgradeWarn[A-Z]/.test(name)).sort()).toEqual(warnings.map(code => key('upgradeWarn', code)).sort())
    const wrapper = await show(null)
    for (const code of reasons) {
      await wrapper.setProps({ status: job({ steps: [step('upgradeSelf', 'failed', null, code)] }) })
      expect(rows(), code).toEqual([['Failed', `Upgrade this host: ${dict[key('upgradeReason', code)]}`]])
    }
    await wrapper.setProps({ status: job({ state: 'success', warnings, steps: singleSteps }) })
    expect(notices()).toEqual(warnings.map(code => ['warning', dict[key('upgradeWarn', code)]]))
    wrapper.unmount()
  })

  const esc = async () => { dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })); await flushPromises() }
  const mask = async () => { document.querySelector<HTMLElement>('.ant-modal-wrap')!.click(); await flushPromises() }
  const log = () => Array.from(dialog().querySelectorAll('a')).find(link => link.textContent === 'View log')!
  it.each([
    ['the button', () => press('Close')], ['Esc', esc], ['the mask', mask],
    ['the log link', async () => { log().addEventListener('click', event => event.preventDefault()); log().click(); await flushPromises() }],
  ] as const)('closing a result with %s counts as seen', async (_, close) => {
    const wrapper = await show(job({ state: 'stopped', reason: 'pull', steps: [step('backup', 'failed', null, 'pull')] }))
    expect([log().getAttribute('href'), log().getAttribute('target')]).toEqual(['/adminPage/operateLog', null])
    await close()
    expect(wrapper.emitted('dismiss')).toHaveLength(1)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it.each([['progress', false], ['offline', true]] as const)('closing during %s does not forget the job', async (_, offline) => {
    const wrapper = await show(job({ steps: [step('backup', 'running')] }), { offline })
    await esc()
    await mask()
    expect(wrapper.emitted('update:open')).toEqual([[false], [false]])
    expect(wrapper.emitted('dismiss')).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps the result on screen while the window closes', async () => {
    const wrapper = await show(job({ state: 'success', steps: singleSteps }))
    await wrapper.setProps({ open: false, jobId: null })
    expect(document.querySelector('.ant-modal-title')!.textContent).toBe('Upgraded to 2.0')
    await wrapper.setProps({ open: true })
    expect(title()).toBe('Online upgrade')
    wrapper.unmount()
  })

  it('a job that appears on the password screen takes over and clears the fields', async () => {
    const wrapper = await open()
    await press('Start upgrade')
    await fill('Password', FAKE_PASSWORD)
    await wrapper.setProps({ jobId: 'job-1', status: job({ steps: [step('backup', 'running')] }) })
    await flushPromises()
    expect(title()).toBe('Upgrading to 2.0')
    expect(dialog().querySelector('input')).toBeNull()
    // 輸入框不見了，焦點要留在視窗裡，Esc 才有效
    expect(dialog().contains(document.activeElement)).toBe(true)
    // 接到焦點的容器要有角色和名稱，螢幕閱讀器才知道到了哪裡
    expect(document.activeElement!.getAttribute('role')).toBe('group')
    expect(document.activeElement!.getAttribute('aria-label')).toBe('Upgrading to 2.0')
    await wrapper.setProps({ jobId: null, status: single })
    expect(title()).toBe('Online upgrade')
    await press('Start upgrade')
    expect(field('Password')!.value).toBe('')
    wrapper.unmount()
  })

  it('pressing the confirm button hands the focus to the progress', async () => {
    const jobId = ref<string | null>(null)
    const answer = deferred()
    const Host = defineComponent(() => () => h(UpgradeDialog, {
      open: true, update: { version: '2.0', url: URL }, status: jobId.value ? job({ steps: [step('backup', 'running')] }) : single, jobId: jobId.value,
      offline: false, lang: 'en_US', admin: { name: 'root', type: 0 }, currentVersion: '1.0',
      start: async () => { await answer.promise; jobId.value = 'job-1' },
    }))
    const wrapper = mount(Host, { attachTo: document.body })
    await flushPromises()
    await press('Start upgrade')
    await fill('Password', FAKE_PASSWORD)
    button('Confirm upgrade')!.focus()
    await press('Confirm upgrade')
    expect(title()).toBe('Confirm the upgrade to 2.0')
    answer.resolve()
    await flushPromises()
    expect(title()).toBe('Upgrading to 2.0')
    expect(document.activeElement).toBe(dialog().querySelector('.shell-upgrade-job'))
    wrapper.unmount()
  })

  it('opening straight on a job leaves the focus to the dialog itself', async () => {
    const wrapper = await show(job({ steps: [step('backup', 'running')] }), { open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(title()).toBe('Upgrading to 2.0')
    expect(document.activeElement).not.toBe(dialog().querySelector('.shell-upgrade-job'))
    wrapper.unmount()
  })

  it('announces changes once and leaves unchanged progress alone', async () => {
    const status = haJob({ steps: haSteps('done', 'running', 'waiting', 'waiting', 'waiting') })
    const wrapper = await show(status)
    const live = dialog().querySelector('[aria-live="polite"]')!
    expect(live.contains(dialog().querySelector('.shell-upgrade-steps'))).toBe(true)
    expect(live.contains(dialog().querySelector('.ant-alert'))).toBe(true)
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    const changes = vi.fn()
    const observer = new MutationObserver(changes)
    observer.observe(live, { subtree: true, childList: true, characterData: true, attributes: true })
    await wrapper.setProps({ status: structuredClone(status) })
    await flushPromises()
    expect(changes).not.toHaveBeenCalled()
    await wrapper.setProps({ status: haJob({ steps: haSteps('done', 'done', 'running', 'waiting', 'waiting') }) })
    await flushPromises()
    expect(changes).toHaveBeenCalled()
    observer.disconnect()
    wrapper.unmount()
  })

  it('a limited account never sees a job', async () => {
    const wrapper = await show(job({ steps: [step('backup', 'running')] }), { admin: { name: 'limited', type: 1 } })
    expect(title()).toBe('Online upgrade')
    expect(dialog().textContent).toContain('Only a super administrator can upgrade.')
    wrapper.unmount()
  })
})
