import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmRequest, type HaResult } from './haApi'
import { PRIMARY_IP, STANDBY_IP, VIP } from './haStatus.fixture'
import type { HaIps } from './types'
import HaConfirmModal from './HaConfirmModal.vue'

vi.mock('./haApi', () => ({ confirmRequest: vi.fn(), sendRequest: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = '<button id="entry">entry</button>'
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  // 網址就是這一台的位址也不帶入
  vi.stubGlobal('location', { hostname: STANDBY_IP })
  vi.mocked(confirmRequest).mockResolvedValue({ kind: 'ok' })
})

const IPS: HaIps = { primaryIp: PRIMARY_IP, standbyIp: STANDBY_IP, vip: VIP }
const KEYS = ['primaryIp', 'standbyIp', 'vip'] as const

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>('.ant-modal ' + selector)
const field = (key: keyof HaIps) => find<HTMLInputElement>('#ha-confirm-' + key)!
const ok = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
const cancel = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn:not(.ant-btn-primary)')!
const text = () => find('.ant-modal-body')!.textContent!
const described = (key: keyof HaIps) => field(key).getAttribute('aria-describedby')!.split(' ').map(id => find('#' + id)!.textContent)
const invalid = () => KEYS.filter(key => field(key).getAttribute('aria-invalid') === 'true')
const entry = () => document.getElementById('entry')!

async function open() {
  const w = mount(HaConfirmModal, { props: { open: false } })
  entry().focus()
  await w.setProps({ open: true })
  await flushPromises()
  return w
}
async function type(key: keyof HaIps, value: string) {
  field(key).value = value
  field(key).dispatchEvent(new Event('input'))
  await flushPromises()
}
async function submit(ips: Partial<HaIps> = {}) {
  for (const key of KEYS) await type(key, { ...IPS, ...ips }[key])
  ok().click()
  await flushPromises()
}
async function enter(key: keyof HaIps, init: KeyboardEventInit = {}) {
  field(key).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
  await flushPromises()
}
const refused = (fields: Partial<HaIps>, msg: string): HaResult => ({ kind: 'refused', msg, fields })

it('never shows the addresses typed on the primary', async () => {
  await open()
  expect(KEYS.map(key => field(key).value)).toEqual(['', '', ''])
  // 比對不符時也只說哪一欄不同
  vi.mocked(confirmRequest).mockResolvedValue(refused({ vip: 'remoteStr.haMismatchField' }, 'remoteStr.haMismatchSummary'))
  await submit({ vip: '192.0.2.200' })
  expect(described('vip')).toContain('remoteStr.haMismatchField')
  const shown = document.body.textContent! + [...document.querySelectorAll('input')].map(e => e.value + e.placeholder).join(' ')
  expect(shown).toContain('192.0.2.200')
  expect(shown).not.toContain(VIP)
})
it('says what each field is for and that this node will be overwritten', async () => {
  await open()
  expect(KEYS.map(key => find(`label[for="ha-confirm-${key}"]`)!.textContent))
    .toEqual(['remoteStr.haPrimaryIp', 'remoteStr.haStandbyIp', 'remoteStr.haVip'])
  expect(KEYS.map(described))
    .toEqual([['remoteStr.haPrimaryIpPeerHint'], ['remoteStr.haStandbyIpSelfHint'], ['remoteStr.haVipSameHint']])
  expect(find('.ant-modal-title')!.textContent).toBe('remoteStr.haConfirmRequest')
  expect(field('vip').placeholder).toBe('remoteStr.haPlaceholder')
  expect(text()).toContain('remoteStr.haOverwriteWarn')
  const warning = document.querySelector('[role="dialog"]')!.getAttribute('aria-describedby')!
  expect(document.getElementById(warning)!.textContent).toBe('remoteStr.haOverwriteWarn')
  expect(ok().textContent).toBe('remoteStr.haConfirmOk')
  expect(cancel().textContent).toBe('remoteStr.haCancel')
})
it('a mismatch names the fields, keeps what was typed and can be tried again', async () => {
  vi.mocked(confirmRequest).mockResolvedValueOnce(refused({ vip: '和主節點填的不同', standbyIp: '不是這台的位址' }, '兩台都沒有啟用'))
  const w = await open()
  await submit({ vip: '192.0.2.200', standbyIp: '192.0.2.12' })
  expect(text()).toContain('兩台都沒有啟用')
  expect(invalid()).toEqual(['standbyIp', 'vip'])
  expect(document.activeElement).toBe(field('standbyIp'))
  expect(field('vip').value).toBe('192.0.2.200')
  expect(w.emitted('close')).toBeUndefined()
  await type('standbyIp', STANDBY_IP)
  await type('vip', '')
  expect(find('[data-region="progress"]')!.textContent).toBe('remoteStr.haCleared')
  await submit()
  expect(confirmRequest).toHaveBeenLastCalledWith(IPS)
  expect(w.emitted('close')).toHaveLength(1)
})
// 權限被拒、要求已取消或已過期都沒有欄位；由主備區顯示原因並重讀
it.each<HaResult>([{ kind: 'ok' }, { kind: 'unknown' }, refused({}, '沒有權限')])(
  'a $kind result without fields is reported and closes the dialog', async result => {
    vi.mocked(confirmRequest).mockResolvedValue(result)
    const w = await open()
    await submit()
    expect(confirmRequest).toHaveBeenCalledExactlyOnceWith(IPS)
    expect(w.emitted('done')).toEqual([[result]])
    expect(w.emitted('close')).toHaveLength(1)
  })
it('an expired session shows and reports nothing', async () => {
  vi.mocked(confirmRequest).mockResolvedValue({ kind: 'expired' })
  const w = await open()
  await submit()
  expect(find('[role="alert"]')).toBeNull()
  expect(w.emitted('done')).toBeUndefined()
  expect(w.emitted('close')).toBeUndefined()
})
it('the format is checked when sending', async () => {
  await open()
  await submit({ primaryIp: '1.2.3' })
  expect(confirmRequest).not.toHaveBeenCalled()
  expect(described('primaryIp')).toContain('remoteStr.haFormat')
  expect(document.activeElement).toBe(field('primaryIp'))
})
it('comparing blocks closing, editing and sending again', async () => {
  let finish!: (result: HaResult) => void
  vi.mocked(confirmRequest).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const w = await open()
  const region = find('[data-region="progress"]')!
  await submit()
  expect(region.textContent).toBe('remoteStr.haConfirming')
  expect(KEYS.every(key => field(key).readOnly)).toBe(true)
  cancel().click()
  find('.ant-modal-close')!.click()
  field('vip').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
  document.querySelector<HTMLElement>('.ant-modal-wrap')!.click()
  await enter('vip')
  expect(w.emitted('close')).toBeUndefined()
  expect(confirmRequest).toHaveBeenCalledTimes(1)
  finish({ kind: 'ok' })
  await flushPromises()
  expect(w.emitted('close')).toHaveLength(1)
})
it('Enter sends but not while composing', async () => {
  await open()
  for (const key of KEYS) await type(key, IPS[key])
  field('vip').dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  await enter('vip')
  field('vip').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  await enter('vip', { keyCode: 229 })
  expect(confirmRequest).not.toHaveBeenCalled()
  await enter('vip')
  expect(confirmRequest).toHaveBeenCalledExactlyOnceWith(IPS)
})
it('focus goes back to the button that opened the dialog', async () => {
  const w = await open()
  field('vip').focus()
  await w.setProps({ open: false })
  await flushPromises()
  expect(document.activeElement).toBe(entry())
})
