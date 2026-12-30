import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/i18n', () => ({
  t: (k: string, ...args: (string | number)[]) => (args.length ? `${k}(${args.join(',')})` : k),
}))

const { fetchWafWebhook, saveWafWebhook, testWafWebhook } = vi.hoisted(() => ({
  fetchWafWebhook: vi.fn(),
  saveWafWebhook: vi.fn(),
  testWafWebhook: vi.fn(),
}))
vi.mock('./api', () => ({ fetchWafWebhook, saveWafWebhook, testWafWebhook }))

import { SessionExpiredError } from '../../shared/http'
import WafWebhookDialog from './WafWebhookDialog.vue'

enableAutoUnmount(afterEach)

const AModal = {
  props: ['open', 'title'],
  template: '<div v-if="open" role="dialog"><h3>{{ title }}</h3><slot /><footer><slot name="footer" /></footer></div>',
}
const FIELDS = ['#waf-webhook-enabled', '#waf-webhook-url', '#waf-webhook-window', '#waf-webhook-threshold']
const saved = { enabled: true, url: 'https://hooks.example.test/waf', windowMinutes: 10, threshold: 25 }

const dialog = () => mount(WafWebhookDialog, { props: { open: true }, global: { stubs: { AModal } } })

async function dialogWith(settings: unknown) {
  fetchWafWebhook.mockResolvedValueOnce(settings)
  const w = dialog()
  await flushPromises()
  return w
}

const disabled = (w: VueWrapper, selector: string) => w.get(selector).attributes('disabled') !== undefined
const valueOf = (w: VueWrapper, selector: string) => (w.get(selector).element as HTMLInputElement).value

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})

beforeEach(() => {
  fetchWafWebhook.mockReset().mockResolvedValue({ enabled: false })
  saveWafWebhook.mockReset()
  testWafWebhook.mockReset()
})

describe('WafWebhookDialog', () => {
  it('showsLoadingThenForm', async () => {
    let resolve: (settings: unknown) => void = () => {}
    fetchWafWebhook.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    const w = dialog()
    await flushPromises()

    expect(w.get('h3').text()).toBe('crowdsecGuardStr.wafWebhookSettings')
    expect(w.get('.waf-webhook-loading').attributes('aria-busy')).toBe('true')
    expect(w.get('.waf-webhook-loading [role=status]').text()).toBe('crowdsecGuardStr.wafWebhookLoading')
    expect(w.find('#waf-webhook-url').exists()).toBe(false)
    expect(disabled(w, '.waf-webhook-save')).toBe(true)

    resolve(saved)
    await flushPromises()

    expect(w.find('.waf-webhook-loading').exists()).toBe(false)
    expect(w.get('#waf-webhook-enabled').attributes('aria-checked')).toBe('true')
    expect(FIELDS.slice(1).map((id) => valueOf(w, id))).toEqual(['https://hooks.example.test/waf', '10', '25'])
    expect(FIELDS.map((id) => disabled(w, id))).toEqual([false, false, false, false])
    expect(FIELDS.map((id) => w.get(`label[for="${id.slice(1)}"]`).text())).toEqual([
      'crowdsecGuardStr.wafWebhookEnable',
      'crowdsecGuardStr.wafWebhookUrl',
      'crowdsecGuardStr.wafWebhookWindow',
      'crowdsecGuardStr.wafWebhookThreshold',
    ])
    expect(w.text()).toContain('crowdsecGuardStr.wafWebhookJson')
    expect([disabled(w, '.waf-webhook-save'), disabled(w, '.waf-webhook-test')]).toEqual([true, true])
  })

  it('loadErrorCanRetry', async () => {
    fetchWafWebhook.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(saved)
    const w = dialog()
    await flushPromises()

    expect(w.get('.waf-webhook-load-error').attributes('role')).toBe('alert')
    expect(w.get('.waf-webhook-load-error').text()).toContain('crowdsecGuardStr.wafWebhookLoadError')
    expect(w.get('.waf-webhook-retry').text()).toBe('commonStr.wafRetry')
    expect(w.find('#waf-webhook-url').exists()).toBe(false)
    expect(disabled(w, '.waf-webhook-save')).toBe(true)

    await w.get('.waf-webhook-retry').trigger('click')
    await flushPromises()

    expect(fetchWafWebhook).toHaveBeenCalledTimes(2)
    expect(w.find('.waf-webhook-load-error').exists()).toBe(false)
    expect(valueOf(w, '#waf-webhook-url')).toBe('https://hooks.example.test/waf')
  })

  it('forbiddenShowsUnavailable', async () => {
    const w = await dialogWith(null)

    expect(w.get('.waf-webhook-unavailable').text()).toContain('crowdsecGuardStr.wafWebhookUnavailable')
    expect(FIELDS.map((id) => disabled(w, id))).toEqual([true, true, true, true])
    expect([disabled(w, '.waf-webhook-save'), disabled(w, '.waf-webhook-test')]).toEqual([true, true])
    expect(w.find('.waf-webhook-load-error').exists()).toBe(false)
    expect(w.find('.waf-webhook-retry').exists()).toBe(false)
  })

  it('summaryFollowsSwitchAndNumbers', async () => {
    const w = await dialogWith({ ...saved, enabled: false })
    expect(w.get('.waf-webhook-summary').text()).toBe('crowdsecGuardStr.wafWebhookOff')

    await w.get('#waf-webhook-enabled').trigger('click')
    expect(w.get('.waf-webhook-summary').text()).toBe('crowdsecGuardStr.wafWebhookRule(25,10)')

    await w.get('#waf-webhook-threshold').setValue('0')
    expect(w.find('.waf-webhook-summary').exists()).toBe(false)

    await w.get('#waf-webhook-threshold').setValue('30')
    await w.get('#waf-webhook-window').setValue('1441')
    expect(w.find('.waf-webhook-summary').exists()).toBe(false)
  })

  it('lastFailureToTheMinute', async () => {
    const lastFailureAt = new Date(2026, 11, 29, 16, 10, 42).getTime()

    const timeout = await dialogWith({ ...saved, lastFailureAt, lastFailure: 'timeout' })
    const http = await dialogWith({ ...saved, lastFailureAt, lastFailure: 'http', httpStatus: 503 })
    const none = await dialogWith(saved)

    expect(timeout.get('.waf-webhook-failure').text()).toContain(
      'crowdsecGuardStr.wafWebhookFailureAt(2026-12-29 16:10,crowdsecGuardStr.wafWebhookTimeout)',
    )
    expect(http.get('.waf-webhook-failure').text()).toContain(
      'crowdsecGuardStr.wafWebhookFailureAt(2026-12-29 16:10,crowdsecGuardStr.wafWebhookHttpStatus(503))',
    )
    expect(none.get('.waf-webhook-failure').text()).toContain('crowdsecGuardStr.wafWebhookLastFailure')
    expect(none.get('.waf-webhook-failure').text()).toContain('crowdsecGuardStr.wafWebhookNoFailure')
    expect(none.text()).not.toContain('wafWebhookFailureAt')
  })

  it('reopenReloads', async () => {
    const w = await dialogWith(saved)
    await w.get('#waf-webhook-url').setValue('https://edited.example.test/')
    await w.get('.waf-webhook-cancel').trigger('click')
    expect(w.emitted('update:open')).toEqual([[false]])
    await w.setProps({ open: false })
    expect(fetchWafWebhook).toHaveBeenCalledTimes(1)

    let resolve: (settings: unknown) => void = () => {}
    fetchWafWebhook.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    await w.setProps({ open: true })
    expect(w.find('.waf-webhook-loading').exists()).toBe(true)
    resolve({ ...saved, url: 'https://second.example.test/' })
    await flushPromises()

    expect(fetchWafWebhook).toHaveBeenCalledTimes(2)
    expect(valueOf(w, '#waf-webhook-url')).toBe('https://second.example.test/')
  })
})

// 用真的 Modal 驗焦點與 Esc。jsdom 不會把按鍵轉成 click，也不做滑鼠的預設聚焦，所以 PRESS 照瀏覽器的順序自己送；
// 真鍵盤、真滑鼠的結果要在瀏覽器試
describe('WafWebhookDialog focus', () => {
  const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 })
  const wrap = () => document.querySelector<HTMLElement>('.ant-modal-wrap')!
  const el = (selector: string) => wrap().querySelector<HTMLElement>(selector)
  const inDialog = () => wrap().contains(document.activeElement)
  const send = (target: Element, type: string, key: string, keyCode: number) =>
    target.dispatchEvent(new KeyboardEvent(type, { key, keyCode, bubbles: true, cancelable: true }))

  const PRESS: Record<string, (button: HTMLElement) => void> = {
    Enter: (button) => {
      button.focus()
      if (send(button, 'keydown', 'Enter', 13)) button.click()
    },
    Space: (button) => {
      button.focus()
      const down = send(button, 'keydown', ' ', 32)
      if (send(button, 'keyup', ' ', 32) && down) button.click()
    },
    mouse: (button) => {
      if (button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))) button.focus()
      button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      button.click()
    },
  }
  const WAYS = Object.keys(PRESS)

  let trigger: HTMLButtonElement
  beforeEach(() => {
    trigger = document.body.appendChild(document.createElement('button'))
    trigger.focus()
  })
  afterEach(() => trigger.remove())

  /** 第一次讀取失敗、對話框已接手焦點；transition 不用替身，Modal 才會在動畫結束後處理焦點 */
  async function openFailed() {
    fetchWafWebhook.mockRejectedValueOnce(new Error('first'))
    const w = mount(WafWebhookDialog, {
      props: { open: true, 'onUpdate:open': (open: boolean) => { void w.setProps({ open }) } },
      global: { stubs: { transition: false } },
      attachTo: document.body,
    })
    await until(() => expect([inDialog(), !!el('.waf-webhook-retry')]).toEqual([true, true]))
    return w
  }

  function pendingLoad() {
    let resolve!: (settings: unknown) => void
    let reject!: (error: unknown) => void
    fetchWafWebhook.mockReturnValueOnce(new Promise((ok, fail) => { resolve = ok; reject = fail }))
    return { resolve, reject }
  }

  async function retry(way = 'Enter') {
    PRESS[way](el('.waf-webhook-retry')!)
    await flushPromises()
    expect(el('.waf-webhook-loading')).not.toBeNull()
  }

  /** 不先按 Tab：按鍵從目前的焦點送出，焦點掉到 body 時對話框收不到 */
  async function escape() {
    send(document.activeElement!, 'keydown', 'Escape', 27)
    await until(() => expect([wrap().style.display, document.activeElement === trigger]).toEqual(['none', true]))
  }

  it.each(WAYS)('Escape closes while a retry pressed with %s is loading', async (way) => {
    await openFailed()
    pendingLoad()
    await retry(way)
    expect(inDialog()).toBe(true)
    await escape()
  })

  it.each(WAYS)('focuses the switch after a retry pressed with %s loads', async (way) => {
    await openFailed()
    const load = pendingLoad()
    await retry(way)
    load.resolve(saved)
    await flushPromises()
    expect(document.activeElement).toBe(el('#waf-webhook-enabled'))
    await escape()
  })

  it.each(WAYS)('focuses the new retry button after a retry pressed with %s fails', async (way) => {
    await openFailed()
    const load = pendingLoad()
    await retry(way)
    load.reject(new Error('second'))
    await flushPromises()
    expect(el('.waf-webhook-retry')).not.toBeNull()
    expect(document.activeElement).toBe(el('.waf-webhook-retry'))
    await escape()
  })

  it('focuses cancel when the settings are unavailable', async () => {
    await openFailed()
    const load = pendingLoad()
    await retry()
    load.resolve(null)
    await flushPromises()
    expect(document.activeElement).toBe(el('.waf-webhook-cancel'))
    await escape()
  })

  it('stays in the dialog when the session expired', async () => {
    await openFailed()
    const load = pendingLoad()
    await retry()
    load.reject(new SessionExpiredError())
    await flushPromises()
    expect(el('.waf-webhook-loading')).not.toBeNull()
    expect(inDialog()).toBe(true)
    await escape()
  })

  it.each([
    ['loads', (load: ReturnType<typeof pendingLoad>) => load.resolve(saved)],
    ['fails', (load: ReturnType<typeof pendingLoad>) => load.reject(new Error('second'))],
  ])('leaves focus where the user moved it when the retry %s', async (_, finish) => {
    await openFailed()
    const load = pendingLoad()
    await retry()
    el('.waf-webhook-cancel')!.focus()
    finish(load)
    await flushPromises()
    expect(el('.waf-webhook-loading')).toBeNull()
    expect(document.activeElement).toBe(el('.waf-webhook-cancel'))
    await escape()
  })

  it('does not take focus back after closing', async () => {
    await openFailed()
    const load = pendingLoad()
    await retry()
    await escape()
    // 焦點不在任何控制項上時最容易被搶走
    trigger.blur()
    const focused = vi.spyOn(HTMLElement.prototype, 'focus')
    load.resolve(saved)
    await flushPromises()
    expect(focused).not.toHaveBeenCalled()
    focused.mockRestore()
  })

  it('ignores a stale retry and does not move focus after reopening', async () => {
    const w = await openFailed()
    const stale = pendingLoad()
    await retry()
    await escape()

    const current = pendingLoad()
    await w.setProps({ open: true })
    await until(() => expect(inDialog()).toBe(true))
    const focused = document.activeElement
    stale.resolve({ ...saved, url: 'https://stale.example.test/' })
    await flushPromises()
    expect(el('.waf-webhook-loading')).not.toBeNull()
    expect(document.activeElement).toBe(focused)
    current.resolve(saved)
    await flushPromises()
    expect(el('#waf-webhook-url')).toHaveProperty('value', saved.url)
    expect(document.activeElement).toBe(focused)
    await escape()
  })
})
