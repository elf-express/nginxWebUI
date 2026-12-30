import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'

vi.mock('./api', () => ({ fetchAutoBan: vi.fn(), saveAutoBan: vi.fn() }))

import { fetchAutoBan, saveAutoBan, type AutoBanSettings } from './api'
import WafAutoBanPanel from './WafAutoBanPanel.vue'

const G = 'crowdsecGuardStr.'
const settings = (patch: Partial<AutoBanSettings> = {}): AutoBanSettings => ({
  enabled: false, windowMinutes: 10, threshold: 20, hours: 4, saved: true, available: true, ...patch,
})

enableAutoUnmount(afterEach)
beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})
beforeEach(() => {
  vi.mocked(fetchAutoBan).mockReset().mockResolvedValue(settings())
  vi.mocked(saveAutoBan).mockReset().mockResolvedValue(undefined)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(message, 'success').mockImplementation(vi.fn() as never)
  // 沒列的 key 由 t() 原樣回傳；規則句要看參數順序，所以放實際文案
  setMessages({ [`${G}wafAutoBanOnRule`]: '同一 IP 在 {2} 分鐘內被 WAF 擋下至少 {1} 次時，封鎖 {0} 小時' })
})
afterEach(() => vi.restoreAllMocks())

async function open(patch: Partial<AutoBanSettings> = {}) {
  vi.mocked(fetchAutoBan).mockResolvedValue(settings(patch))
  const wrapper = mount(WafAutoBanPanel, { props: { open: true }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

const dialog = () => document.querySelector<HTMLElement>('.ant-modal')!
const text = () => dialog().textContent!
const input = (id: string) => document.getElementById(id) as HTMLInputElement
const values = () => ['waf-auto-ban-window', 'waf-auto-ban-threshold', 'waf-auto-ban-hours'].map((id) => input(id).value)
const enable = () => dialog().querySelector<HTMLButtonElement>('button[role="switch"]')!
const saveButton = () => dialog().querySelector<HTMLButtonElement>('.waf-auto-ban-save')!
async function click(el: HTMLElement) {
  el.click()
  await flushPromises()
}
async function type(id: string, value: string) {
  input(id).focus()
  input(id).value = value
  input(id).dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}
async function blur(id: string) {
  input(id).dispatchEvent(new FocusEvent('blur'))
  await flushPromises()
}

it('shows defaults hint when never saved', async () => {
  await open({ saved: false })
  expect(text()).toContain(`${G}wafAutoBanSettings`)
  expect(text()).toContain(`${G}wafAutoBanDefaults`)
  expect(text()).toContain(`${G}wafAutoBanAllowlist`)
  expect(values()).toEqual(['10', '20', '4'])
  expect(enable().getAttribute('aria-checked')).toBe('false')
})

it('shows rule sentence when on', async () => {
  await open({ enabled: true })
  expect(text()).toContain('同一 IP 在 10 分鐘內被 WAF 擋下至少 20 次時，封鎖 4 小時')
  expect(text()).not.toContain(`${G}wafAutoBanOff`)
  // 已經存過就不再提示起始值
  expect(text()).not.toContain(`${G}wafAutoBanDefaults`)
})

it('shows off text when off', async () => {
  await open()
  expect(text()).toContain(`${G}wafAutoBanOff`)
  expect(text()).not.toContain('同一 IP 在')
  await click(enable())
  expect(text()).toContain('同一 IP 在 10 分鐘內被 WAF 擋下至少 20 次時，封鎖 4 小時')
  expect(text()).not.toContain(`${G}wafAutoBanOff`)
})

it('does not save invalid fields', async () => {
  const wrapper = await open()
  await type('waf-auto-ban-threshold', '')
  await click(saveButton())
  const error = document.getElementById('waf-auto-ban-threshold-error')!
  expect(error.textContent).toContain(`${G}wafPositiveInteger`)
  expect(error.getAttribute('role')).toBe('alert')
  expect(input('waf-auto-ban-threshold').getAttribute('aria-invalid')).toBe('true')
  expect(input('waf-auto-ban-threshold').getAttribute('aria-describedby')).toBe('waf-auto-ban-threshold-error')
  // 錯誤只標在有問題的那一欄
  expect(document.getElementById('waf-auto-ban-window-error')).toBeNull()
  expect(document.getElementById('waf-auto-ban-hours-error')).toBeNull()
  expect(saveAutoBan).not.toHaveBeenCalled()
  expect(wrapper.emitted('update:open')).toBeUndefined()
})

it('keeps zero invalid after blur', async () => {
  const wrapper = await open({ enabled: true })
  await type('waf-auto-ban-threshold', '0')
  await blur('waf-auto-ban-threshold')
  await click(saveButton())
  expect(input('waf-auto-ban-threshold').value).toBe('0')
  expect(document.getElementById('waf-auto-ban-threshold-error')!.textContent).toContain(`${G}wafPositiveInteger`)
  expect(saveAutoBan).not.toHaveBeenCalled()

  await type('waf-auto-ban-threshold', '30')
  await blur('waf-auto-ban-threshold')
  expect(document.getElementById('waf-auto-ban-threshold-error')).toBeNull()
  await click(saveButton())
  expect(saveAutoBan).toHaveBeenCalledTimes(1)
  expect(saveAutoBan).toHaveBeenCalledWith({ enabled: true, windowMinutes: 10, threshold: 30, hours: 4 })
  expect(message.success).toHaveBeenCalledWith(`${G}wafAutoBanSaved`)
  expect(wrapper.emitted('update:open')).toEqual([[false]])
})

it('shows load error with retry', async () => {
  vi.mocked(fetchAutoBan).mockRejectedValueOnce(new Error('x'))
  mount(WafAutoBanPanel, { props: { open: true }, attachTo: document.body })
  expect(fetchAutoBan).toHaveBeenCalledTimes(1)
  await flushPromises()
  expect(text()).toContain(`${G}wafAutoBanLoadError`)
  expect(input('waf-auto-ban-threshold')).toBeNull()
  expect(saveButton().disabled).toBe(true)

  let resolve!: (value: AutoBanSettings) => void
  vi.mocked(fetchAutoBan).mockReturnValueOnce(new Promise((r) => { resolve = r }))
  const retry = dialog().querySelector<HTMLButtonElement>('.waf-auto-ban-retry')!
  expect(retry.textContent).toContain('commonStr.wafRetry')
  await click(retry)
  expect(fetchAutoBan).toHaveBeenCalledTimes(2)
  expect(dialog().querySelector('[role="status"]')!.textContent).toContain(`${G}wafAutoBanLoading`)
  expect(saveButton().disabled).toBe(true)
  resolve(settings())
  await flushPromises()
  expect(text()).not.toContain(`${G}wafAutoBanLoadError`)
  expect(text()).not.toContain(`${G}wafAutoBanLoading`)
  expect(values()).toEqual(['10', '20', '4'])
})

// 真鍵盤的焦點與 Esc 在 tests/e2e/148；這裡只測每種結果把焦點放到哪裡、哪些情況不可以動
async function openFailed() {
  vi.mocked(fetchAutoBan).mockRejectedValueOnce(new Error('x'))
  const wrapper = mount(WafAutoBanPanel, { props: { open: true }, attachTo: document.body })
  await flushPromises()
  return wrapper
}
const retryButton = () => dialog().querySelector<HTMLButtonElement>('.waf-auto-ban-retry')!
const cancelButton = () => [...dialog().querySelectorAll('button')].find((b) => b.textContent!.includes(`${G}wafCancel`))!
const contentArea = () => dialog().querySelector<HTMLElement>('.auto-ban-panel')!

it.each([
  ['the switch', () => Promise.resolve(settings()), enable],
  ['cancel when unavailable', () => Promise.resolve(settings({ available: false })), cancelButton],
  ['the new retry button', () => Promise.reject(new Error('x')), retryButton],
  // 登入過期時頁面會跳轉，維持載入中，沒有可以移過去的控制項
  ['the content area when the session expired', () => Promise.reject(new SessionExpiredError()), contentArea],
])('retry moves focus to %s', async (_, result, target) => {
  await openFailed()
  vi.mocked(fetchAutoBan).mockImplementationOnce(result)
  await click(retryButton())
  expect(document.activeElement).toBe(target())
})

it('retry leaves focus on another control', async () => {
  await openFailed()
  let resolve!: (value: AutoBanSettings) => void
  vi.mocked(fetchAutoBan).mockReturnValueOnce(new Promise((r) => { resolve = r }))
  await click(retryButton())
  cancelButton().focus()
  resolve(settings())
  await flushPromises()
  expect(values()).toEqual(['10', '20', '4'])
  expect(document.activeElement).toBe(cancelButton())
})

it('failed save moves focus back to save', async () => {
  await open()
  let reject!: (reason: unknown) => void
  vi.mocked(saveAutoBan).mockReturnValueOnce(new Promise((_, r) => { reject = r }))
  await click(saveButton())
  expect(document.activeElement).toBe(contentArea())
  reject(new Error('x'))
  await flushPromises()
  expect(document.activeElement).toBe(saveButton())
})

it('ignores a stale retry result after reopening', async () => {
  const wrapper = await openFailed()
  let resolveStale!: (value: AutoBanSettings) => void
  vi.mocked(fetchAutoBan).mockReturnValueOnce(new Promise((r) => { resolveStale = r }))
  await click(retryButton())
  const waiting = contentArea()
  expect(document.activeElement).toBe(waiting)

  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(values()).toEqual(['10', '20', '4'])
  waiting.focus()
  resolveStale(settings({ threshold: 99 }))
  await flushPromises()
  expect(values()).toEqual(['10', '20', '4'])
  expect(document.activeElement).toBe(waiting)
})

it('shows save error', async () => {
  const wrapper = await open()
  let reject!: (reason: unknown) => void
  vi.mocked(saveAutoBan).mockReturnValueOnce(new Promise((_, r) => { reject = r }))
  await click(saveButton())
  expect(dialog().querySelector('[role="status"]')!.textContent).toContain(`${G}wafSaving`)
  // 儲存中再按一次不會重送
  await click(saveButton())
  expect(saveAutoBan).toHaveBeenCalledTimes(1)
  reject(new Error('x'))
  await flushPromises()
  expect(text()).toContain(`${G}wafAutoBanSaveError`)
  expect(text()).not.toContain(`${G}wafSaving`)
  expect(message.success).not.toHaveBeenCalled()
  expect(wrapper.emitted('update:open')).toBeUndefined()

  // 登入過期由外框處理，不另外顯示儲存失敗
  vi.mocked(saveAutoBan).mockRejectedValueOnce(new SessionExpiredError())
  await click(saveButton())
  expect(text()).not.toContain(`${G}wafAutoBanSaveError`)
})

// 面板只看 available：waf/status 的 configured 是 true、但沒有 bouncer 金鑰時，後端也回 available false
it.each([['off', false], ['on', true]])('disables all when unavailable (saved as %s)', async (_, enabled) => {
  await open({ available: false, enabled })
  expect(text()).toContain(`${G}wafAutoBanUnavailable`)
  expect(enable().disabled).toBe(true)
  for (const id of ['waf-auto-ban-window', 'waf-auto-ban-threshold', 'waf-auto-ban-hours']) {
    expect(input(id).disabled).toBe(true)
  }
  expect(saveButton().disabled).toBe(true)
  await click(saveButton())
  expect(saveAutoBan).not.toHaveBeenCalled()
})
