import type { Translate } from './view'

/** 和後端 WafCategories.ALL 相同的 13 類 */
const CATEGORY_CODES = [
  'vpatch', 'crs-scanner', 'crs-protocol', 'crs-lfi', 'crs-rfi', 'crs-rce', 'crs-php',
  'crs-generic', 'crs-xss', 'crs-sqli', 'crs-session', 'crs-java', 'crs-other',
]

export interface PlainRuleInput {
  id: string
  source: string
  category: string
  product: string | null
  cves: string[]
}

/** 類別代碼的白話名稱 key（crs-sqli → crowdsecWafStr.plainCatCrsSqli）；不在 13 類內回 null */
export function plainCategoryKey(code: string): string | null {
  if (!CATEGORY_CODES.includes(code)) {
    return null
  }
  const suffix = code.split('-').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('')
  return `crowdsecWafStr.plainCat${suffix}`
}

/** 同後端 WafRuleCatalog.vpatchCategory，取 vpatch label 中「 - 」之前的文字並 trim；沒有產品回 null。
 *  trim 後為空也算沒有產品，這點和後端不同（後端會得到空產品） */
export function productOf(label: string | null | undefined): string | null {
  const i = label ? label.indexOf(' - ') : -1
  return label && i > 0 ? label.slice(0, i).trim() || null : null
}

/** 依頁面語系組成 CVE 清單，重複的只列一次；語系還沒載入（空字串）時用簡中，同 antLocaleOf */
export function formatCves(cves: string[], lang: string): string {
  return new Intl.ListFormat(lang.replace('_', '-') || 'zh', { type: 'conjunction' }).format(new Set(cves))
}

function plainVpatchText(product: string | null, cves: string[], tr: Translate, lang: string): string {
  if (cves.length === 0) {
    return product ? tr('crowdsecWafStr.plainTextWithProduct', product) : tr('crowdsecWafStr.plainCatVpatchHelp')
  }
  const list = formatCves(cves, lang)
  return product ? tr('crowdsecWafStr.plainTextWithProductCve', product, list) : tr('crowdsecWafStr.plainTextWithCve', list)
}

/** 一條規則的白話名稱與一句說明；vpatch 不看 category（規則分頁是 vpatch:<產品>，事件是 vpatch） */
export function plainRule(r: PlainRuleInput, tr: Translate, lang: string): { title: string; text: string } {
  if (r.source === 'vpatch') {
    return {
      title: r.product ? tr('crowdsecWafStr.plainTitleWithProduct', r.product) : tr('crowdsecWafStr.plainCatVpatch'),
      text: plainVpatchText(r.product, r.cves, tr, lang),
    }
  }
  const key = plainCategoryKey(r.category)
  if (!key) {
    return { title: tr('crowdsecWafStr.plainUnknownTitle', r.id), text: tr('crowdsecWafStr.plainUnknown') }
  }
  return { title: tr('crowdsecWafStr.plainFamilyTitle', tr(key), r.id), text: tr(`${key}Rule`) }
}

/** 類別的白話名稱與解釋；不在 13 類內回 null */
export function plainCategory(code: string, tr: Translate): { name: string; help: string } | null {
  const key = plainCategoryKey(code)
  return key ? { name: tr(key), help: tr(`${key}Help`) } : null
}
