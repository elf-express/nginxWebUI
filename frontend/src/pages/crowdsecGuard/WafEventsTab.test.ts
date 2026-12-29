import { flushPromises, mount } from '@vue/test-utils'
import { SessionExpiredError } from '../../shared/http'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/i18n', () => ({
  t: (k: string) => (k === 'crowdsecGuardStr.country' ? '國家' : k),
  getLang: () => 'zh_TW',
}))

const { fetchAutoBan, fetchWafEvents, fetchServers, fetchWafStatus, saveAutoBan, syncWaf, saveWafRetention, notifyError } = vi.hoisted(() => ({
  fetchAutoBan: vi.fn(),
  saveAutoBan: vi.fn(),
  fetchWafEvents: vi.fn(),
  fetchServers: vi.fn(),
  fetchWafStatus: vi.fn(),
  syncWaf: vi.fn(),
  saveWafRetention: vi.fn(),
  notifyError: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError }))
vi.mock('./api', () => ({ fetchAutoBan, fetchWafEvents, fetchServers, fetchWafStatus, saveAutoBan, syncWaf, saveWafRetention }))

import WafEventsTab from './WafEventsTab.vue'

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})

const okStatus = { configured: true, retentionDays: 7, categories: ['vpatch'] }

beforeEach(() => {
  fetchAutoBan.mockReset().mockResolvedValue({ enabled: false, windowMinutes: 10, threshold: 20, hours: 4, saved: false, available: true })
  fetchWafEvents.mockReset().mockResolvedValue({ records: [], count: 0 })
  fetchServers.mockReset().mockResolvedValue([{ id: 's1', name: 'site1' }])
  fetchWafStatus.mockReset().mockResolvedValue(okStatus)
  syncWaf.mockReset().mockResolvedValue({ outcome: 'ok', added: 3 })
  saveWafRetention.mockReset().mockResolvedValue(undefined)
  notifyError.mockReset()
})

const ev = (id: string, ip: string, country: string | null) => ({
  id, eventTime: 1, ip, country, host: 'a.test', method: 'GET', uri: '/x', userAgent: 'ua', ruleSource: 'crs', action: 'block', message: null, rules: [],
})

describe('WafEventsTab country', () => {
  it('showsCountryUnderIpAndInExpandedRow', async () => {
    fetchWafEvents.mockResolvedValue({ records: [ev('1', '198.51.100.1', 'TW'), ev('2', '198.51.100.2', null)], count: 2 })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    const rows = w.findAll('tbody tr.ant-table-row')
    expect(rows[0].findAll('td')[2].find('.waf-ip-country').text()).toBe('TW 台灣')
    expect(rows[1].findAll('td')[2].find('.waf-ip-country').text()).toBe('—')

    const expanders = w.findAll('.ant-table-row-expand-icon')
    await expanders[0].trigger('click')
    await expanders[1].trigger('click')
    await flushPromises()
    const detail = w.findAll('.waf-detail-country').map((d) => d.text())
    expect(detail).toEqual(['TW 台灣', '—'])
    w.unmount()
  })
})

const withRules = (e: ReturnType<typeof ev>) => ({ ...e, rules: [{ ruleName: 'crowdsecurity/vpatch-x', ruleSource: 'vpatch', category: 'c', message: 'm' }] })

describe('WafEventsTab behaviour', () => {
  async function mountWith(records = [withRules(ev('1', '198.51.100.1', 'TW'))]) {
    fetchWafEvents.mockResolvedValue({ records, count: records.length })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    return w
  }

  it('shows status notices', async () => {
    fetchWafStatus.mockResolvedValue({ configured: true, retentionDays: 7, categories: [], lastError: 'x', lastErrorAt: 1, gapFrom: 1, gapTo: 2 })
    const w = await mountWith()
    expect(w.find('.waf-notice-error').exists()).toBe(true)
    expect(w.find('.waf-notice-gap').exists()).toBe(true)
    w.unmount()
  })

  it('renders every gap notice', async () => {
    const gaps = [
      { from: 1_700_000_000_000, to: 1_700_000_600_000 },
      { from: 1_700_003_600_000, to: 1_700_004_200_000 },
    ]
    fetchWafStatus.mockResolvedValue({ configured: true, retentionDays: 7, categories: [], gaps })
    const w = await mountWith()
    expect(w.findAll('.waf-notice-gap')).toHaveLength(2)
    w.unmount()
  })

  it('looks up and tunes through the injected handlers', async () => {
    fetchWafEvents.mockResolvedValue({ records: [withRules(ev('1', '198.51.100.1', 'TW'))], count: 1 })
    const lookup = vi.fn()
    const tune = vi.fn()
    const w = mount(WafEventsTab, { attachTo: document.body, global: { provide: { lookupIp: lookup, tuneRule: tune } } })
    await flushPromises()
    await w.find('.waf-lookup').trigger('click')
    expect(lookup).toHaveBeenCalledWith('198.51.100.1')
    await w.find('.ant-table-row-expand-icon').trigger('click')
    await w.find('.waf-tune').trigger('click')
    expect(tune).toHaveBeenCalledWith('crowdsecurity/vpatch-x')
    w.unmount()
  })

  it('syncs now: success, warning and failure', async () => {
    const w = await mountWith()
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    expect(syncWaf).toHaveBeenCalledTimes(1)
    syncWaf.mockResolvedValueOnce({ outcome: 'busy', added: 0 })
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    syncWaf.mockRejectedValueOnce(new Error('x'))
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('saves the retention, rejecting invalid values', async () => {
    const w = await mountWith()
    await w.find('.waf-retention-save').trigger('click')
    await flushPromises()
    expect(saveWafRetention).toHaveBeenCalledWith(7)
    const input = w.find('.waf-retention input')
    await input.setValue('')
    await input.trigger('blur')
    await w.find('.waf-retention-save').trigger('click')
    await flushPromises()
    expect(saveWafRetention).toHaveBeenCalledTimes(1)
    await input.setValue('30')
    await input.trigger('blur')
    saveWafRetention.mockRejectedValueOnce(new Error('x'))
    await w.find('.waf-retention-save').trigger('click')
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('searches by ip and pages', async () => {
    const w = await mountWith()
    await w.find('.waf-ip input').setValue('198.51')
    await w.find('.waf-ip input').trigger('keydown.enter')
    await flushPromises()
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ ip: '198.51', page: 1 }))
    ;(w.findComponent({ name: 'ATable' }).props('pagination') as { onChange: (p: number) => void }).onChange(2)
    await flushPromises()
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    for (const select of w.findAllComponents({ name: 'ASelect' })) select.vm.$emit('change')
    await flushPromises()
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }))
    w.unmount()
  })

  it('shows load errors, but not for an expired session', async () => {
    fetchWafEvents.mockRejectedValueOnce(new Error('lapi'))
    const w = mount(WafEventsTab)
    await flushPromises()
    expect(w.find('.waf-error').text()).toContain('lapi')
    fetchWafEvents.mockRejectedValueOnce(new SessionExpiredError())
    await w.find('.waf-ip input').trigger('keydown.enter')
    await flushPromises()
    expect(w.find('.waf-error').exists()).toBe(false)
    fetchWafEvents.mockRejectedValueOnce('plain')
    await w.find('.waf-ip input').trigger('keydown.enter')
    await flushPromises()
    expect(w.find('.waf-error').text()).toContain('commonStr.errorInfo')
  })

  it('auto-ban button opens panel', async () => {
    const w = await mountWith()
    expect(w.findComponent({ name: 'AModal' }).props('open')).toBe(false)
    // 沒開面板前不讀設定
    expect(fetchAutoBan).not.toHaveBeenCalled()
    const button = w.find('.waf-filters button.waf-auto-ban')
    expect(button.text()).toBe('crowdsecGuardStr.wafAutoBanSettings')
    await button.trigger('click')
    await flushPromises()
    expect(w.findComponent({ name: 'AModal' }).props('open')).toBe(true)
    expect(fetchAutoBan).toHaveBeenCalledTimes(1)
    w.findComponent({ name: 'AModal' }).vm.$emit('cancel')
    await flushPromises()
    expect(w.findComponent({ name: 'AModal' }).props('open')).toBe(false)
    w.unmount()
  })

  it('reports status and site list failures', async () => {
    fetchServers.mockRejectedValue(new Error('s'))
    fetchWafStatus.mockRejectedValue(new Error('st'))
    mount(WafEventsTab)
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(2)
  })
})
