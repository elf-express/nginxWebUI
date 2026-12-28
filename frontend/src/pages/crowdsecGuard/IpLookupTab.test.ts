import { flushPromises, mount } from '@vue/test-utils'
import { Popconfirm } from 'ant-design-vue'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/i18n', () => ({
  t: (k: string) => (k === 'crowdsecGuardStr.country' ? '國家' : k),
  getLang: () => 'zh_TW',
}))

const { lookupIp, whitelistIp, notifyError } = vi.hoisted(() => ({ lookupIp: vi.fn(), whitelistIp: vi.fn(), notifyError: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError }))
vi.mock('./api', () => ({
  lookupIp,
  whitelistIp,
  fetchActiveHttpServers: vi.fn().mockResolvedValue([]),
  fetchBlocked: vi.fn().mockResolvedValue({ rows: [], hostSupported: true, truncated: false, readable: true, rowsTruncated: false, maxRows: 200 }),
}))

import IpLookupTab from './IpLookupTab.vue'

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})

const result = (country: string | null, extra: Record<string, unknown> = {}) => ({
  result: { ip: '203.0.113.5', country, asn: null, layers: [], blockedBy: 'none' },
  serverNames: {},
  ...extra,
})

beforeEach(() => {
  lookupIp.mockReset()
  whitelistIp.mockReset().mockResolvedValue({ denyAllow: 'added', crowdsec: 'ok', deleted: 0, rangesKept: 0, allowExact: true })
  notifyError.mockReset()
})

async function lookup(country: string | null) {
  lookupIp.mockResolvedValue(result(country))
  const w = mount(IpLookupTab, { props: { ip: '203.0.113.5' } })
  await flushPromises()
  return w.find('.ip-meta').findAll('tr')[0].text()
}

describe('IpLookupTab country', () => {
  it('showsCountryNameInLookupResult', async () => {
    expect(await lookup('SG')).toContain('SG 新加坡')
    expect(await lookup(null)).toContain('—')
  })
})

describe('IpLookupTab behaviour', () => {
  const full = {
    result: {
      ip: '203.0.113.5',
      country: 'TW',
      asn: { number: 64500, org: 'Example' },
      blockedBy: 'crowdsec',
      layers: [
        { layer: 'allowlist', state: 'none', lists: [] },
        {
          layer: 'geo',
          state: 'blocked',
          lists: ['g1'],
          reason: 'db.unavailable',
          details: [{ scope: 's1', source: 'server', mode: 1, hasCountries: true, blocked: true }],
          decisions: [],
        },
        {
          layer: 'crowdsec',
          state: 'blocked',
          lists: [],
          details: [],
          decisions: [{ id: 1, type: 'ban', scope: 'Ip', value: '203.0.113.5', origin: 'cscli', scenario: 'manual', duration: '4h' }],
        },
      ],
    },
    serverNames: { s1: 'Site One' },
    wafEvents: [
      { id: 'e1', eventTime: 1, ip: '203.0.113.5', host: 'a.test', method: 'GET', uri: '/x', ruleSource: 'vpatch', action: 'block', rules: [{ ruleName: 'r', ruleSource: 'vpatch', category: 'c' }] },
    ],
  }

  it('renders layers, asn and recent WAF events', async () => {
    lookupIp.mockResolvedValue(full)
    const w = mount(IpLookupTab, { props: { ip: '203.0.113.5' } })
    await flushPromises()
    expect(w.find('.ip-meta').text()).toContain('AS64500 Example')
    expect(w.findAll('.ip-layer').length).toBe(3)
    expect(w.find('.ip-geo-site').text()).toContain('Site One')
    expect(w.find('.ip-waf-item').exists()).toBe(true)
  })

  it('shows the empty WAF note when there are no events', async () => {
    lookupIp.mockResolvedValue(result('TW'))
    const w = mount(IpLookupTab, { props: { ip: '203.0.113.5' } })
    await flushPromises()
    expect(w.find('.ip-waf-none').exists()).toBe(true)
  })

  async function lookupWith(extra: Record<string, unknown>) {
    lookupIp.mockResolvedValue(result('TW', extra))
    const w = mount(IpLookupTab, { props: { ip: '203.0.113.5' } })
    await flushPromises()
    return w
  }

  it('shows read failure instead of none', async () => {
    const w = await lookupWith({ wafEventsFailed: true, wafEvents: [] })
    const failed = w.find('.ip-waf-failed')
    expect(failed.text()).toBe('crowdsecGuardStr.wafRecentFailed')
    expect(failed.attributes('role')).toBe('alert')
    expect(w.find('.ip-waf-none').exists()).toBe(false)
  })

  it('shows none when not failed', async () => {
    const w = await lookupWith({ wafEventsFailed: false, wafEvents: [] })
    expect(w.find('.ip-waf-none').exists()).toBe(true)
    expect(w.find('.ip-waf-failed').exists()).toBe(false)
  })

  it('missing flag means not failed', async () => {
    const w = await lookupWith({ wafEvents: [] })
    expect(w.find('.ip-waf-none').exists()).toBe(true)
    expect(w.find('.ip-waf-failed').exists()).toBe(false)
  })

  it('looks up through the search box and emits query', async () => {
    lookupIp.mockResolvedValue(result('TW'))
    const w = mount(IpLookupTab)
    await w.find('.ip-input input').setValue('  198.51.100.7 ')
    await w.find('.ip-input input').trigger('keydown.enter')
    await flushPromises()
    expect(lookupIp).toHaveBeenCalledWith('198.51.100.7')
    expect(w.emitted('query')![0]).toEqual(['198.51.100.7'])
  })

  it('ignores a blank query and reports lookup failures', async () => {
    const w = mount(IpLookupTab)
    await w.find('.ip-input input').setValue('   ')
    await w.find('.ip-input input').trigger('keydown.enter')
    await flushPromises()
    expect(lookupIp).not.toHaveBeenCalled()
    lookupIp.mockRejectedValue(new Error('x'))
    await w.setProps({ ip: '203.0.113.9' })
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
    expect(w.find('.ip-result').exists()).toBe(false)
  })

  it('adds the ip to the whitelist and looks it up again', async () => {
    lookupIp.mockResolvedValue(result('TW'))
    const w = mount(IpLookupTab, { props: { ip: '203.0.113.5' } })
    await flushPromises()
    w.findComponent(Popconfirm).vm.$emit('confirm')
    await flushPromises()
    expect(whitelistIp).toHaveBeenCalledWith('203.0.113.5')
    expect(lookupIp).toHaveBeenCalledTimes(2)
    // 警告訊息與失敗
    whitelistIp.mockResolvedValueOnce({ denyAllow: 'added', crowdsec: 'failed', deleted: 0, rangesKept: 0, allowExact: true, error: 'e' })
    w.findComponent(Popconfirm).vm.$emit('confirm')
    await flushPromises()
    whitelistIp.mockRejectedValueOnce(new Error('x'))
    w.findComponent(Popconfirm).vm.$emit('confirm')
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
  })

  it('does not re-lookup after whitelisting when the ip changed meanwhile', async () => {
    lookupIp.mockResolvedValue(result('TW'))
    const w = mount(IpLookupTab, { props: { ip: '203.0.113.5' } })
    await flushPromises()
    let release!: () => void
    whitelistIp.mockReturnValueOnce(new Promise((r) => { release = () => r({ denyAllow: 'added', crowdsec: 'ok', deleted: 0, rangesKept: 0, allowExact: true }) }))
    w.findComponent(Popconfirm).vm.$emit('confirm')
    await w.setProps({ ip: '203.0.113.6' })
    await flushPromises()
    const calls = lookupIp.mock.calls.length
    release()
    await flushPromises()
    expect(lookupIp.mock.calls.length).toBe(calls)
  })

  it('hides the whitelist button when the allowlist already lets it through', async () => {
    lookupIp.mockResolvedValue({ ...result('TW'), result: { ip: '203.0.113.5', country: 'TW', asn: null, layers: [], blockedBy: 'allowlist' } })
    const w = mount(IpLookupTab, { props: { ip: '203.0.113.5' } })
    await flushPromises()
    expect(w.findComponent(Popconfirm).exists()).toBe(false)
  })
})
