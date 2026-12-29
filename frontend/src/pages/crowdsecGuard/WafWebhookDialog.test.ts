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

import { ApiError, SessionExpiredError } from '../../shared/http'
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

const buttons = (w: VueWrapper) => ({ save: !disabled(w, '.waf-webhook-save'), test: !disabled(w, '.waf-webhook-test') })
const textOf = (w: VueWrapper, selector: string) => (w.find(selector).exists() ? w.get(selector).text() : '')
const hint = (w: VueWrapper, field: string) => textOf(w, `.waf-webhook-${field}-hint`)
const hints = (w: VueWrapper) => ['url', 'window', 'threshold'].map((field) => hint(w, field))
const result = (w: VueWrapper) => textOf(w, '.waf-webhook-result')

/** 填值後移出欄位 */
async function fill(w: VueWrapper, field: string, value: string) {
  await w.get(`#waf-webhook-${field}`).setValue(value)
  await w.get(`#waf-webhook-${field}`).trigger('blur')
}

function deferred() {
  let resolve: (value?: unknown) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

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
    expect([disabled(w, '.waf-webhook-save'), disabled(w, '.waf-webhook-test')]).toEqual([true, false])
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

  it('hintsAppearAfterBlur', async () => {
    const w = await dialogWith(saved)
    await w.get('#waf-webhook-threshold').setValue('0')
    expect(hint(w, 'threshold')).toBe('')

    await w.get('#waf-webhook-threshold').trigger('blur')
    expect(hint(w, 'threshold')).toBe('crowdsecGuardStr.wafPositiveInteger')
    expect(w.get('.waf-webhook-threshold-hint').attributes('role')).toBe('alert')
    expect(w.get('#waf-webhook-threshold').attributes('aria-invalid')).toBe('true')
    expect(w.get('#waf-webhook-threshold').attributes('aria-describedby')).toBe(w.get('.waf-webhook-threshold-hint').attributes('id'))
    expect(buttons(w)).toEqual({ save: false, test: true })
    await w.get('.waf-webhook-save').trigger('click')
    expect(saveWafWebhook).not.toHaveBeenCalled()

    await w.get('#waf-webhook-threshold').setValue('30')
    expect(hint(w, 'threshold')).toBe('')
    expect(w.get('#waf-webhook-threshold').attributes('aria-describedby')).toBeUndefined()
    expect(buttons(w)).toEqual({ save: true, test: true })

    await fill(w, 'window', '1441')
    expect(hint(w, 'window')).toBe('crowdsecGuardStr.wafWebhookRange(1,1440)')
    await fill(w, 'window', '1440.5')
    expect(hint(w, 'window')).toBe('crowdsecGuardStr.wafPositiveInteger')
    await fill(w, 'window', '10')
    await fill(w, 'threshold', '1000001')
    expect(hint(w, 'threshold')).toBe('crowdsecGuardStr.wafWebhookRange(1,1000000)')
    await fill(w, 'threshold', '30')

    await fill(w, 'url', '')
    expect(hint(w, 'url')).toBe('crowdsecGuardStr.wafWebhookUrlRequired')
    expect(buttons(w)).toEqual({ save: false, test: false })
    await fill(w, 'url', 'https://')
    expect(hint(w, 'url')).toBe('crowdsecGuardStr.wafWebhookUrlInvalid')
    expect(buttons(w)).toEqual({ save: false, test: false })
    expect(saveWafWebhook).not.toHaveBeenCalled()
  })

  it('turningOnMarksAllFieldsTouched', async () => {
    const w = await dialogWith({ enabled: false })
    expect(hints(w)).toEqual(['', '', ''])

    await w.get('#waf-webhook-enabled').trigger('click')

    expect(hints(w)).toEqual([
      'crowdsecGuardStr.wafWebhookUrlRequired',
      'crowdsecGuardStr.wafPositiveInteger',
      'crowdsecGuardStr.wafPositiveInteger',
    ])
    expect(buttons(w)).toEqual({ save: false, test: false })
  })

  it('saveNeedsValidAndChanged', async () => {
    const w = await dialogWith(saved)
    expect(buttons(w).save).toBe(false)
    await fill(w, 'threshold', '30')
    expect(buttons(w).save).toBe(true)
    await fill(w, 'threshold', ' 25 ')
    expect(buttons(w).save).toBe(false)

    await w.get('#waf-webhook-enabled').trigger('click')
    await fill(w, 'url', '')
    await fill(w, 'window', '')
    await fill(w, 'threshold', '')
    expect(hints(w)).toEqual(['', '', ''])
    expect(buttons(w)).toEqual({ save: true, test: false })
  })

  it('saveSendsTrimmedForm', async () => {
    const w = await dialogWith(saved)
    await fill(w, 'url', '  https://next.example.test/hook  ')
    await fill(w, 'threshold', ' 30 ')
    const answer = deferred()
    saveWafWebhook.mockReturnValueOnce(answer.promise)
    fetchWafWebhook.mockResolvedValueOnce({ ...saved, url: 'https://next.example.test/hook', threshold: 30 })

    await w.get('.waf-webhook-save').trigger('click')
    expect(saveWafWebhook.mock.calls).toEqual([[{ enabled: true, url: 'https://next.example.test/hook', windowMinutes: '10', threshold: '30' }]])
    expect(result(w)).toBe('crowdsecGuardStr.wafSaving')
    expect(buttons(w)).toEqual({ save: false, test: false })

    answer.resolve()
    await flushPromises()
    expect(result(w)).toBe('crowdsecGuardStr.wafWebhookSaved')
    expect(fetchWafWebhook).toHaveBeenCalledTimes(2)
    expect(FIELDS.slice(1).map((id) => valueOf(w, id))).toEqual(['https://next.example.test/hook', '10', '30'])
    expect(buttons(w)).toEqual({ save: false, test: true })

    // 存好了但重讀失敗：仍是已儲存，等待期間又改的內容留著，跟送出的值比才算有改
    await fill(w, 'threshold', '31')
    const second = deferred()
    saveWafWebhook.mockReturnValueOnce(second.promise)
    fetchWafWebhook.mockRejectedValueOnce(new Error('boom'))
    await w.get('.waf-webhook-save').trigger('click')
    await fill(w, 'window', '11')
    second.resolve()
    await flushPromises()
    expect(result(w)).toBe('crowdsecGuardStr.wafWebhookSaved')
    expect(FIELDS.slice(1).map((id) => valueOf(w, id))).toEqual(['https://next.example.test/hook', '11', '31'])
    expect(buttons(w).save).toBe(true)
    await fill(w, 'window', '10')
    expect(buttons(w).save).toBe(false)
  })

  it('saveErrorKeepsTheForm', async () => {
    const w = await dialogWith({ enabled: false })
    await w.get('#waf-webhook-enabled').trigger('click')
    await fill(w, 'url', 'https://typed.example.test/')
    await fill(w, 'window', '15')
    await fill(w, 'threshold', '40')
    saveWafWebhook.mockRejectedValueOnce(new ApiError('WAF_WEBHOOK_INVALID'))

    await w.get('.waf-webhook-save').trigger('click')
    await flushPromises()

    expect(result(w)).toBe('crowdsecGuardStr.wafWebhookSaveError')
    expect(w.get('#waf-webhook-enabled').attributes('aria-checked')).toBe('true')
    expect(FIELDS.slice(1).map((id) => valueOf(w, id))).toEqual(['https://typed.example.test/', '15', '40'])
    expect(fetchWafWebhook).toHaveBeenCalledTimes(1)
    expect(buttons(w)).toEqual({ save: true, test: true })

    saveWafWebhook.mockRejectedValueOnce(new SessionExpiredError())
    await w.get('.waf-webhook-save').trigger('click')
    await flushPromises()
    expect(result(w)).toBe('')
    expect(buttons(w)).toEqual({ save: true, test: true })
  })

  it('testOnlyNeedsAValidUrl', async () => {
    const w = await dialogWith({ enabled: false, url: saved.url })
    expect(buttons(w)).toEqual({ save: false, test: true })

    const sent = deferred()
    testWafWebhook.mockReturnValueOnce(sent.promise)
    await w.get('.waf-webhook-test').trigger('click')
    expect(testWafWebhook.mock.calls).toEqual([[{ url: saved.url }]])
    expect(buttons(w).test).toBe(false)
    sent.resolve({ ok: true })
    await flushPromises()
    expect(buttons(w).test).toBe(true)

    await fill(w, 'threshold', '30')
    const answer = deferred()
    saveWafWebhook.mockReturnValueOnce(answer.promise)
    await w.get('.waf-webhook-save').trigger('click')
    expect(buttons(w)).toEqual({ save: false, test: false })
    answer.reject(new ApiError(''))
    await flushPromises()
    expect(buttons(w).test).toBe(true)
  })

  it('testSendKeepsTheForm', async () => {
    const w = await dialogWith(saved)
    await fill(w, 'threshold', '0')
    const sent = deferred()
    testWafWebhook.mockReturnValueOnce(sent.promise)

    await w.get('.waf-webhook-test').trigger('click')
    expect(testWafWebhook.mock.calls).toEqual([[{ url: saved.url, windowMinutes: 10 }]])
    expect(result(w)).toBe('crowdsecGuardStr.wafWebhookTesting')

    sent.resolve({ ok: true })
    await flushPromises()
    expect(w.get('#waf-webhook-enabled').attributes('aria-checked')).toBe('true')
    expect(FIELDS.slice(1).map((id) => valueOf(w, id))).toEqual([saved.url, '10', '0'])
    expect(hint(w, 'threshold')).toBe('crowdsecGuardStr.wafPositiveInteger')
    expect([fetchWafWebhook.mock.calls.length, saveWafWebhook.mock.calls.length]).toEqual([1, 0])

    // 關掉再開：提醒與結果都清掉，上一次測試晚到的回應不顯示
    const late = deferred()
    testWafWebhook.mockReturnValueOnce(late.promise)
    await w.get('.waf-webhook-test').trigger('click')
    await w.setProps({ open: false })
    fetchWafWebhook.mockResolvedValueOnce({ ...saved, threshold: 0 })
    await w.setProps({ open: true })
    await flushPromises()
    expect([result(w), ...hints(w)]).toEqual(['', '', '', ''])
    late.resolve({ ok: false, reason: 'timeout' })
    await flushPromises()
    expect(result(w)).toBe('')
  })

  it('testResultTexts', async () => {
    const w = await dialogWith(saved)
    const send = async () => {
      await w.get('.waf-webhook-test').trigger('click')
      await flushPromises()
      return result(w)
    }

    testWafWebhook.mockResolvedValueOnce({ ok: true })
    expect(await send()).toBe('crowdsecGuardStr.wafWebhookTestOk')
    for (const [answer, reason] of [
      [{ ok: false, reason: 'timeout' }, 'crowdsecGuardStr.wafWebhookTimeout'],
      [{ ok: false, reason: 'unreachable' }, 'crowdsecGuardStr.wafWebhookUnreachable'],
      [{ ok: false, reason: 'blocked' }, 'crowdsecGuardStr.wafWebhookBlockedAddress'],
      [{ ok: false, reason: 'http', httpStatus: 503 }, 'crowdsecGuardStr.wafWebhookHttpStatus(503)'],
      [{ ok: false, reason: 'invalid' }, 'crowdsecGuardStr.wafWebhookUrlInvalid'],
    ] as const) {
      testWafWebhook.mockResolvedValueOnce(answer)
      expect(await send()).toBe(`crowdsecGuardStr.wafWebhookTestError(${reason})`)
    }
    testWafWebhook.mockRejectedValueOnce(new ApiError('boom'))
    expect(await send()).toBe('crowdsecGuardStr.wafWebhookTestError(commonStr.errorInfo)')
    testWafWebhook.mockRejectedValueOnce(new SessionExpiredError())
    expect(await send()).toBe('')
  })
})
