import { describe, expect, it } from 'vitest'
import { formatCves, plainCategory, plainCategoryKey, plainRule, productOf } from './wafPlain'

const tr = (k: string, ...a: (string | number)[]) => (a.length ? `${k}(${a.join(',')})` : k)

/** 和 WafCategories.ALL 相同的 13 類與順序 */
const CATEGORIES = [
  ['vpatch', 'crowdsecWafStr.plainCatVpatch'],
  ['crs-scanner', 'crowdsecWafStr.plainCatCrsScanner'],
  ['crs-protocol', 'crowdsecWafStr.plainCatCrsProtocol'],
  ['crs-lfi', 'crowdsecWafStr.plainCatCrsLfi'],
  ['crs-rfi', 'crowdsecWafStr.plainCatCrsRfi'],
  ['crs-rce', 'crowdsecWafStr.plainCatCrsRce'],
  ['crs-php', 'crowdsecWafStr.plainCatCrsPhp'],
  ['crs-generic', 'crowdsecWafStr.plainCatCrsGeneric'],
  ['crs-xss', 'crowdsecWafStr.plainCatCrsXss'],
  ['crs-sqli', 'crowdsecWafStr.plainCatCrsSqli'],
  ['crs-session', 'crowdsecWafStr.plainCatCrsSession'],
  ['crs-java', 'crowdsecWafStr.plainCatCrsJava'],
  ['crs-other', 'crowdsecWafStr.plainCatCrsOther'],
]
const UNKNOWN = ['crs-x', '', 'crs-', 'CRS-SQLI', 'constructor']

const crs = (category: string) => ({ id: '942100', source: 'crs', category, product: null, cves: [] })

describe('wafPlain', () => {
  it.each(CATEGORIES)('maps every category code to its plain key: %s', (code, key) => {
    expect(plainCategoryKey(code)).toBe(key)
    expect(plainCategory(code, tr)).toEqual({ name: key, help: `${key}Help` })
  })

  it('builds a CRS title and sentence', () => {
    expect(plainRule(crs('crs-sqli'), tr, 'en_US')).toEqual({
      title: 'crowdsecWafStr.plainFamilyTitle(crowdsecWafStr.plainCatCrsSqli,942100)',
      text: 'crowdsecWafStr.plainCatCrsSqliRule',
    })
  })

  it.each([
    ['product and CVE', 'vpatch:PHPUnit', 'PHPUnit', ['CVE-2017-9841'], 'plainTitleWithProduct(PHPUnit)', 'plainTextWithProductCve(PHPUnit,CVE-2017-9841)'],
    ['product only', 'vpatch:PHPUnit', 'PHPUnit', [], 'plainTitleWithProduct(PHPUnit)', 'plainTextWithProduct(PHPUnit)'],
    ['CVE only', 'vpatch:_other', null, ['CVE-2017-9841'], 'plainCatVpatch', 'plainTextWithCve(CVE-2017-9841)'],
    ['neither', 'vpatch:_other', null, [], 'plainCatVpatch', 'plainCatVpatchHelp'],
    ['event category code', 'vpatch', null, [], 'plainCatVpatch', 'plainCatVpatchHelp'],
  ])('uses four vpatch sentences: %s', (_name, category, product, cves, title, text) => {
    const rule = { id: 'crowdsecurity/vpatch-CVE-2017-9841', source: 'vpatch', category, product, cves }

    expect(plainRule(rule, tr, 'en_US')).toEqual({ title: `crowdsecWafStr.${title}`, text: `crowdsecWafStr.${text}` })
  })

  it.each(UNKNOWN)('falls back for an unknown category: "%s"', (code) => {
    expect(plainCategoryKey(code)).toBeNull()
    expect(plainCategory(code, tr)).toBeNull()
    expect(plainRule(crs(code), tr, 'en_US')).toEqual({
      title: 'crowdsecWafStr.plainUnknownTitle(942100)',
      text: 'crowdsecWafStr.plainUnknown',
    })
  })

  it.each([' - RCE', '   ', '    - RCE', '', 'PHPUnit RCE', null, undefined])(
    'treats a label starting with the separator as no product: "%s"',
    (label) => {
      expect(productOf(label)).toBeNull()
    },
  )

  it.each([
    ['PHPUnit - RCE', 'PHPUnit'],
    ['  Atlassian Confluence  - RCE - OGNL', 'Atlassian Confluence'],
  ])('takes the trimmed text before the first separator as the product: "%s"', (label, product) => {
    expect(productOf(label)).toBe(product)
  })

  it.each([
    ['en_US', 'A, B, and C'],
    ['zh_TW', 'A、B和C'],
    ['zh', 'A、B和C'],
    ['', 'A、B和C'],
  ])('lists several CVEs with the page locale: "%s"', (lang, text) => {
    expect(formatCves(['A', 'B', 'C'], lang)).toBe(text)
  })

  it('lists a repeated CVE once', () => {
    expect(formatCves(['A', 'B', 'A', 'C'], 'en_US')).toBe('A, B, and C')
  })

  it('puts the CVE list into the vpatch sentence', () => {
    const rule = { id: 'x', source: 'vpatch', category: 'vpatch:_other', product: null, cves: ['A', 'B', 'C'] }

    expect(plainRule(rule, tr, 'en_US').text).toBe('crowdsecWafStr.plainTextWithCve(A, B, and C)')
  })
})
