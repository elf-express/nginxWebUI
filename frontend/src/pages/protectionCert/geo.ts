import { createCountryLabel } from '../../shared/country'
import type { Continent, Country } from './types'

const DASH = '—'

/** 國名依介面語言（Intl）；查不到時 en_US 用英文名，其他語言用中文名 */
export function countryLabeler(lang: string): (c: Country) => string {
  const label = createCountryLabel(lang)
  return (c) => {
    const text = label(c.code)
    if (text !== DASH) return text
    return `${c.code} ${lang === 'en_US' ? c.nameEn : c.nameZh}`
  }
}

export function countryMatches(c: Country, label: string, keyword: string): boolean {
  const needle = keyword.toLowerCase()
  return [c.code, c.nameZh, c.nameEn, label].some((text) => text.toLowerCase().includes(needle))
}

/** 關鍵字去空白後為空就原樣回傳；否則只留有符合國家的大洲（大洲內也只留符合的國家） */
export function filterContinents(list: Continent[], labelOf: (c: Country) => string, keyword: string): Continent[] {
  const needle = keyword.trim()
  if (needle === '') return list
  const result: Continent[] = []
  for (const continent of list) {
    const countries = continent.countries.filter((c) => countryMatches(c, labelOf(c), needle))
    if (countries.length) result.push({ key: continent.key, countries })
  }
  return result
}

export function parseCodes(countries: string | null | undefined): string[] {
  const codes: string[] = []
  for (const part of (countries ?? '').split(',')) {
    const code = part.trim()
    if (code && !codes.includes(code)) codes.push(code)
  }
  return codes
}
