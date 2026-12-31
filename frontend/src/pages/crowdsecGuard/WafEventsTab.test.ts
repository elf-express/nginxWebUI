import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { SessionExpiredError } from '../../shared/http'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// 字典有的 key 用繁中文案並代入 {0}、{1}…；沒有的回「key(參數)」，參數都驗得到
vi.mock('../../shared/i18n', () => {
  const texts: Record<string, string> = {
    'crowdsecGuardStr.country': '國家',
    'crowdsecGuardStr.wafBanStatusUnknown': '目前無法確認封鎖狀態',
    'crowdsecGuardStr.wafCollapseEvent': '收合 {0} 在 {1} 的事件',
    'crowdsecGuardStr.wafExpandEvent': '展開 {0} 在 {1} 的事件',
    'crowdsecGuardStr.wafExplanation': '發生什麼事',
    'crowdsecGuardStr.wafHandling': '需要處理嗎',
    'crowdsecGuardStr.wafHandlingUnknown': '無法判斷',
    'crowdsecGuardStr.wafLastSync': '上次同步：{0}',
    'crowdsecGuardStr.wafListEmpty': '沒有符合目前篩選條件的 WAF 事件',
    'crowdsecGuardStr.wafListError': '無法載入 WAF 事件',
    'crowdsecGuardStr.wafListLoading': '正在載入 WAF 事件…',
    'crowdsecGuardStr.wafListRecovered': 'WAF 事件已載入',
    'crowdsecGuardStr.wafLookupIp': '查IP',
    'crowdsecGuardStr.wafMoreRuleOne': '另有 1 條規則',
    'crowdsecGuardStr.wafMoreRules': '另有 {0} 條規則',
    'crowdsecGuardStr.wafNoAction': '已擋下，不用處理',
    'crowdsecGuardStr.wafSelectEvent': 'crowdsecGuardStr.wafSelectEvent|{0}|{1}',
    'crowdsecGuardStr.wafSelected': 'crowdsecGuardStr.wafSelected|{0}',
    'crowdsecWafStr.originalEnglishRule': '查看 {0} 的英文原文',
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
const { fetchWafWebhook, saveWafWebhook, testWafWebhook } = vi.hoisted(() => ({
  fetchWafWebhook: vi.fn(),
  saveWafWebhook: vi.fn(),
  testWafWebhook: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError }))
vi.mock('./api', () => ({ fetchAutoBan, fetchWafEvents, fetchServers, fetchWafStatus, saveAutoBan, syncWaf, saveWafRetention, previewTargets: vi.fn(), applyTargets: vi.fn(), fetchWafWebhook, saveWafWebhook, testWafWebhook }))

import WafEventsTab from './WafEventsTab.vue'
import WafTargetDialog from './WafTargetDialog.vue'
import { formatMinute } from './view'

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

/** 依欄名取儲存格，之後加欄位時不用改位置 */
function cell(w: VueWrapper, row: number, title: string) {
  const i = w.findAll('thead th').findIndex((th) => th.text() === title)
  expect(i, title).toBeGreaterThanOrEqual(0)
  return w.findAll('tbody tr.ant-table-row')[row].findAll('td')[i]
}

describe('WafEventsTab country', () => {
  it('showsCountryUnderIpAndInExpandedRow', async () => {
    fetchWafEvents.mockResolvedValue({ records: [ev('1', '198.51.100.1', 'TW'), ev('2', '198.51.100.2', null)], count: 2 })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    const rows = w.findAll('tbody tr.ant-table-row')
    expect(rows[0].findAll('td')[3].find('.waf-ip-country').text()).toBe('TW 台灣')
    expect(rows[1].findAll('td')[3].find('.waf-ip-country').text()).toBe('—')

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

  it('webhook button opens the dialog', async () => {
    fetchWafWebhook.mockReset().mockResolvedValue({ enabled: false })
    const w = await mountWith()
    expect(w.get('.waf-webhook-open').text()).toBe('crowdsecGuardStr.wafWebhookSettings')
    expect(fetchWafWebhook).not.toHaveBeenCalled()
    await w.get('.waf-webhook-open').trigger('click')
    await flushPromises()
    expect(fetchWafWebhook).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('#waf-webhook-url')).not.toBeNull()
    w.unmount()
  })

  it.each([
    ['loads', () => fetchWafWebhook.mockResolvedValueOnce({ enabled: false }), '#waf-webhook-url'],
    ['fails again', () => fetchWafWebhook.mockRejectedValueOnce(new Error('second')), '.waf-webhook-retry'],
  ])('Escape returns focus to the webhook button after a retry %s', async (_, nextReply, shown) => {
    fetchWafWebhook.mockReset().mockRejectedValueOnce(new Error('first'))
    nextReply()
    // transition 不用替身，Modal 才會在關閉後還焦點
    const w = mount(WafEventsTab, { attachTo: document.body, global: { stubs: { transition: false } } })
    await flushPromises()
    const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 })
    const inDialog = (selector: string) => document.querySelector<HTMLElement>(`.ant-modal-wrap ${selector}`)
    const trigger = w.get('.waf-webhook-open').element as HTMLButtonElement
    trigger.focus()
    trigger.click()
    await until(() => {
      expect(inDialog('.waf-webhook-retry')).not.toBeNull()
      expect(document.activeElement!.closest('.ant-modal-wrap')).not.toBeNull()
    })
    const retry = inDialog('.waf-webhook-retry')!
    retry.focus()
    retry.click()
    await flushPromises()
    expect(fetchWafWebhook).toHaveBeenCalledTimes(2)
    expect(inDialog(shown)).not.toBeNull()

    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
    await until(() => expect(document.activeElement).toBe(trigger))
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

describe('WafEventsTab expanded row', () => {
  const ENV = { ruleName: 'crowdsecurity/vpatch-env-access', ruleSource: 'vpatch', category: 'vpatch', message: 'Detect access to .env files' }
  const LFI = { ruleName: '930130', ruleSource: 'crs', category: 'crs-lfi', message: 'Restricted File Access Attempt' }
  const PHPUNIT = { ruleName: 'crowdsecurity/vpatch-CVE-2017-9841', ruleSource: 'vpatch', category: 'vpatch', message: 'PHPUnit RCE', product: 'PHPUnit', cves: ['CVE-2017-9841'] }
  const AT = new Date(2026, 11, 29, 14, 52, 37).getTime()

  /** 開事件頁並展開唯一一筆事件；event、page 補上事件與回應的其他欄位 */
  async function mountExpanded(rules: object[], event: object = {}, page: object = {}) {
    fetchWafEvents.mockResolvedValue({ records: [{ ...ev('1', '198.51.100.24', 'TW'), eventTime: AT, rules, ...event }], count: 1, ...page })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    await w.get('.ant-table-row-expand-icon').trigger('click')
    return w
  }

  it('lists each rule in order with plain text', async () => {
    const w = await mountExpanded([ENV, LFI])
    const items = w.findAll('.waf-detail-rules li')
    const parts = ['waf-rule-title', 'waf-rule-help', 'waf-rule-text', 'waf-rule-original', 'waf-tune']
    const order = items.map((li) => [...li.element.children].map((e) => parts.find((c) => e.classList.contains(c))))
    // 第一條的類別說明與規則說明是同一句，只列一次
    expect(order).toEqual([parts.filter((c) => c !== 'waf-rule-help'), parts])
    expect(items.map((li) => li.get('.waf-rule-title').text())).toEqual([
      'crowdsecWafStr.plainCatVpatch',
      'crowdsecWafStr.plainFamilyTitle(crowdsecWafStr.plainCatCrsLfi,930130)',
    ])
    expect(items.map((li) => li.get('.waf-rule-text').text())).toEqual(['crowdsecWafStr.plainCatVpatchHelp', 'crowdsecWafStr.plainCatCrsLfiRule'])
    expect(items[1].get('.waf-rule-help').text()).toBe('crowdsecWafStr.plainCatCrsLfiHelp')
    w.unmount()
  })

  it('uses product and cves for vpatch rules', async () => {
    const w = await mountExpanded([PHPUNIT])
    const li = w.get('.waf-detail-rules li')
    expect(li.get('.waf-rule-title').text()).toBe('crowdsecWafStr.plainTitleWithProduct(PHPUnit)')
    expect(li.get('.waf-rule-help').text()).toBe('crowdsecWafStr.plainCatVpatchHelp')
    expect(li.get('.waf-rule-text').text()).toBe('crowdsecWafStr.plainTextWithProductCve(PHPUnit,CVE-2017-9841)')
    w.unmount()
  })

  it('leaves out the category help for an unknown category', async () => {
    const w = await mountExpanded([{ ...LFI, ruleName: '999900', category: 'crs-new' }])
    const li = w.get('.waf-detail-rules li')
    expect(li.get('.waf-rule-title').text()).toBe('其他 WAF 規則 999900')
    expect(li.find('.waf-rule-help').exists()).toBe(false)
    expect(li.get('.waf-rule-text').text()).toBe('辨識這條規則標記的異常網頁請求')
    w.unmount()
  })

  it('shows the no-rule text when expanded', async () => {
    const w = await mountExpanded([])
    expect(w.get('.waf-detail').text()).toContain('這筆事件沒有可顯示的規則明細')
    expect(w.find('.waf-detail-rules').exists()).toBe(false)
    w.unmount()
  })

  it('keeps the English message in the DOM', async () => {
    const w = await mountExpanded([ENV, LFI])
    expect(w.get('.waf-detail-rules').text()).toContain('Detect access to .env files')
    expect(w.get('.waf-detail-rules').text()).toContain('Restricted File Access Attempt')
    w.unmount()
  })

  it.each([['null', null], ['blank', '  ']])('says the original is missing when the message is %s', async (_, message) => {
    const w = await mountExpanded([{ ...LFI, message }])
    const original = w.get('details.waf-rule-original')
    expect(original.find('dl').exists()).toBe(false)
    expect(original.get('p').text()).toBe('crowdsecWafStr.originalMissing')
    w.unmount()
  })

  it('shows hint explanations when expanded', async () => {
    const w = await mountExpanded([LFI], { hints: ['suggestBan', 'falsePositive'] }, { hintsKnown: true })
    const items = w.findAll('.waf-detail-hints li')
    expect(items.map((li) => li.get('.ant-tag').text())).toEqual(['crowdsecGuardStr.wafSuggestBan', 'crowdsecGuardStr.wafFalsePositive'])
    expect(items.map((li) => li.get('.waf-hint-help').text())).toEqual(['crowdsecGuardStr.wafSuggestBanHint', 'crowdsecGuardStr.wafFalsePositiveHint'])
    w.unmount()
  })

  it.each([
    ['suggestBan', 'ant-tag-warning'],
    ['falsePositive', 'ant-tag-purple'],
    ['alreadyBanned', 'ant-tag-blue'],
    ['noAction', 'ant-tag-success'],
    ['logged', null],
  ])('colours the %s hint', async (code, expected) => {
    const w = await mountExpanded([LFI], { hints: [code] }, { hintsKnown: true })
    const colour = w.get('.waf-detail-hints .ant-tag').classes().find((c) => /^ant-tag-(warning|purple|blue|success|error)$/.test(c))
    expect(colour ?? null).toBe(expected)
    w.unmount()
  })

  it.each([
    ['hints is missing', {}, { hintsKnown: true }],
    ['hintsKnown is missing', { hints: ['suggestBan'] }, {}],
    ['hintsKnown is false', { hints: [] }, { hintsKnown: false }],
  ])('shows the hints as unknown when expanded and %s', async (_, event, page) => {
    const w = await mountExpanded([LFI], event, page)
    expect(w.findAll('.waf-detail-rules li')).toHaveLength(1)
    expect(w.find('.waf-detail-hints').exists()).toBe(false)
    expect(w.findAll('.waf-detail > dt').map((dt) => dt.text())).toContain('需要處理嗎')
    expect(w.get('.waf-detail-hint-unknown').text()).toBe('無法判斷')
    w.unmount()
  })

  it('names the expand button with IP and minute', async () => {
    const w = await mountExpanded([LFI])
    const button = w.get('button.ant-table-row-expand-icon')
    expect(button.attributes('type')).toBe('button')
    expect(button.attributes('aria-expanded')).toBe('true')
    expect(button.attributes('aria-label')).toBe('收合 198.51.100.24 在 2026-12-29 14:52 的事件')
    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(button.attributes('aria-label')).toBe('展開 198.51.100.24 在 2026-12-29 14:52 的事件')
    w.unmount()
  })

  it('toggles the English original', async () => {
    const w = await mountExpanded([LFI])
    const original = w.get('details.waf-rule-original')
    const summary = original.get('summary')
    expect(summary.text()).toBe('crowdsecWafStr.originalEnglish')
    expect(summary.attributes('aria-label')).toBe('查看 CRS 930130 的英文原文')
    expect(original.get('dt').text()).toBe('crowdsecWafStr.originalMessage')
    expect(original.get('dd').text()).toBe('Restricted File Access Attempt')
    const open = () => (original.element as HTMLDetailsElement).open
    expect(open()).toBe(false)
    await summary.trigger('click')
    expect(open()).toBe(true)
    await summary.trigger('click')
    expect(open()).toBe(false)
    w.unmount()
  })
})

describe('WafEventsTab handling hints', () => {
  const PHPUNIT = { ruleName: 'crowdsecurity/vpatch-CVE-2017-9841', ruleSource: 'vpatch', category: 'vpatch', message: 'PHPUnit RCE' }
  const PRODUCT = { product: 'PHPUnit', cves: ['CVE-2017-9841'] }
  const HANDLING = '需要處理嗎'
  const RESULT = 'crowdsecGuardStr.wafAction'

  /** 每個 event 一筆事件，補上要測的欄位；page 補上回應的其他欄位 */
  async function mountPage(events: object[], page: object = {}) {
    const records = events.map((e, i) => ({ ...ev(String(i + 1), `198.51.100.${i + 1}`, 'TW'), ...e }))
    fetchWafEvents.mockResolvedValue({ records, count: records.length, ...page })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    return w
  }
  const codes = (w: VueWrapper, row: number) => cell(w, row, HANDLING).findAll('.waf-hint').map((h) => h.attributes('data-hint'))

  it('shows hints in API order', async () => {
    const hints = [['suggestBan', 'falsePositive'], ['falsePositive', 'alreadyBanned'], ['logged', 'alreadyBanned'], ['noAction']]
    const w = await mountPage(hints.map((h) => ({ hints: h })), { hintsKnown: true })
    const titles = w.findAll('thead th').map((th) => th.text())
    expect(titles.slice(titles.indexOf(RESULT))).toEqual([RESULT, HANDLING, 'crowdsecGuardStr.action'])
    expect(hints.map((_, i) => codes(w, i))).toEqual(hints)
    expect(cell(w, 0, HANDLING).findAll('.waf-hint').map((h) => h.text())).toEqual(['crowdsecGuardStr.wafSuggestBan', 'crowdsecGuardStr.wafFalsePositive'])
    expect(cell(w, 3, HANDLING).text()).toBe('已擋下，不用處理')
    // 只有「不用處理」用成功的綠色
    const success = w.findAll('.waf-hint').filter((h) => h.classes().includes('ant-tag-success'))
    expect(success.map((h) => h.attributes('data-hint'))).toEqual(['noAction'])
    expect(w.find('.waf-hint-unknown').exists()).toBe(false)
    w.unmount()
  })

  it('shows unknown for every row when hints are unknown', async () => {
    const w = await mountPage([{ hints: [] }, { hints: [], action: 'log' }, { hints: ['noAction'] }], { hintsKnown: false })
    expect([0, 1, 2].map((i) => cell(w, i, HANDLING).findAll('.waf-hint-unknown').map((x) => x.text()))).toEqual([['無法判斷'], ['無法判斷'], ['無法判斷']])
    expect(w.find('.waf-hint').exists()).toBe(false)
    expect([0, 1, 2].map((i) => cell(w, i, RESULT).text())).toEqual(['crowdsecGuardStr.wafActionBlock', 'crowdsecGuardStr.wafActionLog', 'crowdsecGuardStr.wafActionBlock'])
    w.unmount()
  })

  const PRODUCT_TEXT = 'crowdsecWafStr.plainTextWithProductCve(PHPUnit,CVE-2017-9841)'
  const GENERIC_TEXT = 'crowdsecWafStr.plainCatVpatchHelp'
  it.each([
    ['only hintsKnown is missing', { hints: ['noAction'] }, PRODUCT, {}, null, PRODUCT_TEXT],
    ['only hints is missing', {}, PRODUCT, { hintsKnown: true }, null, PRODUCT_TEXT],
    ['only product and cves are missing', { hints: ['suggestBan', 'falsePositive'] }, {}, { hintsKnown: true }, ['suggestBan', 'falsePositive'], GENERIC_TEXT],
    ['all of them are missing', {}, {}, {}, null, GENERIC_TEXT],
  ])('treats a missing hints field as unknown: %s', async (_, event, rule, page, expected, text) => {
    const w = await mountPage([{ ...event, rules: [{ ...PHPUNIT, ...rule }] }], page)
    await w.get('.ant-table-row-expand-icon').trigger('click')
    expect(codes(w, 0)).toEqual(expected ?? [])
    expect(cell(w, 0, HANDLING).findAll('.waf-hint-unknown').map((x) => x.text())).toEqual(expected ? [] : ['無法判斷'])
    expect(w.findAll('.waf-detail-hint-unknown')).toHaveLength(expected ? 0 : 1)
    expect(w.get('.waf-rule-text').text()).toBe(text)
    expect(w.text()).not.toContain('已擋下，不用處理')
    w.unmount()
  })

  it('shows a dash when the hints are known but empty', async () => {
    const w = await mountPage([{ hints: [] }], { hintsKnown: true })
    await w.get('.ant-table-row-expand-icon').trigger('click')
    expect(cell(w, 0, HANDLING).text()).toBe('—')
    expect(w.text()).not.toContain('無法判斷')
    w.unmount()
  })

  it('shows the blocklist notice once', async () => {
    const w = await mountPage(Array.from({ length: 20 }, () => ({ hints: ['noAction'] })), { hintsKnown: true, banStatusKnown: false })
    expect(w.findAll('tbody tr.ant-table-row')).toHaveLength(20)
    const notices = w.findAll('.waf-notice-ban-unknown')
    expect(notices.map((n) => n.text())).toEqual(['目前無法確認封鎖狀態'])
    expect(notices[0].attributes('role')).toBe('status')
    expect(notices[0].classes()).toContain('ant-alert-info')

    // 事件載入失敗後不留著上一次的封鎖狀態
    fetchWafEvents.mockRejectedValueOnce(new Error('lapi down'))
    await w.get('.waf-ip input').trigger('keydown.enter')
    await flushPromises()
    expect(w.find('.waf-notice-ban-unknown').exists()).toBe(false)
    w.unmount()
  })

  it.each([['true', { banStatusKnown: true }], ['missing', {}]])('shows no blocklist notice when banStatusKnown is %s', async (_, page) => {
    const w = await mountPage([{ hints: ['noAction'] }], { hintsKnown: true, ...page })
    expect(w.find('.waf-notice-ban-unknown').exists()).toBe(false)
    w.unmount()
  })
})

/** 自己決定何時回應的請求 */
function deferred<T>() {
  let resolve = (_: T) => {}
  let reject = (_: Error) => {}
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

describe('WafEventsTab load states', () => {
  const PAGE = { records: [ev('1', '198.51.100.1', 'TW')], count: 1 }
  const rowCount = (w: VueWrapper) => w.findAll('tbody tr.ant-table-row').length
  const announced = (w: VueWrapper) => w.get('.waf-live').text()

  async function mountTab(host: HTMLElement = document.body) {
    const w = mount(WafEventsTab, { attachTo: host })
    await flushPromises()
    return w
  }

  async function retry(w: VueWrapper) {
    await w.get('button.waf-retry').trigger('click')
    await flushPromises()
  }

  /** 換類別篩選；不等回應 */
  function chooseCategory(w: VueWrapper, category: string) {
    const select = w.findAllComponents({ name: 'ASelect' }).find((s) => s.classes().includes('waf-category'))
    select?.vm.$emit('update:value', category)
    select?.vm.$emit('change', category)
  }

  it('shows loading until events resolve', async () => {
    const sites = deferred<object[]>()
    const events = deferred<object>()
    fetchServers.mockReturnValueOnce(sites.promise)
    fetchWafEvents.mockReturnValueOnce(events.promise)
    const w = await mountTab()
    const text = () => w.find('.waf-loading [role="status"]')

    // 站台清單還沒回來、事件請求還沒送出時就要顯示，不能先閃過「沒有事件」
    expect(text().exists()).toBe(true)
    expect(w.find('.waf-table').exists()).toBe(false)
    sites.resolve([])
    await flushPromises()
    expect(w.get('.waf-loading').attributes('aria-busy')).toBe('true')
    expect(text().text()).toBe('正在載入 WAF 事件…')
    expect(w.find('.waf-table').exists()).toBe(false)
    expect(w.text()).not.toContain('沒有符合目前篩選條件的 WAF 事件')

    events.resolve(PAGE)
    await flushPromises()
    expect(w.find('.waf-loading').exists()).toBe(false)
    expect(w.find('.waf-table').exists()).toBe(true)
    expect(w.text()).not.toContain('正在載入 WAF 事件…')
    expect(rowCount(w)).toBe(1)
    expect(w.get('.waf-live').attributes('aria-live')).toBe('polite')
    expect(announced(w)).toBe('')
    w.unmount()
  })

  it('keeps the rows with a loading text while reloading', async () => {
    fetchWafEvents.mockResolvedValue(PAGE)
    const w = await mountTab()
    const events = deferred<object>()
    fetchWafEvents.mockReturnValueOnce(events.promise)
    chooseCategory(w, 'vpatch')
    await flushPromises()
    // ant 的轉圈延後一拍才切換
    await vi.waitFor(() => expect(w.get('.waf-table .ant-spin-text').text()).toBe('正在載入 WAF 事件…'))
    expect(rowCount(w)).toBe(1)

    events.resolve(PAGE)
    await vi.waitFor(() => expect(w.text()).not.toContain('正在載入 WAF 事件…'))
    expect(rowCount(w)).toBe(1)
    w.unmount()
  })

  it('shows the empty text', async () => {
    const w = await mountTab()
    expect(w.get('.ant-table-placeholder').text()).toBe('沒有符合目前篩選條件的 WAF 事件')
    w.unmount()
  })

  it('keeps the backend message in the error', async () => {
    fetchWafEvents.mockRejectedValueOnce(new Error('lapi down'))
    const w = await mountTab()
    expect(w.get('.waf-error').text()).toContain('lapi down')
    w.unmount()
  })

  it('retries with the same filters and announces recovery', async () => {
    fetchWafEvents.mockResolvedValue(PAGE)
    const w = await mountTab()
    const live = w.get('.waf-live').element
    fetchWafEvents.mockRejectedValueOnce(new Error('lapi down'))
    chooseCategory(w, 'crs-sqli')
    await flushPromises()
    expect(w.get('.waf-error .ant-alert-message').text()).toBe('無法載入 WAF 事件')
    expect(w.get('.waf-error .ant-alert-description').text()).toBe('lapi down')
    expect(w.get('button.waf-retry').attributes('type')).toBe('button')
    expect(w.get('button.waf-retry').text()).toBe('commonStr.wafRetry')
    expect(announced(w)).toBe('')

    fetchWafEvents.mockClear()
    await retry(w)
    expect(fetchWafEvents).toHaveBeenCalledTimes(1)
    expect(fetchWafEvents).toHaveBeenCalledWith(expect.objectContaining({ category: 'crs-sqli', page: 1 }))
    expect(w.find('.waf-error').exists()).toBe(false)
    expect(rowCount(w)).toBe(1)
    expect(announced(w)).toBe('WAF 事件已載入')
    // 宣布區要一直是同一個節點，讀屏才會念出變動
    expect(w.get('.waf-live').element).toBe(live)

    // 之後一般換篩選不再宣布
    chooseCategory(w, 'vpatch')
    await flushPromises()
    expect(announced(w)).toBe('')
    w.unmount()
  })

  it('does not announce when a filter change replaces the retry', async () => {
    fetchWafEvents.mockRejectedValueOnce(new Error('lapi down'))
    const w = await mountTab()
    const first = deferred<object>()
    fetchWafEvents.mockReturnValueOnce(first.promise).mockResolvedValueOnce(PAGE)
    await retry(w)
    chooseCategory(w, 'vpatch')
    await flushPromises()
    first.resolve({ records: [], count: 0 })
    await flushPromises()
    expect(rowCount(w)).toBe(1)
    expect(announced(w)).toBe('')
    w.unmount()
  })

  it.each([
    ['fails again', new Error('second'), true],
    ['finds the session expired', new SessionExpiredError(), false],
  ])('does not announce when the retry %s', async (_, failure, shown) => {
    fetchWafEvents.mockRejectedValueOnce(new Error('first')).mockRejectedValueOnce(failure)
    const w = await mountTab()
    await retry(w)
    expect(w.find('.waf-error').exists()).toBe(shown)
    expect(announced(w)).toBe('')
    w.unmount()
  })

  it.each([
    ['succeeds', () => fetchWafEvents.mockResolvedValueOnce(PAGE), false],
    ['fails again', () => fetchWafEvents.mockRejectedValueOnce(new Error('second')), true],
  ])('keeps keyboard focus in the tab panel when the retry %s', async (_, nextReply, failed) => {
    fetchWafEvents.mockRejectedValueOnce(new Error('first'))
    nextReply()
    // 頁面上分頁面板是可聚焦的外層；分頁自己可聚焦的話，會攔走 WafTargetDialog 還給面板的焦點
    const panel = document.body.appendChild(document.createElement('div'))
    panel.tabIndex = 0
    const w = await mountTab(panel)
    const button = w.get('button.waf-retry').element as HTMLButtonElement
    button.focus()
    expect(document.activeElement).toBe(button)
    await retry(w)
    expect(w.find('.waf-error').exists()).toBe(failed)
    expect(document.activeElement).toBe(panel)
    w.unmount()
    panel.remove()
  })

  it.each([['before', true], ['after', false]])('ignores an outdated failure arriving %s the latest reply', async (_, failsFirst) => {
    const w = await mountTab()
    const first = deferred<object>()
    const second = deferred<object>()
    fetchWafEvents.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    chooseCategory(w, 'vpatch')
    chooseCategory(w, 'crs-sqli')
    const replies = [() => first.reject(new Error('outdated')), () => second.resolve(PAGE)]
    for (const reply of failsFirst ? replies : replies.reverse()) {
      reply()
      await flushPromises()
      expect(w.find('.waf-error').exists()).toBe(false)
    }
    expect(rowCount(w)).toBe(1)
    w.unmount()
  })
})

describe('WafEventsTab ip actions', () => {
  const A = '198.51.100.1'
  const B = '198.51.100.2'
  const ENTRIES = ['waf-ban-selected', 'waf-allow-selected', 'waf-paste', 'waf-ban-ip', 'waf-allow-ip']

  // 視窗本身由 WafTargetDialog.test.ts 驗，這裡只看它收到什麼
  async function mountRows() {
    fetchWafEvents.mockResolvedValue({ records: [ev('1', A, 'TW'), ev('2', B, null), ev('3', A, 'TW')], count: 60 })
    const w = mount(WafEventsTab, { attachTo: document.body, global: { stubs: { WafTargetDialog: true } } })
    await flushPromises()
    return w
  }
  function button(w: VueWrapper, name: string, row = 0) {
    const found = w.findAll<HTMLButtonElement>(`button.${name}`)
    expect(found.length, name).toBeGreaterThan(row)
    return found[row]
  }
  function dialog(w: VueWrapper) {
    const found = w.findComponent(WafTargetDialog)
    expect(found.exists(), 'WafTargetDialog').toBe(true)
    return found.props()
  }
  const boxes = (w: VueWrapper) => w.findAll<HTMLInputElement>('tbody .ant-table-selection-column input')
  const checkedRows = (w: VueWrapper) => boxes(w).map((b) => b.element.checked)
  const disabledEntries = (w: VueWrapper) => ENTRIES.filter((name) => button(w, name).element.disabled)
  async function check(w: VueWrapper, ...rows: number[]) {
    expect(boxes(w)).toHaveLength(3)
    for (const row of rows) await boxes(w)[row].setValue(true)
  }

  it('row buttons open dialog with that ip', async () => {
    const w = await mountRows()
    const allow = button(w, 'waf-allow-ip', 1)
    await allow.trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'allow', targets: B })
    expect(dialog(w).trigger).toBe(allow.element)
    await button(w, 'waf-ban-ip', 0).trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'ban', targets: A })
    w.unmount()
  })

  it('batch dedupes selected ips', async () => {
    const w = await mountRows()
    // 勾選順序刻意與列的順序相反
    await check(w, 2, 1, 0)
    expect(w.find('.waf-selected-count').text()).toBe('crowdsecGuardStr.wafSelected|3')
    const ban = button(w, 'waf-ban-selected')
    await ban.trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'ban', targets: `${A}\n${B}` })
    expect(dialog(w).trigger).toBe(ban.element)
    await button(w, 'waf-allow-selected').trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'allow', targets: `${A}\n${B}` })
    w.unmount()
  })

  it('paste opens an empty block dialog without a selection', async () => {
    const w = await mountRows()
    expect(w.find('.waf-selected-count').exists()).toBe(false)
    expect(disabledEntries(w)).toEqual(['waf-ban-selected', 'waf-allow-selected'])
    await button(w, 'waf-paste').trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'ban', targets: '' })
    w.unmount()
  })

  // 每一頁都回同樣的列：要靠換頁或搜尋本身清空，不是因為那些列不見了
  async function expectCleared(w: VueWrapper, act: () => unknown) {
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual([])
    await act()
    await flushPromises()
    expect(checkedRows(w)).toEqual([false, false, false])
    expect(w.find('.waf-selected-count').exists()).toBe(false)
    expect(disabledEntries(w)).toEqual(['waf-ban-selected', 'waf-allow-selected'])
    w.unmount()
  }

  it('clearsSelectionOnPageChange', async () => {
    const w = await mountRows()
    await expectCleared(w, () => w.find('.ant-pagination-item-2').trigger('click'))
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
  })

  it('clears selection on search', async () => {
    const w = await mountRows()
    await expectCleared(w, () => w.find('.waf-ip input').trigger('keydown.enter'))
    expect(fetchWafEvents).toHaveBeenCalledTimes(2)
  })

  it('drops selected events that are gone after a reload', async () => {
    const w = await mountRows()
    await check(w, 0, 1)
    fetchWafEvents.mockResolvedValue({ records: [ev('4', '198.51.100.4', null), ev('2', B, null)], count: 60 })
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    expect(checkedRows(w)).toEqual([false, true])
    expect(w.find('.waf-selected-count').text()).toBe('crowdsecGuardStr.wafSelectedOne')
    await button(w, 'waf-ban-selected').trigger('click')
    expect(dialog(w).targets).toBe(B)
    w.unmount()
  })

  it('reloads the events after targets are applied', async () => {
    const w = await mountRows()
    await w.find('.waf-ip input').setValue('198.51')
    await w.find('.waf-ip input').trigger('keydown.enter')
    await flushPromises()
    await w.find('.ant-pagination-item-2').trigger('click')
    await flushPromises()
    await check(w, 0)
    const calls = fetchWafEvents.mock.calls.length

    w.findComponent(WafTargetDialog).vm.$emit('applied')
    await flushPromises()

    expect(fetchWafEvents).toHaveBeenCalledTimes(calls + 1)
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ ip: '198.51', page: 2 }))
    expect(checkedRows(w)).toEqual([true, false, false])
    w.unmount()
  })

  it('names the checkboxes and keeps the three header states', async () => {
    const w = await mountRows()
    await check(w)
    const all = w.find<HTMLInputElement>('thead .ant-table-selection-column input')
    const partial = () => w.find('thead .ant-checkbox-indeterminate').exists()
    expect(boxes(w)[1].attributes('aria-label')).toBe(`crowdsecGuardStr.wafSelectEvent|${B}|${formatMinute(1)}`)
    expect([all.element.checked, partial()]).toEqual([false, false])
    await check(w, 1)
    expect([all.element.checked, partial()]).toEqual([false, true])
    await all.setValue(true)
    expect(checkedRows(w)).toEqual([true, true, true])
    expect([all.element.checked, partial()]).toEqual([true, false])
    expect(all.attributes('aria-label')).toBe('crowdsecGuardStr.wafSelectPage')
    w.unmount()
  })

  it('disables five entries when not configured', async () => {
    fetchWafStatus.mockResolvedValue({ ...okStatus, configured: false })
    const w = await mountRows()
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual(ENTRIES)
    expect(w.find('.waf-actions-unavailable').text()).toBe('crowdsecGuardStr.wafActionsUnavailable')
    w.unmount()
  })

  it('disables five entries when status reload fails', async () => {
    const w = await mountRows()
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual([])
    expect(w.find('.waf-actions-unavailable').exists()).toBe(false)
    fetchWafStatus.mockRejectedValueOnce(new Error('st'))
    await w.find('.waf-retention-save').trigger('click')
    await flushPromises()
    expect(disabledEntries(w)).toEqual(ENTRIES)
    expect(w.find('.waf-actions-unavailable').text()).toBe('crowdsecGuardStr.wafActionsUnavailable')
    expect(notifyError).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('ignores an older status failure that arrives late', async () => {
    let failOlder!: (err: Error) => void
    fetchWafStatus.mockReturnValueOnce(new Promise((_, reject) => { failOlder = reject }))
    const w = await mountRows()
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual([])
    failOlder(new Error('st'))
    await flushPromises()
    expect(disabledEntries(w)).toEqual([])
    expect(notifyError).not.toHaveBeenCalled()
    w.unmount()
  })

  it('ignores an older status success that arrives late', async () => {
    let finishOlder!: (value: typeof okStatus) => void
    fetchWafStatus
      .mockReturnValueOnce(new Promise((resolve) => { finishOlder = resolve }))
      .mockRejectedValueOnce(new Error('st'))
    const w = await mountRows()
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual(ENTRIES)
    finishOlder(okStatus)
    await flushPromises()
    expect(disabledEntries(w)).toEqual(ENTRIES)
    expect(w.find('.waf-actions-unavailable').exists()).toBe(true)
    w.unmount()
  })

  it('drops the selection when a reload fails', async () => {
    const w = await mountRows()
    await check(w, 0, 1)
    expect(w.find('.waf-selected-count').exists()).toBe(true)
    expect(button(w, 'waf-ban-selected').element.disabled).toBe(false)
    expect(button(w, 'waf-allow-selected').element.disabled).toBe(false)
    fetchWafEvents.mockRejectedValueOnce(new Error('lapi'))
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    expect(w.find('.waf-error').exists()).toBe(true)
    expect(w.find('.waf-selected-count').exists()).toBe(false)
    expect(button(w, 'waf-ban-selected').element.disabled).toBe(true)
    expect(button(w, 'waf-allow-selected').element.disabled).toBe(true)
    // 貼上仍可用：批次停用是因為沒有選取，不是狀態不可用
    expect(button(w, 'waf-paste').element.disabled).toBe(false)
    w.unmount()
  })

  it('waits for the first status without a warning', async () => {
    fetchWafStatus.mockReturnValue(new Promise(() => {}))
    const w = await mountRows()
    await check(w, 0)
    expect(disabledEntries(w)).toEqual(ENTRIES)
    expect(w.find('.waf-actions-unavailable').exists()).toBe(false)
    w.unmount()
  })
})
