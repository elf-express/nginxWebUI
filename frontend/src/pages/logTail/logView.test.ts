import { describe, expect, it } from 'vitest'
import { formatLogTime, formatSize, ipWithCountry, layoutFor } from './logView'

describe('formatSize', () => {
  it.each([
    ['18', '18 B'],
    ['0', '0 B'],
    ['-', '-'],
    ['', ''],
  ])('formatSize adds the unit to numbers only: "%s" -> "%s"', (size, shown) => {
    expect(formatSize(size, 'B')).toBe(shown)
  })
})

describe('layoutFor', () => {
  it.each([
    ['access', 900, 'table'],
    ['access', 899, 'cards'],
    ['error', 700, 'table'],
    ['error', 699, 'cards'],
  ] as const)('layoutFor switches at 900 for access and 700 for error: %s %i -> %s', (role, width, layout) => {
    expect(layoutFor(role, width)).toBe(layout)
  })
})

describe('formatLogTime', () => {
  it('formatLogTimeCutsErrorTimeToMinute', () => {
    expect(formatLogTime('2026/12/27 10:52:16')).toBe('2026-12-27 10:52')
  })

  it.each([
    ['27/Dec/2026:16:07:56 +0800', '2026-12-27 16:07'],
    ['01/Jan/2027:00:00:59 -0500', '2027-01-01 00:00'],
  ])('formatLogTimeConvertsAccessTime: %s', (time, shown) => {
    expect(formatLogTime(time)).toBe(shown)
  })

  it.each(['2026-12-27T16:07:56+08:00', '', '32/Foo/2026:16:07:56 +0800'])(
    'unknownTimeShapeStaysAsIs: "%s"',
    (time) => {
      expect(formatLogTime(time)).toBe(time)
    },
  )
})

describe('ipWithCountry', () => {
  const label = () => 'TW 台灣'

  it('ipWithCountryAppendsLabel', () => {
    expect(ipWithCountry('203.0.113.7', 'TW', label)).toBe('203.0.113.7 TW 台灣')
  })

  it.each([
    ['-', label],
    ['', label],
    ['TWN', label],
    ['TW', () => '\u2014'],
  ])('ipWithoutCountryShowsIpOnly: "%s"', (country, lookup) => {
    expect(ipWithCountry('203.0.113.7', country, lookup)).toBe('203.0.113.7')
  })
})
