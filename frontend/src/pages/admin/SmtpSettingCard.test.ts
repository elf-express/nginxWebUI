import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchMailSetting, fetchNginxStatus, saveMailSetting, saveNginxStatus, sendTestMail } from '../../shared/mail'
import SmtpSettingCard from './SmtpSettingCard.vue'

vi.mock('../../shared/mail', async original => ({
  ...await original<typeof import('../../shared/mail')>(),
  fetchMailSetting: vi.fn(), fetchNginxStatus: vi.fn(), saveMailSetting: vi.fn(), saveNginxStatus: vi.fn(), sendTestMail: vi.fn(),
}))
enableAutoUnmount(afterEach)

const setting = {
  mail_host: 'smtp.local', mail_port: '25', mail_from: 'a@b.c', mail_user: 'u', mail_ssl: 'true', mail_interval: '5', mail_passSet: true,
}
const saved = {
  mail_host: 'smtp.local', mail_port: '25', mail_from: 'a@b.c', mail_user: 'u', mail_ssl: 'true', mail_interval: '5', mail_pass: '',
}

beforeEach(() => {
  vi.resetAllMocks()
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => style(element))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  setMessages({ 'commonStr.error': '錯誤', 'mailStr.testFailed': 'FAILED {0}' })
  vi.mocked(fetchMailSetting).mockResolvedValue(setting)
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'ops@b.c', monitor: true })
})
afterEach(() => {
  Modal.destroyAll()
  document.body.innerHTML = ''
  setMessages({})
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open() {
  // 確認視窗要真的跑完收起的流程
  const wrapper = mount(SmtpSettingCard, { attachTo: document.body, global: { stubs: { transition: false } } })
  await flushPromises()
  return wrapper
}
const byId = (id: string) => document.getElementById(id) as HTMLInputElement
const button = (id: string) => byId(id) as unknown as HTMLButtonElement
async function type(id: string, value: string) {
  byId(id).value = value
  byId(id).dispatchEvent(new Event('input'))
  await flushPromises()
}
async function click(id: string) {
  byId(id).click()
  await flushPromises()
}
const loading = (id: string) => byId(id).classList.contains('ant-btn-loading')
const invalidFields = () => [...document.querySelectorAll('[aria-invalid="true"]')].map(el => el.id)
const describedBy = (id: string) => (byId(id).getAttribute('aria-describedby') ?? '').split(' ').map(ref => byId(ref)?.textContent)
const result = () => byId('smtp-alert')
const notSaved = () => [...result().querySelectorAll('li')].map(el => el.textContent)
const confirmButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal-confirm button')]
  .find(el => el.textContent === label)!
async function pressTest() {
  button('smtp-test').focus()
  await click('smtp-test')
}
/** wait：開啟動畫跑完前就按提交時，antd 不會自己把焦點還給按鈕 */
async function confirmTest(wait = 0) {
  await pressTest()
  if (wait) await new Promise(resolve => setTimeout(resolve, wait))
  confirmButton('commonStr.submit').click()
  await flushPromises()
}
/** 確認視窗收起後焦點才會移到結果或按鈕 */
const confirmClosed = () => vi.waitFor(() => expect(document.querySelector('.ant-modal-confirm')).toBeNull())

it('shows the loading state until both settings arrive', async () => {
  let finish!: (value: { mail: string; monitor: boolean }) => void
  vi.mocked(fetchNginxStatus).mockReturnValue(new Promise(resolve => { finish = resolve }))
  await open()
  const card = byId('smtp-card')
  expect(card.getAttribute('aria-busy')).toBe('true')
  expect(card.textContent).toContain('mailStr.loading')
  expect(byId('mail_host')).toBeNull()
  finish({ mail: '', monitor: false })
  await flushPromises()
  expect(card.hasAttribute('aria-busy')).toBe(false)
  expect(card.textContent).not.toContain('mailStr.loading')
  expect(byId('mail_host').value).toBe('smtp.local')
})

it('is a focusable region named by its title', async () => {
  await open()
  const card = byId('smtp-card')
  expect(card.getAttribute('tabindex')).toBe('-1')
  expect(card.getAttribute('role')).toBe('region')
  expect(byId(card.getAttribute('aria-labelledby')!).textContent).toBe('mailStr.settingTitle')
})

it.each([
  ['the SMTP settings', fetchMailSetting],
  ['the recipients', fetchNginxStatus],
])('shows an error and loads again on retry when %s cannot be read', async (_, request) => {
  vi.mocked(request).mockRejectedValueOnce(new ApiError('無接口權限'))
  await open()
  const error = byId('smtp-error')
  expect(error.getAttribute('role')).toBe('alert')
  expect(error.textContent).toContain('mailStr.loadFailed')
  expect(document.activeElement).toBe(error)
  expect(byId('mail_host')).toBeNull()
  expect(byId('smtp-card').hasAttribute('aria-busy')).toBe(false)
  expect(button('smtp-retry').textContent).toBe('commonStr.retry')
  await click('smtp-retry')
  expect(byId('smtp-error')).toBeNull()
  expect(byId('mail_host').value).toBe('smtp.local')
  expect(byId('mail_recipient').value).toBe('ops@b.c')
  expect(document.activeElement).toBe(byId('smtp-card'))
})

it('leaves an expired session to the shared request code', async () => {
  vi.mocked(fetchMailSetting).mockRejectedValue(new SessionExpiredError())
  await open()
  expect(byId('smtp-error')).toBeNull()
})

it('shows the saved values in the design order with an empty password', async () => {
  const wrapper = await open()
  expect(wrapper.findAll('label').map(el => el.attributes('for'))).toEqual([
    'mail_host', 'mail_port', 'mail_from', 'mail_user', 'mail_pass', 'mail_ssl', 'mail_interval', 'mail_recipient',
  ])
  expect(['mail_host', 'mail_port', 'mail_from', 'mail_user', 'mail_pass', 'mail_interval', 'mail_recipient'].map(id => byId(id).value))
    .toEqual(['smtp.local', '25', 'a@b.c', 'u', '', '5', 'ops@b.c'])
  expect(byId('mail_pass').type).toBe('password')
  expect(byId('mail_pass').getAttribute('autocomplete')).toBe('new-password')
  expect(describedBy('mail_pass')).toEqual(['mailStr.passSet'])
  expect(byId('mail_recipient').placeholder).toBe('remoteStr.mailMany')
  expect(byId('mail_master').getAttribute('aria-checked')).toBe('true')
  expect(byId('mail_master').getAttribute('aria-label')).toBe('mailStr.masterSwitch')
  expect(button('smtp-save').textContent).toBe('aiStr.save')
  expect(button('smtp-test').textContent).toBe('remoteStr.testMail')
})

it('shows missing settings as blank, SSL on and no password', async () => {
  vi.mocked(fetchMailSetting).mockResolvedValue({ mail_passSet: false } as never)
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: '', monitor: false })
  const wrapper = await open()
  expect(byId('mail_host').value).toBe('')
  expect(byId('mail_interval').value).toBe('')
  expect(describedBy('mail_pass')).toEqual(['mailStr.passUnset'])
  expect(wrapper.get('.ant-select-selection-item').attributes('title')).toBe('commonStr.open')
  expect(byId('mail_master').getAttribute('aria-checked')).toBe('false')
})

it('reveals the typed password with a keyboard-reachable button', async () => {
  const wrapper = await open()
  const toggle = wrapper.get('button[aria-label="loginStr.showPass"]')
  expect(toggle.attributes('tabindex')).toBeUndefined()
  expect(toggle.attributes('aria-pressed')).toBe('false')
  await toggle.trigger('click')
  expect(toggle.attributes('aria-pressed')).toBe('true')
  expect(byId('mail_pass').type).toBe('text')
})

it('saves the SMTP settings first, then the recipients and the switch', async () => {
  await open()
  await type('mail_host', 'smtp2.local')
  await type('mail_interval', '10')
  await type('mail_pass', 'secret')
  await type('mail_recipient', '  a@b.c, d@e.f ')
  await click('mail_master')
  await click('smtp-save')
  expect(saveMailSetting).toHaveBeenCalledExactlyOnceWith({ ...saved, mail_host: 'smtp2.local', mail_interval: '10', mail_pass: 'secret' })
  expect(saveNginxStatus).toHaveBeenCalledExactlyOnceWith('a@b.c, d@e.f', false)
  expect(vi.mocked(saveMailSetting).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(saveNginxStatus).mock.invocationCallOrder[0])
  expect(result().getAttribute('role')).toBe('status')
  expect(result().classList).toContain('ant-alert-success')
  expect(result().textContent).toBe('mailStr.saved')
})

it('clears a new password after saving and shows it as set', async () => {
  vi.mocked(fetchMailSetting).mockResolvedValue({ ...setting, mail_passSet: false })
  await open()
  await type('mail_pass', 'secret')
  await click('smtp-save')
  expect(byId('mail_pass').value).toBe('')
  expect(describedBy('mail_pass')).toEqual(['mailStr.passSet'])
})

it('hides the password again once it is saved', async () => {
  const wrapper = await open()
  const toggle = wrapper.get('button[aria-label="loginStr.showPass"]')
  await toggle.trigger('click')
  await type('mail_pass', 'secret')
  vi.mocked(saveMailSetting).mockRejectedValueOnce(new ApiError('boom'))
  await click('smtp-save')
  expect(byId('mail_pass').type).toBe('text')
  await click('smtp-save')
  expect(byId('mail_pass').value).toBe('')
  expect(byId('mail_pass').type).toBe('password')
  expect(toggle.attributes('aria-pressed')).toBe('false')
})

it.each(['', '   '])('a blank password is kept and the result says so ("%s")', async pass => {
  await open()
  await type('mail_pass', pass)
  await click('smtp-save')
  expect(saveMailSetting).toHaveBeenCalledWith({ ...saved, mail_pass: pass })
  expect(result().textContent).toContain('mailStr.saved')
  expect(result().textContent).toContain('mailStr.passKept')
})

it('names the part that was not saved', async () => {
  await open()
  await type('mail_host', 'smtp2.local')
  await type('mail_recipient', 'new@b.c')
  vi.mocked(saveMailSetting).mockRejectedValueOnce(new ApiError('boom'))
  await click('smtp-save')
  expect(saveNginxStatus).toHaveBeenCalledTimes(1)
  expect(result().classList).toContain('ant-alert-warning')
  expect(result().getAttribute('role')).toBe('alert')
  expect(result().textContent).toContain('mailStr.savePartial')
  expect(notSaved()).toEqual(['mailStr.smtpNotSaved'])
  expect(document.activeElement).toBe(result())

  vi.mocked(saveNginxStatus).mockRejectedValueOnce(new ApiError('boom'))
  await click('smtp-save')
  expect(result().textContent).toContain('mailStr.savePartial')
  expect(notSaved()).toEqual(['mailStr.recipientsSwitchNotSaved'])
  expect(document.activeElement).toBe(result())
  expect(byId('mail_host').value).toBe('smtp2.local')
  expect(byId('mail_recipient').value).toBe('new@b.c')
})

it('keeps the password only when the SMTP part was not saved', async () => {
  vi.mocked(fetchMailSetting).mockResolvedValue({ ...setting, mail_passSet: false })
  await open()
  await type('mail_pass', 'secret')
  vi.mocked(saveMailSetting).mockRejectedValueOnce(new ApiError('boom'))
  await click('smtp-save')
  expect(byId('mail_pass').value).toBe('secret')
  expect(describedBy('mail_pass')).toEqual(['mailStr.passUnset'])
  vi.mocked(saveNginxStatus).mockRejectedValueOnce(new ApiError('boom'))
  await click('smtp-save')
  expect(byId('mail_pass').value).toBe('')
  expect(describedBy('mail_pass')).toEqual(['mailStr.passSet'])
})

it('shows one general error and keeps the input when nothing was saved', async () => {
  vi.mocked(saveMailSetting).mockRejectedValue(new ApiError('boom'))
  vi.mocked(saveNginxStatus).mockRejectedValue(new ApiError('boom'))
  await open()
  await type('mail_host', 'smtp2.local')
  await type('mail_recipient', 'new@b.c')
  await click('smtp-save')
  expect(saveNginxStatus).toHaveBeenCalledTimes(1)
  expect(result().classList).toContain('ant-alert-error')
  expect(result().getAttribute('role')).toBe('alert')
  expect(result().textContent).toBe('commonStr.requestFailed')
  expect(document.activeElement).toBe(result())
  expect(byId('mail_host').value).toBe('smtp2.local')
  expect(byId('mail_recipient').value).toBe('new@b.c')
  expect(byId('mail_master').getAttribute('aria-checked')).toBe('true')
})

it('shows no result when the session expires while saving', async () => {
  vi.mocked(saveMailSetting).mockRejectedValue(new SessionExpiredError())
  await open()
  await click('smtp-save')
  expect(result()).toBeNull()
})

it.each(['mail_host', 'mail_port', 'mail_from', 'mail_user', 'mail_interval'])('sends nothing while %s is blank', async id => {
  await open()
  await type(id, id === 'mail_interval' ? '' : '  ')
  // 只關開關也一樣整筆不存
  await click('mail_master')
  await click('smtp-save')
  expect(saveMailSetting).not.toHaveBeenCalled()
  expect(saveNginxStatus).not.toHaveBeenCalled()
  expect(invalidFields()).toEqual([id])
  expect(describedBy(id)).toEqual(['mailStr.noFill', 'mailStr.noFill'])
  expect(result().classList).toContain('ant-alert-warning')
  expect(document.activeElement).toBe(byId(id))
  await type(id, '7')
  expect(invalidFields()).toEqual([])
  expect(result()).toBeNull()
})

it('requires a password that was never set', async () => {
  vi.mocked(fetchMailSetting).mockResolvedValue({ ...setting, mail_passSet: false })
  await open()
  await type('mail_pass', '  ')
  await click('smtp-save')
  expect(saveMailSetting).not.toHaveBeenCalled()
  expect(saveNginxStatus).not.toHaveBeenCalled()
  expect(invalidFields()).toEqual(['mail_pass'])
  expect(describedBy('mail_pass')).toEqual(['mailStr.noFill', 'mailStr.noFill'])
  expect(document.activeElement).toBe(byId('mail_pass'))
})

it('needs recipients before the switch can be saved as on', async () => {
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: '', monitor: false })
  await open()
  await click('mail_master')
  expect(byId('mail_master').getAttribute('aria-checked')).toBe('true')
  expect(invalidFields()).toEqual([])
  await click('smtp-save')
  expect(saveMailSetting).not.toHaveBeenCalled()
  expect(saveNginxStatus).not.toHaveBeenCalled()
  expect(invalidFields()).toEqual(['mail_recipient'])
  expect(describedBy('mail_recipient')).toEqual(['mailStr.needRecipient'])
  expect(result()).toBeNull()
  expect(document.activeElement).toBe(byId('mail_recipient'))
  await type('mail_recipient', 'a@b.c')
  expect(invalidFields()).toEqual([])
})

it.each([
  ['', []],
  ['abc', ['mail_recipient']],
])('turning the switch off only clears the need for recipients ("%s")', async (recipient, left) => {
  await open()
  await type('mail_recipient', recipient)
  await click('smtp-save')
  expect(invalidFields()).toEqual(['mail_recipient'])
  await click('mail_master')
  expect(byId('mail_master').getAttribute('aria-checked')).toBe('false')
  expect(invalidFields()).toEqual(left)
})

it.each([true, false])('rejects malformed recipients with the switch %s', async monitor => {
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'a@b.c,,d@e.f', monitor })
  await open()
  await click('smtp-save')
  expect(saveMailSetting).not.toHaveBeenCalled()
  expect(saveNginxStatus).not.toHaveBeenCalled()
  expect(invalidFields()).toEqual(['mail_recipient'])
  expect(describedBy('mail_recipient')).toEqual(['remoteStr.emailTips'])
  expect(document.activeElement).toBe(byId('mail_recipient'))
})

it('marks every wrong field and focuses the first', async () => {
  await open()
  await type('mail_from', '')
  await type('mail_interval', '')
  await type('mail_recipient', 'abc')
  await click('smtp-save')
  expect(invalidFields()).toEqual(['mail_from', 'mail_interval', 'mail_recipient'])
  expect(document.activeElement).toBe(byId('mail_from'))
  await type('mail_from', 'x@y.z')
  expect(invalidFields()).toEqual(['mail_interval', 'mail_recipient'])
  expect(result()).not.toBeNull()
})

it('saves blank recipients while the switch is off', async () => {
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'a@b.c', monitor: false })
  await open()
  await type('mail_recipient', '   ')
  await click('smtp-save')
  expect(saveNginxStatus).toHaveBeenCalledWith('', false)
  expect(result().textContent).toContain('mailStr.saved')
})

it('shows one hint: no recipients, then switch off, then mail is sent', async () => {
  const wrapper = await open()
  const hint = () => wrapper.get('#smtp-hint')
  expect(hint().text()).toBe('mailStr.willSend')
  expect(hint().classes()).toContain('success')
  await click('mail_master')
  expect(hint().text()).toBe('mailStr.switchOffHint')
  expect(hint().classes()).toContain('warning')
  await type('mail_recipient', '  ')
  expect(hint().text()).toBe('mailStr.noRecipientHint')
  expect(hint().classes()).toContain('info')
  await click('mail_master')
  expect(hint().text()).toBe('mailStr.noRecipientHint')
})

it('cannot be saved again or tested while saving', async () => {
  let finish!: () => void
  vi.mocked(saveMailSetting).mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
  await open()
  button('smtp-save').click()
  button('smtp-save').click()
  await flushPromises()
  expect(byId('smtp-card').getAttribute('aria-busy')).toBe('true')
  expect(loading('smtp-save')).toBe(true)
  expect(button('smtp-test').disabled).toBe(true)
  expect(byId('mail_host').readOnly).toBe(true)
  expect(byId('mail_interval').readOnly).toBe(true)
  expect(button('mail_master').disabled).toBe(true)
  await click('smtp-save')
  await click('smtp-test')
  expect(document.querySelector('.ant-modal-confirm')).toBeNull()
  finish()
  await flushPromises()
  expect(saveMailSetting).toHaveBeenCalledTimes(1)
  expect(saveNginxStatus).toHaveBeenCalledTimes(1)
  expect(loading('smtp-save')).toBe(false)
  expect(button('smtp-test').disabled).toBe(false)
  expect(byId('smtp-card').hasAttribute('aria-busy')).toBe(false)
  expect(byId('mail_host').readOnly).toBe(false)
})

it('asks before sending a test mail', async () => {
  await open()
  await pressTest()
  expect(document.querySelector('.ant-modal-confirm')!.textContent).toContain('remoteStr.testSend')
  confirmButton('commonStr.close').click()
  await flushPromises()
  expect(sendTestMail).not.toHaveBeenCalled()
  await confirmClosed()
  expect(document.activeElement).toBe(button('smtp-test'))
})

it('tests with the recipients now in the field and cannot be pressed again meanwhile', async () => {
  let finish!: () => void
  vi.mocked(sendTestMail).mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
  await open()
  await type('mail_recipient', ' new@b.c ')
  await confirmTest()
  expect(sendTestMail).toHaveBeenCalledExactlyOnceWith('new@b.c')
  expect(saveMailSetting).not.toHaveBeenCalled()
  await confirmClosed()
  expect(loading('smtp-test')).toBe(true)
  expect(button('smtp-save').disabled).toBe(true)
  expect(byId('smtp-card').getAttribute('aria-busy')).toBe('true')
  await click('smtp-test')
  expect(document.querySelector('.ant-modal-confirm')).toBeNull()
  finish()
  await flushPromises()
  expect(loading('smtp-test')).toBe(false)
  expect(result().getAttribute('role')).toBe('status')
  expect(result().textContent).toBe('remoteStr.sendSuccess')
})

it.each(['', 'abc'])('does not test with the recipients "%s"', async recipient => {
  await open()
  await type('mail_recipient', recipient)
  await confirmTest()
  expect(sendTestMail).not.toHaveBeenCalled()
  expect(describedBy('mail_recipient')).toEqual(['remoteStr.emailTips'])
  await confirmClosed()
  expect(document.activeElement).toBe(byId('mail_recipient'))
})

it.each([
  ['succeeds', () => vi.mocked(sendTestMail).mockResolvedValue(), 'remoteStr.sendSuccess'],
  ['fails', () => vi.mocked(sendTestMail).mockRejectedValue(new ApiError('boom')), 'FAILED boom'],
])('a test mail that %s keeps the errors of the other fields', async (_, arrange, text) => {
  arrange()
  await open()
  await type('mail_from', '')
  await type('mail_recipient', 'abc')
  await click('smtp-save')
  expect(invalidFields()).toEqual(['mail_from', 'mail_recipient'])
  await confirmTest()
  expect(invalidFields()).toEqual(['mail_from', 'mail_recipient'])
  await confirmClosed()
  await type('mail_recipient', 'a@b.c')
  await confirmTest()
  expect(sendTestMail).toHaveBeenCalledExactlyOnceWith('a@b.c')
  expect(invalidFields()).toEqual(['mail_from'])
  // 提示框只有一個：顯示測試結果，缺漏仍寫在欄位下
  expect(result().textContent).toBe(text)
  expect(describedBy('mail_from')).toEqual(['mailStr.noFill'])
})

it('a test mail clears the old error of the recipients', async () => {
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: '', monitor: true })
  await open()
  await click('smtp-save')
  expect(describedBy('mail_recipient')).toEqual(['mailStr.needRecipient'])
  await confirmTest()
  expect(describedBy('mail_recipient')).toEqual(['remoteStr.emailTips'])
})

it.each([
  [new ApiError('錯誤: 550 denied'), 'FAILED 550 denied'],
  [new ApiError('550 錯誤: denied'), 'FAILED 550 錯誤: denied'],
  [new ApiError('', 502), 'FAILED commonStr.requestFailed'],
  [new TypeError('Failed to fetch'), 'FAILED commonStr.requestFailed'],
])('shows why the test mail failed (%s)', async (error, text) => {
  vi.mocked(sendTestMail).mockRejectedValue(error)
  await open()
  await confirmTest()
  expect(result().classList).toContain('ant-alert-error')
  expect(result().getAttribute('role')).toBe('alert')
  expect(result().textContent).toBe(text)
  await confirmClosed()
  expect(document.activeElement).toBe(result())
  // 焦點只轉一次，之後仍可回到按鈕
  button('smtp-test').focus()
  await flushPromises()
  expect(document.activeElement).toBe(button('smtp-test'))
})

it('focuses a failure that arrives after the confirm dialog has closed', async () => {
  let fail!: (error: Error) => void
  vi.mocked(sendTestMail).mockReturnValue(new Promise<void>((_, reject) => { fail = reject }))
  await open()
  await confirmTest()
  await confirmClosed()
  fail(new ApiError('late'))
  await flushPromises()
  expect(document.activeElement).toBe(result())
  button('smtp-test').focus()
  await flushPromises()
  expect(document.activeElement).toBe(button('smtp-test'))
})

it.each([0, 200])('ends on the failure whether or not the confirm dialog had finished opening (%i ms)', { repeats: 5 }, async wait => {
  vi.mocked(sendTestMail).mockRejectedValue(new ApiError('boom'))
  await open()
  await confirmTest(wait)
  await confirmClosed()
  expect(document.activeElement).toBe(result())
  button('smtp-test').focus()
  await flushPromises()
  expect(document.activeElement).toBe(button('smtp-test'))
})
