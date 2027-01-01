import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchNginxStatus } from '../../shared/mail'
import { enableHa } from './haApi'
import type { RemoteRow } from './types'
import HaEnableModal from './HaEnableModal.vue'

vi.mock('./haApi', () => ({ enableHa: vi.fn() }))
vi.mock('../../shared/mail', async original => ({ ...await original<typeof import('../../shared/mail')>(), fetchNginxStatus: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  setMessages({ 'remoteStr.haEnableFor': '將 {0} 設為備機', 'mailStr.recipientIs': '收件人：{0}' })
  vi.mocked(enableHa).mockResolvedValue({ mailMissing: false })
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: '', monitor: false })
})

const row: RemoteRow = {
  id: 'n2', parentId: '', type: 0, descr: 'Edge 12', protocol: 'https', ip: '192.0.2.12', port: 12300, status: 1,
  version: '5.10.19', system: 'Linux', nginx: 1, monitor: 0, select: false,
}
const other: RemoteRow = { ...row, id: 'n3', descr: 'Edge 13', ip: '192.0.2.13' }
const VIP = '192.0.2.100'
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>('.ant-modal ' + selector)
const field = () => find<HTMLInputElement>('#ha-vip')!
const ok = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
const cancel = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn:not(.ant-btn-primary)')!
const text = () => document.querySelector('.ant-modal-body')!.textContent!
const notice = () => find('#ha-mail')
const link = () => find<HTMLAnchorElement>('#ha-goto')
const alertText = () => find('.ant-alert-error')?.textContent

async function open(props: Partial<{ row: RemoteRow; mailMissing: boolean }> = {}) {
  const w = mount(HaEnableModal, { props: { open: false, row, mailMissing: false, ...props } })
  await w.setProps({ open: true })
  await flushPromises()
  return w
}
async function reopen(w: Awaited<ReturnType<typeof open>>, next = row) {
  await w.setProps({ open: false })
  await w.setProps({ open: true, row: next })
  await flushPromises()
}
async function type(value: string) {
  field().value = value
  field().dispatchEvent(new Event('input'))
  await flushPromises()
}
async function submit(value: string) {
  await type(value)
  ok().click()
  await flushPromises()
}
async function enter(init: KeyboardEventInit = {}) {
  field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
  await flushPromises()
}
/** 送出後停在等待中，由測試決定何時有結果 */
function pending() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  vi.mocked(enableHa).mockReturnValueOnce(new Promise((yes, no) => {
    resolve = () => yes({ mailMissing: false })
    reject = no
  }))
  return { resolve: () => resolve(), reject: (error: unknown) => reject(error) }
}

it.each([['Edge 12', '將 Edge 12 設為備機'], ['', '將 192.0.2.12 設為備機']])('title names the node (alias "%s")', async (descr, title) => {
  await open({ row: { ...row, descr } })
  expect(find('.ant-modal-title')!.textContent).toBe(title)
})
it('shows standby address and a single labelled field', async () => {
  await open()
  expect(text()).toContain('remoteStr.haStandby')
  expect(text()).toContain('192.0.2.12')
  expect(document.querySelectorAll('.ant-modal input')).toHaveLength(1)
  expect(find('label[for="ha-vip"]')!.textContent).toBe('remoteStr.haVip')
  expect(field().placeholder).toBe('remoteStr.haPlaceholder')
  expect(find('#' + field().getAttribute('aria-describedby'))!.textContent).toBe('remoteStr.haHint')
  expect(document.activeElement).toBe(field())
  expect(ok().textContent).toBe('remoteStr.haEnable')
  expect(cancel().textContent).toBe('remoteStr.haCancel')
})
it.each(['', '   ', '1.2.3', '1.2.3.4.5', '256.1.1.1', '192.0.2.01', '1.2.3.4.', '2001:db8::1', '192.0.2.100/24'])(
  'invalid address "%s" is not sent', async value => {
    await open()
    await submit(value)
    expect(enableHa).not.toHaveBeenCalled()
    const ids = field().getAttribute('aria-describedby')!.split(' ')
    expect(ids.map(id => find('#' + id)!.textContent)).toEqual(['remoteStr.haHint', 'remoteStr.haFormat'])
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(field())
  })
it.each(['0.0.0.0', '255.255.255.255', '10.20.199.249'])('valid address %s is sent', async value => {
  await open()
  await submit(value)
  expect(enableHa).toHaveBeenCalledExactlyOnceWith('n2', value)
})
it('trims, then emits enabled before close', async () => {
  const order: string[] = []
  const w = mount(HaEnableModal, {
    props: { open: true, row, mailMissing: false, onEnabled: () => order.push('enabled'), onClose: () => order.push('close') },
  })
  await flushPromises()
  await submit(`  ${VIP} `)
  expect(enableHa).toHaveBeenCalledExactlyOnceWith('n2', VIP)
  expect(order).toEqual(['enabled', 'close'])
  expect(w.emitted('close')).toHaveLength(1)
})
it('checking blocks resend and edits', async () => {
  const request = pending()
  await open()
  expect(text()).not.toContain('remoteStr.haChecking')
  await submit(VIP)
  expect(find('[role="status"]')!.textContent).toContain('remoteStr.haChecking')
  expect(field().readOnly).toBe(true)
  ok().click()
  await enter()
  expect(enableHa).toHaveBeenCalledTimes(1)
  request.reject(new ApiError('佔用'))
  await flushPromises()
  expect(text()).not.toContain('remoteStr.haChecking')
  expect(field().readOnly).toBe(false)
})
it('focus moves to the progress message, then to the error', async () => {
  const request = pending()
  await open()
  await submit(VIP)
  expect(document.activeElement!.textContent).toBe('remoteStr.haChecking')
  request.reject(new ApiError('佔用'))
  await flushPromises()
  expect(document.activeElement!.textContent).toBe('佔用')
})
it('progress is announced and focused outside the busy form, in a region that already exists', async () => {
  pending()
  await open()
  const region = find('[role="status"]')!
  await submit(VIP)
  expect(find('[aria-busy="true"]')!.contains(field())).toBe(true)
  expect(region.isConnected).toBe(true)
  expect(region.textContent).toBe('remoteStr.haChecking')
  expect(region.closest('[aria-busy]')).toBeNull()
  expect(region.querySelector('[role="alert"], [role="status"]')).toBeNull()
  expect(document.activeElement).toBe(region)
})
it('leaves focus after closing to the page', async () => {
  const w = await open()
  expect(w.findComponent({ name: 'AModal' }).props('focusTriggerAfterClose')).toBe(false)
})
it('success ends checking even if the parent keeps the dialog open', async () => {
  const w = await open()
  await submit(VIP)
  expect(w.emitted('close')).toHaveLength(1)
  expect(text()).not.toContain('remoteStr.haChecking')
  expect(field().readOnly).toBe(false)
  expect(cancel().disabled).toBe(false)
  await submit(VIP)
  expect(enableHa).toHaveBeenCalledTimes(2)
})
it('reopening after success allows another submit', async () => {
  const w = await open()
  await submit(VIP)
  await reopen(w)
  expect(field().readOnly).toBe(false)
  expect(cancel().disabled).toBe(false)
  await submit(VIP)
  expect(enableHa).toHaveBeenCalledTimes(2)
})
it.each([['succeeds', 1], ['fails', undefined]])('request from a closed dialog %s without touching the new one', async (_, enabled) => {
  const old = pending()
  const w = await open()
  await submit(VIP)
  await reopen(w, other)
  expect(text()).not.toContain('remoteStr.haChecking')
  expect(field().readOnly).toBe(false)
  await type('192.0.2.10')
  if (enabled) old.resolve()
  else old.reject(new ApiError('佔用'))
  await flushPromises()
  expect(w.emitted('enabled')?.length).toBe(enabled)
  expect(w.emitted('close')).toBeUndefined()
  expect(find('.ant-alert')).toBeNull()
  expect(field().value).toBe('192.0.2.10')
  expect(document.activeElement).toBe(field())
})
it.each([['succeeds', 1], ['fails', undefined]])('new request keeps checking when the old one %s', async (_, enabled) => {
  const old = pending()
  const w = await open()
  await submit(VIP)
  await reopen(w, other)
  const current = pending()
  await submit('192.0.2.101')
  expect(enableHa).toHaveBeenLastCalledWith('n3', '192.0.2.101')
  if (enabled) old.resolve()
  else old.reject(new ApiError('佔用'))
  await flushPromises()
  expect(w.emitted('enabled')?.length).toBe(enabled)
  expect(w.emitted('close')).toBeUndefined()
  expect(alertText()).toBeUndefined()
  expect(field().readOnly).toBe(true)
  expect(document.activeElement!.textContent).toBe('remoteStr.haChecking')
  current.resolve()
  await flushPromises()
  expect(w.emitted('close')).toHaveLength(1)
})
it.each([
  ['cancel button', () => cancel().click()],
  ['corner X', () => find('.ant-modal-close')!.click()],
  ['Esc', () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))],
  ['mask', () => document.querySelector<HTMLElement>('.ant-modal-wrap')!.click()],
])('%s closes only when not checking', async (_, close) => {
  const request = pending()
  const w = await open()
  await submit(VIP)
  close()
  await flushPromises()
  expect(w.emitted('close')).toBeUndefined()
  request.reject(new ApiError('佔用'))
  await flushPromises()
  close()
  await flushPromises()
  expect(w.emitted('close')).toHaveLength(1)
})
it('backend error stays as plain text without marking the field', async () => {
  const msg = '192.0.2.12 <img src=x onerror=alert(1)>'
  vi.mocked(enableHa).mockRejectedValue(new ApiError(msg))
  const w = await open()
  await submit(VIP)
  expect(alertText()).toBe(msg)
  expect(find('img')).toBeNull()
  expect(document.activeElement!.textContent).toBe(msg)
  expect(field().hasAttribute('aria-invalid')).toBe(false)
  expect(field().value).toBe(VIP)
  expect(w.emitted('close')).toBeUndefined()
  expect(w.emitted('enabled')).toBeUndefined()
})
it.each([
  ['empty message', new ApiError('', 500)],
  ['timeout', new DOMException('timed out', 'TimeoutError')],
  ['network', new TypeError('Failed to fetch')],
])('%s shows haFailed', async (_, error) => {
  vi.mocked(enableHa).mockRejectedValue(error)
  await open()
  await submit(VIP)
  expect(alertText()).toBe('remoteStr.haFailed')
})
it('expired session shows nothing', async () => {
  vi.mocked(enableHa).mockRejectedValue(new SessionExpiredError())
  const w = await open()
  await submit(VIP)
  expect(find('.ant-alert')).toBeNull()
  expect(w.emitted('enabled')).toBeUndefined()
  expect(w.emitted('close')).toBeUndefined()
})
it.each([['format error', '1.2.3', 'remoteStr.haFormat'], ['backend error', VIP, '佔用']])(
  'editing clears %s, resubmitting clears the notice', async (_, value, shown) => {
    // 格式錯誤不會送出，多排的結果會被後面的 pending() 拿走
    if (value === VIP) vi.mocked(enableHa).mockRejectedValueOnce(new ApiError('佔用'))
    await open()
    await submit(value)
    expect(text()).toContain(shown)
    await type('192.0.2.10')
    expect(text()).not.toContain(shown)
    expect(find('[role="status"]')!.textContent).toContain('remoteStr.haCleared')
    expect(field().hasAttribute('aria-invalid')).toBe(false)
    await type('192.0.2.101')
    expect(text()).toContain('remoteStr.haCleared')
    pending()
    ok().click()
    await flushPromises()
    expect(text()).not.toContain('remoteStr.haCleared')
    expect(text()).toContain('remoteStr.haChecking')
    expect(field().readOnly).toBe(true)
  })
it('cleared notice appears inside a live region that already exists', async () => {
  await open()
  const region = find('[role="status"]')!
  expect(region.textContent).toBe('')
  await submit('1.2.3')
  await type('192.0.2.10')
  expect(region.isConnected).toBe(true)
  expect(region.textContent).toBe('remoteStr.haCleared')
  expect(region.querySelector('[role="alert"], [role="status"]')).toBeNull()
  expect(document.activeElement).toBe(field())
})
it('editing without an error shows no notice', async () => {
  await open()
  await type(VIP)
  expect(text()).not.toContain('remoteStr.haCleared')
})
it('warns and links to the SMTP card only when no recipient is set', async () => {
  const w = await open({ mailMissing: true })
  expect(notice()!.classList).toContain('ant-alert-warning')
  expect(notice()!.getAttribute('role')).toBe('status')
  expect(find('#ha-mail .ant-alert-message')!.textContent).toBe('remoteStr.haMail')
  expect(find('#ha-mail .ant-alert-action')!.textContent).toBe('mailStr.goToCard')
  expect(link()!.textContent).toBe('mailStr.goToCard')
  expect(link()!.getAttribute('href')).toBe('/adminPage/admin#smtp-card')
  expect(fetchNginxStatus).not.toHaveBeenCalled()
  await w.setProps({ mailMissing: false })
  expect(notice()).toBeNull()
  expect(link()).toBeNull()
})
it('shows the recipients when they are set', async () => {
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'a@b.c, d@e.f', monitor: false })
  await open()
  expect(notice()!.textContent).toBe('收件人：a@b.c, d@e.f')
  expect(notice()!.classList).toContain('ant-alert-info')
  expect(notice()!.getAttribute('role')).toBe('status')
  expect(link()).toBeNull()
  expect(document.activeElement).toBe(field())
})
it.each([
  ['cannot be read', () => vi.mocked(fetchNginxStatus).mockRejectedValue(new ApiError('boom'))],
  ['are blank', () => vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: '  ', monitor: false })],
  ['are still loading', () => vi.mocked(fetchNginxStatus).mockReturnValue(new Promise(() => {}))],
])('can still be enabled without a notice when the recipients %s', async (_, arrange) => {
  arrange()
  const w = await open()
  expect(fetchNginxStatus).toHaveBeenCalledOnce()
  expect(find('.ant-alert')).toBeNull()
  await submit(VIP)
  expect(enableHa).toHaveBeenCalledExactlyOnceWith('n2', VIP)
  expect(w.emitted('close')).toHaveLength(1)
})
it('recipients requested by a closed dialog are dropped', async () => {
  let finish!: (status: { mail: string; monitor: boolean }) => void
  vi.mocked(fetchNginxStatus).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const w = await open()
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'new@b.c', monitor: false })
  await reopen(w, other)
  finish({ mail: 'old@b.c', monitor: false })
  await flushPromises()
  expect(notice()!.textContent).toBe('收件人：new@b.c')
})
it('an older answer does not replace the recipients read later in the same dialog', async () => {
  let finish!: (status: { mail: string; monitor: boolean }) => void
  vi.mocked(fetchNginxStatus).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const w = await open()
  await w.setProps({ mailMissing: true })
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'new@b.c', monitor: false })
  await w.setProps({ mailMissing: false })
  await flushPromises()
  finish({ mail: 'old@b.c', monitor: false })
  await flushPromises()
  expect(notice()!.textContent).toBe('收件人：new@b.c')
})
it('reopening does not show the recipients read last time', async () => {
  vi.mocked(fetchNginxStatus).mockResolvedValueOnce({ mail: 'old@b.c', monitor: false })
  const w = await open()
  expect(notice()).not.toBeNull()
  await reopen(w)
  expect(notice()).toBeNull()
})
it('the link cannot leave the page while checking', async () => {
  const request = pending()
  await open({ mailMissing: true })
  const clicked = () => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    // jsdom 不會換頁；先記下元件有沒有擋，再自己擋掉
    let blocked = false
    document.addEventListener('click', e => {
      blocked = e.defaultPrevented
      e.preventDefault()
    }, { once: true })
    link()!.dispatchEvent(event)
    return blocked
  }
  expect(clicked()).toBe(false)
  await submit(VIP)
  expect(clicked()).toBe(true)
  request.reject(new ApiError('佔用'))
  await flushPromises()
  expect(clicked()).toBe(false)
})
it('offline node can still be submitted', async () => {
  await open({ row: { ...row, status: 0, nginx: null, version: null } })
  await submit(VIP)
  expect(enableHa).toHaveBeenCalledExactlyOnceWith('n2', VIP)
})
it('Enter submits but not while composing', async () => {
  await open()
  await type(VIP)
  field().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  await enter()
  field().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  await enter({ isComposing: true })
  // Safari：選字的 Enter 在 compositionend 之後才到，只剩 keyCode 229
  await enter({ keyCode: 229 })
  expect(enableHa).not.toHaveBeenCalled()
  await enter()
  expect(enableHa).toHaveBeenCalledExactlyOnceWith('n2', VIP)
})
it.each([['error', false], ['cleared notice', true]])('reopening resets value and %s', async (_, edit) => {
  vi.mocked(enableHa).mockRejectedValue(new ApiError('佔用'))
  const w = await open()
  await submit(VIP)
  if (edit) await type('192.0.2.10')
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  await flushPromises()
  expect(field().value).toBe('')
  expect(find('.ant-alert')).toBeNull()
  expect(document.activeElement).toBe(field())
})
