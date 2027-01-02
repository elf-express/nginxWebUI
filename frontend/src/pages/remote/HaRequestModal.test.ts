import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchNginxStatus } from '../../shared/mail'
import { sendRequest, type HaResult } from './haApi'
import { PRIMARY_IP, STANDBY_IP, VIP } from './haStatus.fixture'
import type { HaIps } from './types'
import HaRequestModal from './HaRequestModal.vue'

vi.mock('./haApi', () => ({ sendRequest: vi.fn() }))
vi.mock('../../shared/mail', async original => ({ ...await original<typeof import('../../shared/mail')>(), fetchNginxStatus: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = '<button id="entry">entry</button>'
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  vi.stubGlobal('location', { hostname: PRIMARY_IP })
  setMessages({ 'mailStr.recipientIs': '收件人：{0}' })
  vi.mocked(sendRequest).mockResolvedValue({ kind: 'ok' })
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: '', monitor: false })
})

const IPS: HaIps = { primaryIp: PRIMARY_IP, standbyIp: STANDBY_IP, vip: VIP }
const KEYS = ['primaryIp', 'standbyIp', 'vip'] as const
const candidates = [{ address: '198.51.100.7', prefix: 24 }, { address: PRIMARY_IP, prefix: 24 }]

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>('.ant-modal ' + selector)
const field = (key: keyof HaIps) => find<HTMLInputElement>('#ha-request-' + key)!
const values = () => KEYS.map(key => field(key).value)
const ok = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
const cancel = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn:not(.ant-btn-primary)')!
const text = () => find('.ant-modal-body')!.textContent!
const notice = () => find('#ha-request-mail')
const link = () => find<HTMLAnchorElement>('#ha-request-mail a')
/** 欄位旁的說明與錯誤，依 aria-describedby 的順序 */
const described = (key: keyof HaIps) => field(key).getAttribute('aria-describedby')!.split(' ').map(id => find('#' + id)!.textContent)
const invalid = () => KEYS.filter(key => field(key).getAttribute('aria-invalid') === 'true')
const entry = () => document.getElementById('entry')!

type Props = { candidates: typeof candidates; mailMissing: boolean }
async function open(props: Partial<Props> = {}) {
  const w = mount(HaRequestModal, { props: { open: false, candidates, mailMissing: false, ...props } })
  entry().focus()
  await w.setProps({ open: true })
  await flushPromises()
  return w
}
async function reopen(w: Awaited<ReturnType<typeof open>>) {
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  await flushPromises()
}
async function type(key: keyof HaIps, value: string) {
  field(key).value = value
  field(key).dispatchEvent(new Event('input'))
  await flushPromises()
}
async function fill(ips: Partial<HaIps> = {}) {
  for (const key of KEYS) await type(key, { ...IPS, ...ips }[key])
}
async function submit(ips: Partial<HaIps> = {}) {
  await fill(ips)
  ok().click()
  await flushPromises()
}
async function enter(key: keyof HaIps, init: KeyboardEventInit = {}) {
  field(key).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
  await flushPromises()
}
/** 送出後停在等待中，由測試決定何時有結果 */
function pending() {
  let finish!: (result: HaResult) => void
  vi.mocked(sendRequest).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  return async (result: HaResult) => {
    finish(result)
    await flushPromises()
  }
}
const refused = (fields: Partial<HaIps>, msg = '不能送出'): HaResult => ({ kind: 'refused', msg, fields })

it('has one labelled field with a hint for each address', async () => {
  await open()
  expect(find('.ant-modal-title')!.textContent).toBe('remoteStr.haEnable')
  expect(field('vip').placeholder).toBe('remoteStr.haPlaceholder')
  expect(described('primaryIp')).toEqual(['remoteStr.haPrimaryIpHint'])
  expect(document.querySelectorAll('.ant-modal input')).toHaveLength(3)
  expect(KEYS.map(key => find(`label[for="ha-request-${key}"]`)!.textContent))
    .toEqual(['remoteStr.haPrimaryIp', 'remoteStr.haStandbyIp', 'remoteStr.haVip'])
  expect(described('standbyIp')).toEqual(['remoteStr.haStandbyIpHint'])
  expect(described('vip')).toEqual(['remoteStr.haHint'])
  expect(ok().textContent).toBe('remoteStr.haSubmitWait')
  expect(cancel().textContent).toBe('remoteStr.haCancel')
})

it.each([
  ['the address in the page URL', PRIMARY_IP, candidates, PRIMARY_IP],
  ['nothing when the URL is a name', 'nginx.example.com', candidates, ''],
  ['nothing when the URL is not one of its addresses', '203.0.113.9', candidates, ''],
  ['nothing without candidates', PRIMARY_IP, [], ''],
])('fills in only the primary IP: %s', async (_case, hostname, list, primaryIp) => {
  vi.stubGlobal('location', { hostname })
  await open({ candidates: list })
  expect(values()).toEqual([primaryIp, '', ''])
})
it('the filled in address can be changed and a later status does not put it back', async () => {
  const w = await open()
  await type('primaryIp', '198.51.100.7')
  await w.setProps({ candidates: [...candidates] })
  expect(field('primaryIp').value).toBe('198.51.100.7')
})

it.each(KEYS)('cannot be sent while %s is empty', async key => {
  await open()
  await fill({ [key]: '  ' })
  expect(ok().disabled).toBe(true)
  await enter(key)
  expect(sendRequest).not.toHaveBeenCalled()
  await type(key, IPS[key])
  expect(ok().disabled).toBe(false)
})
it.each(['1.2.3', '1.2.3.4.5', '256.1.1.1', '192.0.2.01', '1.2.3.4.', '2001:db8::1', '192.0.2.100/24'])(
  'the format of "%s" is checked when sending', async value => {
    await open()
    await fill({ standbyIp: value, vip: value })
    expect(invalid()).toEqual([])
    ok().click()
    await flushPromises()
    expect(sendRequest).not.toHaveBeenCalled()
    expect(invalid()).toEqual(['standbyIp', 'vip'])
    expect(described('standbyIp')).toContain('remoteStr.haFormat')
    expect(document.activeElement).toBe(field('standbyIp'))
    expect(ok().disabled).toBe(true)
  })
it('sends the trimmed addresses once, then reports and closes', async () => {
  const w = await open()
  await submit({ vip: ` ${VIP} ` })
  expect(sendRequest).toHaveBeenCalledExactlyOnceWith(IPS)
  expect(w.emitted('done')).toEqual([[{ kind: 'ok' }]])
  expect(w.emitted('close')).toHaveLength(1)
})
it('an unknown result closes the dialog, so nothing can be sent again from it', async () => {
  vi.mocked(sendRequest).mockResolvedValue({ kind: 'unknown' })
  const w = await open()
  await submit()
  expect(w.emitted('done')).toEqual([[{ kind: 'unknown' }]])
  expect(w.emitted('close')).toHaveLength(1)
})

it('field errors from the backend are shown at the fields, with focus on the first one', async () => {
  const finish = pending()
  const w = await open()
  await submit()
  await finish(refused({ vip: 'VIP 被使用', standbyIp: '<img src=x>' }, '<img src=x>'))
  expect(invalid()).toEqual(['standbyIp', 'vip'])
  expect(described('standbyIp')).toContain('<img src=x>')
  expect(described('vip')).toContain('VIP 被使用')
  expect(find('img')).toBeNull()
  expect(document.activeElement).toBe(field('standbyIp'))
  expect(values()).toEqual(KEYS.map(key => IPS[key]))
  expect(w.emitted('close')).toBeUndefined()
})
it('editing a field clears only its own error', async () => {
  vi.mocked(sendRequest).mockResolvedValue(refused({ standbyIp: '連不到', vip: 'VIP 被使用' }))
  await open()
  await submit()
  await type('standbyIp', '192.0.2.12')
  expect(invalid()).toEqual(['vip'])
  expect(text()).not.toContain('連不到')
  expect(ok().disabled).toBe(true)
  await type('vip', '192.0.2.101')
  expect(invalid()).toEqual([])
  expect(ok().disabled).toBe(false)
})
it('says the errors are cleared once none is left', async () => {
  vi.mocked(sendRequest).mockResolvedValueOnce(refused({ standbyIp: '連不到', vip: 'VIP 被使用' }))
    .mockResolvedValueOnce(refused({}, '缺少 host.json'))
  await open()
  const region = find('[data-region="progress"]')!
  await submit()
  await type('standbyIp', '192.0.2.12')
  expect(region.textContent).toBe('')
  await type('vip', '')
  expect(region.textContent).toBe('remoteStr.haCleared')
  expect(ok().disabled).toBe(true)
  await submit()
  expect(region.textContent).toBe('')
  await type('vip', '192.0.2.101')
  expect(region.textContent).toBe('remoteStr.haCleared')
  expect(text()).not.toContain('缺少 host.json')
})
it('a reason without a field stays in the dialog and can be sent again', async () => {
  vi.mocked(sendRequest).mockResolvedValueOnce(refused({}, '缺少 host.json'))
  const w = await open()
  await submit()
  expect(find('[role="alert"]')!.textContent).toBe('缺少 host.json')
  expect(document.activeElement!.textContent).toBe('缺少 host.json')
  expect(invalid()).toEqual([])
  expect(w.emitted('close')).toBeUndefined()
  ok().click()
  await flushPromises()
  expect(sendRequest).toHaveBeenCalledTimes(2)
  expect(w.emitted('close')).toHaveLength(1)
})

it('sending is announced outside the busy form, in a region that already exists', async () => {
  const finish = pending()
  await open()
  const region = find('[data-region="progress"]')!
  expect(region.getAttribute('role')).toBe('status')
  expect(region.textContent).toBe('')
  await submit()
  expect(region.isConnected).toBe(true)
  expect(region.textContent).toBe('remoteStr.haChecking')
  expect(region.closest('[aria-busy]')).toBeNull()
  expect(region.querySelector('[role="alert"], [role="status"]')).toBeNull()
  expect(document.activeElement).toBe(region)
  expect(KEYS.every(key => find('[aria-busy="true"]')!.contains(field(key)) && field(key).readOnly)).toBe(true)
  ok().click()
  await enter('vip')
  expect(sendRequest).toHaveBeenCalledTimes(1)
  await finish(refused({}, '缺少 host.json'))
  expect(region.textContent).toBe('')
  expect(KEYS.some(key => field(key).readOnly)).toBe(false)
})
it.each([
  ['cancel button', () => cancel().click()],
  ['corner X', () => find('.ant-modal-close')!.click()],
  ['Esc', () => field('vip').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))],
  ['mask', () => document.querySelector<HTMLElement>('.ant-modal-wrap')!.click()],
])('%s closes only when not sending', async (_, close) => {
  const finish = pending()
  const w = await open()
  await submit()
  close()
  await flushPromises()
  expect(w.emitted('close')).toBeUndefined()
  await finish(refused({}, '缺少 host.json'))
  close()
  await flushPromises()
  expect(w.emitted('close')).toHaveLength(1)
})
it('focus goes back to the button that opened the dialog', async () => {
  const w = await open()
  field('vip').focus()
  await w.setProps({ open: false })
  await flushPromises()
  expect(document.activeElement).toBe(entry())
})
it('Enter sends from any field but not while composing', async () => {
  await open()
  await fill()
  field('vip').dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  await enter('vip')
  field('vip').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  await enter('vip', { isComposing: true })
  // Safari：選字的 Enter 在 compositionend 之後才到，只剩 keyCode 229
  await enter('vip', { keyCode: 229 })
  expect(sendRequest).not.toHaveBeenCalled()
  await enter('standbyIp')
  expect(sendRequest).toHaveBeenCalledExactlyOnceWith(IPS)
})
it('reopening starts over', async () => {
  vi.mocked(sendRequest).mockResolvedValue(refused({ vip: 'VIP 被使用' }))
  const w = await open()
  await submit()
  await reopen(w)
  expect(values()).toEqual([PRIMARY_IP, '', ''])
  expect(invalid()).toEqual([])
  expect(text()).not.toContain('VIP 被使用')
})
it.each<HaResult>([{ kind: 'ok' }, refused({ vip: 'VIP 被使用' })])(
  'a $kind result for a closed dialog is reported without touching the new one', async result => {
    const finish = pending()
    const w = await open()
    await submit()
    await reopen(w)
    expect(field('vip').readOnly).toBe(false)
    await type('vip', '192.0.2.101')
    await finish(result)
    expect(w.emitted('done')).toEqual([[result]])
    expect(w.emitted('close')).toBeUndefined()
    expect(invalid()).toEqual([])
    expect(field('vip').value).toBe('192.0.2.101')
  })

it('warns and links to the SMTP card when no recipient is set', async () => {
  await open({ mailMissing: true })
  expect(notice()!.textContent).toContain('remoteStr.haMail')
  expect(notice()!.classList).toContain('ant-alert-warning')
  expect(link()!.textContent).toBe('mailStr.goToCard')
  expect(link()!.getAttribute('href')).toBe('/adminPage/admin#smtp-card')
  expect(fetchNginxStatus).not.toHaveBeenCalled()
})
it('shows the recipients when they are set', async () => {
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'a@example.com, b@example.com', monitor: false })
  await open()
  expect(notice()!.textContent).toBe('收件人：a@example.com, b@example.com')
  expect(link()).toBeNull()
})
it.each([
  ['cannot be read', () => vi.mocked(fetchNginxStatus).mockRejectedValue(new ApiError('boom'))],
  ['are blank', () => vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: '  ', monitor: false })],
  ['are still loading', () => vi.mocked(fetchNginxStatus).mockReturnValue(new Promise(() => {}))],
])('can still be sent without a notice when the recipients %s', async (_, arrange) => {
  arrange()
  await open()
  expect(fetchNginxStatus).toHaveBeenCalledOnce()
  expect(notice()).toBeNull()
  await submit()
  expect(sendRequest).toHaveBeenCalledExactlyOnceWith(IPS)
})
it('recipients requested by a closed dialog are dropped', async () => {
  let finish!: (status: { mail: string; monitor: boolean }) => void
  vi.mocked(fetchNginxStatus).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const w = await open()
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'new@example.com', monitor: false })
  await reopen(w)
  finish({ mail: 'old@example.com', monitor: false })
  await flushPromises()
  expect(notice()!.textContent).toBe('收件人：new@example.com')
})
it('the link cannot leave the page while sending', async () => {
  const finish = pending()
  await open({ mailMissing: true })
  const blocked = () => {
    // jsdom 不會換頁；先記下元件有沒有擋，再自己擋掉
    let prevented = false
    document.addEventListener('click', e => {
      prevented = e.defaultPrevented
      e.preventDefault()
    }, { once: true })
    link()!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return prevented
  }
  expect(blocked()).toBe(false)
  await submit()
  expect(blocked()).toBe(true)
  await finish(refused({}, '缺少 host.json'))
  expect(blocked()).toBe(false)
})
