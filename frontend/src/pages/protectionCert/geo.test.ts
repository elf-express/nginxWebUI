import { afterEach, expect, it, vi } from 'vitest'
import { countryLabeler, countryMatches, filterContinents, parseCodes } from './geo'
import type { Continent } from './types'

const tw = { code: 'TW', nameZh: '台灣', nameEn: 'Taiwan' }
const jp = { code: 'JP', nameZh: '日本', nameEn: 'Japan' }
const fr = { code: 'FR', nameZh: '法國', nameEn: 'France' }
const list = (): Continent[] => [
  { key: 'asia', countries: [tw, jp] },
  { key: 'europe', countries: [fr] },
]

afterEach(() => vi.restoreAllMocks())

it('countryLabeler uses Intl label', () => {
  expect(countryLabeler('en_US')(tw)).toBe('TW Taiwan')
  expect(countryLabeler('zh_TW')(tw)).toBe('TW 台灣')
})

it('countryLabeler falls back to names when dash', () => {
  vi.spyOn(Intl.DisplayNames, 'supportedLocalesOf').mockReturnValue([])
  const odd = { code: 'X1', nameZh: '某地', nameEn: 'Somewhere' }
  expect(countryLabeler('en_US')(odd)).toBe('X1 Somewhere')
  expect(countryLabeler('zh')(odd)).toBe('X1 某地')
  expect(countryLabeler('zh_TW')(odd)).toBe('X1 某地')
  expect(countryLabeler('en_US')(tw)).toBe('TW Taiwan')
  expect(countryLabeler('zh_TW')(tw)).toBe('TW 台灣')
})

it('countryMatches code nameZh nameEn label ignoring case', () => {
  expect(countryMatches(jp, 'JP Japon', 'jp')).toBe(true)
  expect(countryMatches(jp, 'JP Japon', '日本')).toBe(true)
  expect(countryMatches(jp, 'JP Japon', 'JAPAN')).toBe(true)
  expect(countryMatches(jp, 'JP Japon', 'japo')).toBe(true)
  expect(countryMatches(jp, 'JP Japon', 'apa')).toBe(true)
  expect(countryMatches(jp, 'JP Japon', 'korea')).toBe(false)
})

it('filterContinents hides empty continents', () => {
  const labelOf = (c: { code: string; nameEn: string }) => `${c.code} ${c.nameEn}`
  const result = filterContinents(list(), labelOf, 'japan')
  expect(result.map((c) => c.key)).toEqual(['asia'])
  expect(result[0].countries.map((c) => c.code)).toEqual(['JP'])
  expect(filterContinents(list(), labelOf, ' FR ').map((c) => c.key)).toEqual(['europe'])
  expect(filterContinents(list(), labelOf, 'zzz')).toEqual([])
})

it('blank keyword returns all', () => {
  const all = list()
  expect(filterContinents(all, () => '', '')).toBe(all)
  expect(filterContinents(all, () => '', '   ')).toBe(all)
})

it('parseCodes trims dedups and skips blanks', () => {
  expect(parseCodes(' TW, JP,,TW , ,US')).toEqual(['TW', 'JP', 'US'])
  expect(parseCodes('')).toEqual([])
  expect(parseCodes(null)).toEqual([])
  expect(parseCodes(undefined)).toEqual([])
})
