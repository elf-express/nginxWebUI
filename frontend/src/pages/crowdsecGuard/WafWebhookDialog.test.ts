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
