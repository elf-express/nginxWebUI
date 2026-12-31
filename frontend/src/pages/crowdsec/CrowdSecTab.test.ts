import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { InputNumber, message, RadioGroup, Input } from 'ant-design-vue'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionExpiredError } from '../../shared/http'
import type { RuleUpdate } from './store'
import { formatEpochSeconds, formatIsoTime } from './view'

vi.mock('../../shared/i18n', () => ({
  t: (k: string, ...a: (string | number)[]) => (a.length ? `${k}(${a.join(',')})` : k),
  getLang: () => 'zh_TW',
}))

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('../../shared/http', () => ({ get, post, SessionExpiredError: class extends Error {} }))

import CrowdSecTab from './CrowdSecTab.vue'

const secret = { masked: '', source: 'NONE', configured: false, file: '', env: '' }
const config = {
  lapiUrl: 'http://crowdsec:8080',
  lapiUrlEnv: 'CROWDSEC_LAPI_URL',
  bouncerKey: secret,
  machineId: 'nginxwebui',
  machinePassword: secret,
  graceSeconds: 120,
  state: null,
  configured: false,
}
const challenge = {
  enabled: false,
  mode: 'builtin',
  style: 'auto',
  externalUrl: '',
  ttlMinutes: 60,
  lastError: '',
  problem: '',
  cookieSecret: { ...secret },
  ticketSecret: { ...secret },
}

const CHECKED_AT = '2026-12-31T19:04:05Z'
const ok: RuleUpdate = {
  checkedAt: CHECKED_AT,
  result: 'ok',
  reason: '',
  changed: true,
  lastSuccessAt: CHECKED_AT,
  rulesChangedAt: '2026-12-31',
}
const failed: RuleUpdate = {
  checkedAt: CHECKED_AT,
  result: 'failed',
  reason: 'unreachable',
  changed: false,
  lastSuccessAt: '2026-12-29T19:03:00Z',
  rulesChangedAt: '2026-12-30',
}
const NONE = ['crowdsecStr.ruleNoRecord', 'crowdsecStr.ruleNoRecord', 'crowdsecStr.ruleNoRecord']
const FAILED_ROWS = ['2026-12-30', formatIsoTime(CHECKED_AT), 'crowdsecStr.ruleUpdateFailed(2026-12-30)']

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

describe('CrowdSecTab rule update rows', () => {
  it.each([
    { name: 'an ok result', extra: { ruleUpdate: ok }, rows: ['2026-12-31', formatIsoTime(CHECKED_AT), 'crowdsecStr.ruleUpdateOk'] },
    { name: 'a failed result', extra: { ruleUpdate: failed }, rows: FAILED_ROWS },
    { name: 'a failed result without any success', extra: { ruleUpdate: { ...failed, lastSuccessAt: null } }, rows: FAILED_ROWS },
    { name: 'no record for a null result', extra: { ruleUpdate: null }, rows: NONE },
    { name: 'no record for a response without the key', extra: {}, rows: NONE },
  ])('shows $name', async ({ extra, rows }) => {
    get.mockImplementation((url: string) => {
      if (url.endsWith('/getConfig')) return Promise.resolve({ ...config, ...extra })
      if (url.endsWith('/status')) return Promise.resolve({ lapi: 'ok', bouncerKey: 'ok', machine: 'ok' })
      return Promise.resolve(challenge)
    })

    const w = mount(CrowdSecTab)
    await flushPromises()

    expect(
      ['.crowdsec-rule-version', '.crowdsec-rule-checked', '.crowdsec-rule-result'].map((c) => w.get(c).text()),
    ).toEqual(rows)
    expect(w.findAll('.ant-descriptions-item-label').slice(1, 5).map((l) => l.text())).toEqual([
      'crowdsecStr.lastOk',
      'crowdsecStr.ruleVersion',
      'crowdsecStr.ruleChecked',
      'crowdsecStr.ruleResult',
    ])
    expect(w.find('.crowdsec-last-ok').exists()).toBe(true)
    expect(w.find('.crowdsec-test').exists()).toBe(true)
  })
})

describe('CrowdSecTab existing connection and challenge behaviour', () => {
  const ticket = { masked: 'tk****', source: 'ENV', configured: true, file: '/run/secrets/ticket', env: 'TICKET_ENV' }
  const enabled = { ...challenge, enabled: true, ticketSecret: ticket }
  const wrappers: { unmount: () => void }[] = []
  let served: { config: object; challenge: object }
  const errorToast = vi.fn()
  const successToast = vi.fn()

  beforeEach(() => {
    served = { config, challenge: enabled }
    get.mockImplementation((url: string) => {
      if (url.endsWith('/getConfig')) return Promise.resolve({ ...served.config })
      if (url.endsWith('/status')) return Promise.resolve({ lapi: 'ok', bouncerKey: 'ok', machine: 'ok' })
      return Promise.resolve({ ...served.challenge })
    })
    post.mockResolvedValue(undefined)
    vi.spyOn(message, 'error').mockImplementation(errorToast as never)
    vi.spyOn(message, 'success').mockImplementation(successToast as never)
  })

  afterEach(() => {
    wrappers.splice(0).forEach((w) => w.unmount())
    vi.restoreAllMocks()
  })

  async function open() {
    const w = mount(CrowdSecTab)
    wrappers.push(w)
    await flushPromises()
    return w
  }

  type Wrapper = Awaited<ReturnType<typeof open>>

  async function click(w: Wrapper, selector: string) {
    await w.get(selector).trigger('click')
    await flushPromises()
  }

  // antd 表單元件以 update:value 回報輸入值
  async function enter(target: { vm: unknown } | undefined, value: unknown) {
    ;(target!.vm as { $emit: (event: string, value: unknown) => void }).$emit('update:value', value)
    await flushPromises()
  }

  it('shows a load failure and recovers on reload', async () => {
    const boom = new Error('boom')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    get.mockImplementationOnce(() => Promise.reject(boom))

    const w = await open()

    expect(w.get('.ant-alert-error').text()).toContain('spaStr.loadFailed')
    expect(w.find('.crowdsec-desc').exists()).toBe(false)
    expect(w.find('.crowdsec-challenge').exists()).toBe(false)
    expect(log).toHaveBeenCalledWith(boom)

    await click(w, '.ant-alert-error button')

    expect(w.find('.ant-alert-error').exists()).toBe(false)
    expect(w.find('.crowdsec-desc').exists()).toBe(true)
    expect(w.find('.crowdsec-challenge').exists()).toBe(true)
  })

  it('shows no error when the session expired while loading', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    get.mockImplementationOnce(() => Promise.reject(new SessionExpiredError()))

    const w = await open()

    expect(w.find('.ant-alert-error').exists()).toBe(false)
    expect(w.find('.crowdsec-desc').exists()).toBe(false)
    expect(log).not.toHaveBeenCalled()
  })

  it('shows configured credentials, the last success and both challenge problems', async () => {
    const key = { masked: 'ab****', source: 'SECRETS_FILE', configured: true, file: '', env: '' }
    served = {
      config: { ...config, lapiUrl: '', bouncerKey: key, machinePassword: key, state: { lastOk: 1000000 } },
      challenge: { ...enabled, cookieSecret: key, lastError: 'TICKET_SECRET_MISSING', problem: 'EXTERNAL_URL_MISSING' },
    }

    const w = await open()

    expect(w.get('.crowdsec-light').attributes('data-light')).toBe('green')
    expect(w.get('.crowdsec-last-ok').text()).toBe(formatEpochSeconds(1000000))
    expect(w.get('.crowdsec-lapi').text()).toContain('crowdsecStr.envHint(CROWDSEC_LAPI_URL)')
    expect(w.get('.crowdsec-bouncer').text()).toContain('ab****')
    expect(w.get('.crowdsec-bouncer').text()).toContain('crowdsecStr.sourceSecretsFile')
    expect(w.get('.crowdsec-machine').text()).toContain('crowdsecStr.sourceSecretsFile')
    expect(w.get('.crowdsec-challenge-cookie').text()).toContain('ab****')
    expect(w.get('.crowdsec-challenge-ticket').text()).toContain('crowdsecStr.sourceEnv')
    expect(w.get('.crowdsec-challenge-status').text()).toBe(
      'crowdsecStr.challengeLastApplycrowdsecStr.challengeErrTicket(/run/secrets/ticket,TICKET_ENV) ' +
        'crowdsecStr.challengeErrUrl(/run/secrets/ticket,TICKET_ENV)',
    )
  })

  it('shows hints and disables the challenge actions when the challenge page is off', async () => {
    served = { config, challenge }

    const w = await open()

    expect(w.get('.crowdsec-challenge-status').text()).toBe('crowdsecStr.challengeStatusOk')
    expect(w.get('.crowdsec-challenge-cookie').text()).toBe('crowdsecStr.challengeWillGenerate')
    expect(w.get('.crowdsec-challenge-ticket').text()).toContain('crowdsecStr.notConfigured')
    expect(w.find('.crowdsec-challenge-disabled').exists()).toBe(true)
    expect(w.get('.crowdsec-challenge-save').attributes('disabled')).toBeDefined()
    expect(w.get('.crowdsec-challenge-preview').attributes('disabled')).toBeDefined()
  })

  it('saves a valid grace period and rejects invalid ones', async () => {
    const w = await open()

    for (const value of [5, null]) {
      await enter(w.findAllComponents(InputNumber)[0], value)
      await click(w, '.crowdsec-save')
    }

    expect(errorToast.mock.calls).toEqual([['crowdsecStr.invalidGrace'], ['crowdsecStr.invalidGrace']])
    expect(post).not.toHaveBeenCalled()

    await enter(w.findAllComponents(InputNumber)[0], 300)
    await click(w, '.crowdsec-save')

    expect(post).toHaveBeenCalledWith('/adminPage/crowdsec/saveConfig', { graceSeconds: 300 })
    expect(successToast).toHaveBeenCalledWith('crowdsecStr.saved')
  })

  it('stays quiet and leaves the buttons usable when the session expired during an action', async () => {
    const w = await open()
    post.mockRejectedValue(new SessionExpiredError())

    await click(w, '.crowdsec-save')
    await click(w, '.crowdsec-challenge-save')
    get.mockImplementation(() => Promise.reject(new SessionExpiredError()))
    await click(w, '.crowdsec-test')

    expect(post).toHaveBeenCalledTimes(2)
    expect(errorToast).not.toHaveBeenCalled()
    expect(successToast).not.toHaveBeenCalled()
    expect(w.findAll('.ant-btn-loading')).toHaveLength(0)
  })

  it.each([
    { name: 'a lifetime below the minimum', mode: 'builtin', url: '', ttl: 1, ticketReady: true, error: 'crowdsecStr.invalidTtl' },
    { name: 'a cleared lifetime', mode: 'builtin', url: '', ttl: null, ticketReady: true, error: 'crowdsecStr.invalidTtl' },
    { name: 'external mode without a URL', mode: 'external', url: '', ttl: 30, ticketReady: true, error: 'crowdsecStr.invalidExternalUrl' },
    { name: 'a malformed URL in builtin mode', mode: 'builtin', url: 'ftp://verify', ttl: 30, ticketReady: true, error: 'crowdsecStr.invalidExternalUrl' },
    { name: 'external mode without a ticket secret', mode: 'external', url: 'https://verify.example/', ttl: 30, ticketReady: false, error: 'crowdsecStr.ticketSecretRequired' },
  ])('does not save the challenge with $name', async ({ mode, url, ttl, ticketReady, error }) => {
    served.challenge = ticketReady ? enabled : { ...enabled, ticketSecret: { ...secret } }
    const w = await open()

    await enter(w.findAllComponents(RadioGroup)[0], mode)
    await enter(w.findAllComponents(Input)[0], url)
    await enter(w.findAllComponents(InputNumber)[1], ttl)
    await click(w, '.crowdsec-challenge-save')

    expect(errorToast.mock.calls).toEqual([[error]])
    expect(post).not.toHaveBeenCalled()
  })

  it('saves trimmed external settings and previews that URL', async () => {
    const openWindow = vi.spyOn(window, 'open').mockImplementation(() => null)
    const w = await open()
    await enter(w.findAllComponents(RadioGroup)[0], 'external')
    await enter(w.findAllComponents(Input)[0], ' https://verify.example/ ')
    await enter(w.findAllComponents(InputNumber)[1], 30)
    served.challenge = { ...enabled, mode: 'external', externalUrl: 'https://verify.example/', ttlMinutes: 30 }

    await click(w, '.crowdsec-challenge-save')

    expect(post).toHaveBeenCalledWith('/adminPage/crowdsec/saveChallenge', {
      mode: 'external',
      style: 'auto',
      externalUrl: 'https://verify.example/',
      ttlMinutes: 30,
    })
    expect(successToast).toHaveBeenCalledWith('crowdsecStr.saved')
    expect((w.get('input.crowdsec-challenge-url').element as HTMLInputElement).value).toBe('https://verify.example/')

    await click(w, '.crowdsec-challenge-preview')

    expect(openWindow).toHaveBeenCalledWith('https://verify.example/', '_blank', 'noopener')
  })

  it('previews the built-in page with the chosen style', async () => {
    const openWindow = vi.spyOn(window, 'open').mockImplementation(() => null)
    const w = await open()

    await enter(w.findAllComponents(RadioGroup)[1], 'checkbox')
    await click(w, '.crowdsec-challenge-preview')

    expect(openWindow).toHaveBeenCalledWith('/adminPage/crowdsec/challengePreview?style=checkbox', '_blank', 'noopener')
  })
})
