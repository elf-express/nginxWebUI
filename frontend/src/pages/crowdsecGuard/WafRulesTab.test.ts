import { flushPromises, mount } from '@vue/test-utils'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WafCategory, WafRule, WafRules } from './api'

vi.mock('../../shared/i18n', () => ({
  t: (k: string, ...a: (string | number)[]) => (a.length ? `${k}(${a.join(',')})` : k),
  getLang: () => 'zh_TW',
}))

const { applyWaf, fetchServers, fetchWafApplyStatus, fetchWafRules, notifyError } = vi.hoisted(() => ({
  applyWaf: vi.fn(),
  fetchServers: vi.fn(),
  fetchWafApplyStatus: vi.fn(),
  fetchWafRules: vi.fn(),
  notifyError: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError }))
vi.mock('./api', () => ({ applyWaf, fetchServers, fetchWafApplyStatus, fetchWafRules }))

import WafRulesTab from './WafRulesTab.vue'

const PHPUNIT = 'crowdsecurity/vpatch-CVE-2017-9841'
const NO_ORIGINAL = 'crowdsecurity/vpatch-no-original'

// hits 預設 1：沒開「顯示全部」也會列出
const rule = (p: Partial<WafRule>): WafRule => ({
  key: '942100', source: 'crs', category: 'crs-sqli', label: '', description: '', cves: [], hits: 1,
  action: 'count', setting: null, excludedServerIds: [], ...p,
})
const cat = (key: string, source: WafCategory['source']): WafCategory => ({
  key, source, ruleCount: 1, hits: 1, action: source === 'crs' ? 'count' : 'block', setting: null, excludedServerIds: [],
})
const DATA: WafRules = {
  available: true,
  rules: [
    rule({ label: 'SQL Injection Attack Detected via libinjection' }),
    rule({ key: '942200', label: '  ', description: 'Only a description' }),
    rule({ key: '999900', category: 'crs-x', label: 'Unknown family' }),
    rule({ key: PHPUNIT, source: 'vpatch', category: 'vpatch:PHPUnit', label: 'PHPUnit - RCE', description: 'PHPUnit RCE', cves: ['CVE-2017-9841'] }),
    rule({ key: NO_ORIGINAL, source: 'vpatch', category: 'vpatch:_other' }),
  ],
  categories: [cat('vpatch:PHPUnit', 'vpatch'), cat('vpatch:_other', 'vpatch'), cat('crs-sqli', 'crs'), cat('crs-x', 'crs')],
  skippedNames: {},
  last: { state: 'none' },
  inSync: true,
}

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
  // ant Table 會查虛擬元素的樣式，jsdom 沒實作並印警告；只查元素本身
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => real(el))
})

beforeEach(() => {
  vi.clearAllMocks()
  fetchWafRules.mockResolvedValue(DATA)
  fetchServers.mockResolvedValue([{ id: 's1', name: 'site1' }])
})

async function mountTab() {
  const w = mount(WafRulesTab, { props: { focus: '', focusSeq: 0 }, attachTo: document.body })
  await flushPromises()
  return w
}
type Wrapper = Awaited<ReturnType<typeof mountTab>>

const row = (w: Wrapper, key: string) => w.get(`tr.ant-table-row[data-row-key="${key}"]`)

/** 展開類別後取得規則欄 */
async function ruleCell(w: Wrapper, category: string, key: string) {
  const icon = row(w, category).get('.ant-table-row-expand-icon')
  if (icon.attributes('aria-expanded') !== 'true') {
    await icon.trigger('click')
    await flushPromises()
  }
  return row(w, key).get('td')
}

describe('WafRulesTab plain language', () => {
  it('shows plain names and help for categories', async () => {
    const w = await mountTab()
    const cell = (key: string) => row(w, key).findAll('td')[1]

    expect(cell('crs-sqli').get('.waf-cat-name').text()).toBe('crowdsecWafStr.plainCatCrsSqli')
    expect(cell('crs-sqli').get('.waf-cat-help').text()).toBe('crowdsecWafStr.plainCatCrsSqliHelp')
    expect(cell('vpatch:PHPUnit').get('.waf-cat-name').text()).toBe('PHPUnit')
    expect(cell('vpatch:PHPUnit').get('.waf-cat-help').text()).toBe('crowdsecWafStr.plainCatVpatchHelp')
    expect(cell('vpatch:_other').get('.waf-cat-name').text()).toBe('crowdsecWafStr.catOther')
    expect(cell('vpatch:_other').get('.waf-cat-help').text()).toBe('crowdsecWafStr.plainCatVpatchHelp')
    w.unmount()
  })

  it('names an unknown category as other, without help', async () => {
    const w = await mountTab()

    expect(row(w, 'crs-x').get('.waf-cat-name').text()).toBe('crowdsecWafStr.catOther')
    expect(row(w, 'crs-x').find('.waf-cat-help').exists()).toBe(false)
    const cell = await ruleCell(w, 'crs-x', '999900')
    expect(cell.get('.waf-rule-title').text()).toBe('crowdsecWafStr.plainUnknownTitle(999900)')
    expect(cell.get('.waf-rule-text').text()).toBe('crowdsecWafStr.plainUnknown')
    w.unmount()
  })

  it.each([
    ['crs-sqli', '942100', 'plainFamilyTitle(crowdsecWafStr.plainCatCrsSqli,942100)', 'plainCatCrsSqliRule'],
    ['vpatch:PHPUnit', PHPUNIT, 'plainTitleWithProduct(PHPUnit)', 'plainTextWithProductCve(PHPUnit,CVE-2017-9841)'],
    ['vpatch:_other', NO_ORIGINAL, 'plainCatVpatch', 'plainCatVpatchHelp'],
  ])('shows plain title and sentence for rules: %s', async (category, key, title, text) => {
    const w = await mountTab()
    const cell = await ruleCell(w, category, key)

    expect(cell.get('.waf-rule-title').text()).toBe(`crowdsecWafStr.${title}`)
    expect(cell.get('.waf-rule-text').text()).toBe(`crowdsecWafStr.${text}`)
    w.unmount()
  })

  it('keeps rule id and CVE tags', async () => {
    const w = await mountTab()
    const cell = await ruleCell(w, 'vpatch:PHPUnit', PHPUNIT)

    expect(cell.get('.waf-rule-key').text()).toBe(PHPUNIT)
    expect(cell.findAll('.waf-cve').map((c) => c.text())).toEqual(['CVE-2017-9841'])
    const order = ['waf-rule-key', 'waf-rule-title', 'waf-rule-text', 'waf-cve', 'waf-rule-original']
    expect([...cell.element.children].map((e) => order.find((c) => e.classList.contains(c))).filter(Boolean)).toEqual(order)
    expect((await ruleCell(w, 'crs-sqli', '942100')).find('.waf-cve').exists()).toBe(false)
    w.unmount()
  })

  it.each([
    ['crs-sqli', '942100', ['originalName'], ['SQL Injection Attack Detected via libinjection']],
    ['crs-sqli', '942200', ['originalDescription'], ['Only a description']],
    ['vpatch:PHPUnit', PHPUNIT, ['originalName', 'originalDescription'], ['PHPUnit - RCE', 'PHPUnit RCE']],
  ])('shows only non-empty original fields: %s %s', async (category, key, names, values) => {
    const w = await mountTab()
    const original = (await ruleCell(w, category, key)).get('details.waf-rule-original')

    expect(original.attributes('open')).toBeUndefined()
    expect(original.get('summary').text()).toBe('crowdsecWafStr.originalEnglish')
    expect(original.get('summary').attributes('aria-label')).toBe(`crowdsecWafStr.originalEnglishRule(${key})`)
    expect(original.findAll('dt').map((d) => d.text())).toEqual(names.map((n) => `crowdsecWafStr.${n}`))
    expect(original.findAll('dd').map((d) => d.text())).toEqual(values)
    expect(original.text()).not.toContain('crowdsecWafStr.originalMissing')
    w.unmount()
  })

  it('says the original is missing when label and description are both empty', async () => {
    const w = await mountTab()
    const original = (await ruleCell(w, 'vpatch:_other', NO_ORIGINAL)).get('details.waf-rule-original')

    expect(original.find('dl').exists()).toBe(false)
    expect(original.text()).toContain('crowdsecWafStr.originalMissing')
    w.unmount()
  })
})
