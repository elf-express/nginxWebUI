import { flushPromises, mount } from '@vue/test-utils'
import { SessionExpiredError } from '../../shared/http'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// 字典有的 key 用繁中文案並代入 {0}、{1}…；沒有的回「key(參數)」，參數都驗得到
vi.mock('../../shared/i18n', () => {
  const texts: Record<string, string> = {
    'crowdsecGuardStr.country': '國家',
    'crowdsecGuardStr.wafExplanation': '發生什麼事',
    'crowdsecGuardStr.wafLastSync': '上次同步：{0}',
    'crowdsecGuardStr.wafLookupIp': '查IP',
    'crowdsecGuardStr.wafMoreRuleOne': '另有 1 條規則',
    'crowdsecGuardStr.wafMoreRules': '另有 {0} 條規則',
    'crowdsecWafStr.plainCatCrsSqli': '竄改資料庫查詢',
    'crowdsecWafStr.plainCatCrsSqliHelp': '辨識可能改變網站讀寫資料庫內容的輸入',
    'crowdsecWafStr.plainNoRule': '這筆事件沒有可顯示的規則明細',
    'crowdsecWafStr.plainUnknown': '辨識這條規則標記的異常網頁請求',
    'crowdsecWafStr.plainUnknownTitle': '其他 WAF 規則 {0}',
  }
  return {
    t: (k: string, ...a: (string | number)[]) => {
      if (texts[k]) {
        return texts[k].replace(/\{(\d+)\}/g, (_, i: string) => String(a[Number(i)]))
      }
      return a.length ? `${k}(${a.join(',')})` : k
    },
    getLang: () => 'zh_TW',
  }
})

const { fetchWafEvents, fetchServers, fetchWafStatus, syncWaf, saveWafRetention, notifyError } = vi.hoisted(() => ({
  fetchWafEvents: vi.fn(),
  fetchServers: vi.fn(),
  fetchWafStatus: vi.fn(),
  syncWaf: vi.fn(),
  saveWafRetention: vi.fn(),
  notifyError: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError }))
vi.mock('./api', () => ({ fetchWafEvents, fetchServers, fetchWafStatus, syncWaf, saveWafRetention }))

import WafEventsTab from './WafEventsTab.vue'

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})

const okStatus = { configured: true, retentionDays: 7, categories: ['vpatch'] }

beforeEach(() => {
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

  it('reports status and site list failures', async () => {
    fetchServers.mockRejectedValue(new Error('s'))
    fetchWafStatus.mockRejectedValue(new Error('st'))
    mount(WafEventsTab)
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(2)
  })
})

describe('WafEventsTab plain columns', () => {
  const SQLI = { ruleName: '942100', ruleSource: 'crs', category: 'crs-sqli', message: 'SQL Injection Attack' }
  const ENV = { ruleName: 'crowdsecurity/vpatch-env-access', ruleSource: 'vpatch', category: 'vpatch', message: 'env' }
  const LFI = { ruleName: '930130', ruleSource: 'crs', category: 'crs-lfi', message: 'Restricted File Access Attempt' }

  async function mountRows(...rules: (typeof SQLI)[][]) {
    const records = rules.map((r, i) => ({ ...ev(String(i + 1), `198.51.100.${i + 1}`, 'TW'), rules: r }))
    fetchWafEvents.mockResolvedValue({ records, count: records.length })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    return w
  }
  type Wrapper = Awaited<ReturnType<typeof mountRows>>

  /** 依欄名取儲存格，之後加欄位時不用改位置 */
  function cell(w: Wrapper, row: number, title: string) {
    const i = w.findAll('thead th').findIndex((th) => th.text() === title)
    expect(i, title).toBeGreaterThanOrEqual(0)
    return w.findAll('tbody tr.ant-table-row')[row].findAll('td')[i]
  }

  it('summarises the rules column', async () => {
    const w = await mountRows([SQLI], [ENV, LFI], [ENV, LFI, SQLI], [])
    const tags = [0, 1, 2, 3].map((i) => {
      const c = cell(w, i, 'crowdsecGuardStr.wafRules')
      return [c.findAll('.waf-rule').map((x) => x.text()), c.findAll('.waf-rule-more').map((x) => x.text())]
    })
    expect(tags).toEqual([
      [['CRS 942100'], []],
      [['vpatch-env-access'], ['另有 1 條規則']],
      [['vpatch-env-access'], ['另有 2 條規則']],
      [[], []],
    ])
    expect(cell(w, 3, 'crowdsecGuardStr.wafRules').text()).toBe('—')
    w.unmount()
  })

  it('shows the plain explanation of the first rule', async () => {
    const w = await mountRows([SQLI, LFI], [ENV, SQLI])
    const titles = w.findAll('thead th').map((th) => th.text())
    expect(titles.indexOf('發生什麼事')).toBe(titles.indexOf('crowdsecGuardStr.wafRules') + 1)
    expect(titles.indexOf('crowdsecGuardStr.wafAction')).toBe(titles.indexOf('發生什麼事') + 1)
    const sqli = cell(w, 0, '發生什麼事')
    expect(sqli.get('.waf-explain-name').text()).toBe('竄改資料庫查詢')
    expect(sqli.get('.waf-explain-help').text()).toBe('辨識可能改變網站讀寫資料庫內容的輸入')
    const env = cell(w, 1, '發生什麼事')
    expect(env.get('.waf-explain-name').text()).toBe('crowdsecWafStr.plainCatVpatch')
    expect(env.get('.waf-explain-help').text()).toBe('crowdsecWafStr.plainCatVpatchHelp')
    w.unmount()
  })

  it('falls back to the generic explanation for an unknown category', async () => {
    const w = await mountRows([{ ...SQLI, ruleName: '999900', category: 'crs-new' }])
    const c = cell(w, 0, '發生什麼事')
    expect(c.get('.waf-explain-name').text()).toBe('其他 WAF 規則 999900')
    expect(c.get('.waf-explain-help').text()).toBe('辨識這條規則標記的異常網頁請求')
    w.unmount()
  })

  it('shows the no-rule text', async () => {
    const w = await mountRows([])
    expect(cell(w, 0, '發生什麼事').text()).toBe('這筆事件沒有可顯示的規則明細')
    expect(cell(w, 0, '發生什麼事').find('.waf-explain-name').exists()).toBe(false)
    w.unmount()
  })

  it('labels the lookup button 查IP', async () => {
    const w = await mountRows([SQLI], [ENV])
    const buttons = w.findAll('.waf-lookup')
    expect(buttons.map((b) => b.text())).toEqual(['查IP', '查IP'])
    expect(buttons.map((b) => b.attributes('aria-label'))).toEqual(['查IP 198.51.100.1', '查IP 198.51.100.2'])
    w.unmount()
  })

  it('shows event time to the minute', async () => {
    const at = new Date(2026, 11, 29, 14, 52, 37).getTime()
    fetchWafStatus.mockResolvedValue({ ...okStatus, lastSyncAt: at })
    fetchWafEvents.mockResolvedValue({ records: [{ ...ev('1', '198.51.100.1', 'TW'), eventTime: at }], count: 1 })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    expect(cell(w, 0, 'crowdsecGuardStr.wafTime').text()).toBe('2026-12-29 14:52')
    expect(w.get('.waf-last-sync').text()).toBe('上次同步：2026-12-29 14:52:37')
    w.unmount()
  })
})
