import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { enableHa } from './haApi'
import type { RemoteRow } from './types'
import HaEnableModal from './HaEnableModal.vue'

vi.mock('./haApi', () => ({ enableHa: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  setMessages({ 'remoteStr.haEnableFor': '將 {0} 設為備機' })
  vi.mocked(enableHa).mockResolvedValue({ mailMissing: false })
})

const row: RemoteRow = {
  id: 'n2', parentId: '', type: 0, descr: 'Edge 12', protocol: 'https', ip: '192.0.2.12', port: 12300, status: 1,
  version: '5.10.19', system: 'Linux', nginx: 1, monitor: 0, select: false,
}
const VIP = '192.0.2.100'
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>('.ant-modal ' + selector)
const field = () => find<HTMLInputElement>('#ha-vip')!
const ok = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
const cancel = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn:not(.ant-btn-primary)')!
const text = () => document.querySelector('.ant-modal-body')!.textContent!
const alertText = () => find('.ant-alert-error')?.textContent

async function open(props: Partial<{ row: RemoteRow; mailMissing: boolean }> = {}) {
  const w = mount(HaEnableModal, { props: { open: false, row, mailMissing: false, ...props } })
  await w.setProps({ open: true })
  await flushPromises()
  return w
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
    vi.mocked(enableHa).mockRejectedValueOnce(new ApiError('佔用'))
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
  })
it('editing without an error shows no notice', async () => {
  await open()
  await type(VIP)
  expect(text()).not.toContain('remoteStr.haCleared')
})
it('mail notice shows on open only when missing', async () => {
  const w = await open({ mailMissing: true })
  expect(find('.ant-alert-info')!.textContent).toBe('remoteStr.haMail')
  await w.setProps({ mailMissing: false })
  expect(find('.ant-alert-info')).toBeNull()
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
