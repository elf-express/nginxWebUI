import { expect, it } from 'vitest'
import {
  addIps, ipStats, isValidIp, joinIps, normalizeFetchTime, pasteNeedsSplit, splitStored, splitText, splitTyped, tagsFromStored,
} from './ipTags'

it('isValidIp all and ipv4 bounds', () => {
  for (const ip of ['all', ' all ', '255.255.255.255', '1.2.3.4/0', '1.2.3.4/32', ' 1.2.3.4 ']) expect(isValidIp(ip), ip).toBe(true)
  for (const ip of ['256.1.1.1', '1.1.1.256', '1.2.3.4/33', '1.2.3', 'ALL', 'abc', '']) expect(isValidIp(ip), ip).toBe(false)
})

it('isValidIp loose ipv6 and single colon', () => {
  // ':' 也算有效是舊頁的寬鬆判斷（D-DA08），照搬不修
  for (const ip of ['::1', '2001:db8::/32', ':', 'fe80::1']) expect(isValidIp(ip), ip).toBe(true)
  for (const ip of ['2001:xyz::', '12345::1', '::1/1234']) expect(isValidIp(ip), ip).toBe(false)
})

it('splitTyped mixed separators', () => {
  expect(splitTyped('2.2.2.2,3.3.3.3;4.4.4.4')).toEqual(['2.2.2.2', '3.3.3.3', '4.4.4.4'])
  expect(splitTyped('1.1.1.1,')).toEqual(['1.1.1.1'])
  expect(splitTyped(' 1.1.1.1  ::1 ')).toEqual(['1.1.1.1', '::1'])
  expect(splitTyped('  ')).toEqual([])
})

it('splitText newline comma semicolon space', () => {
  expect(splitText('1.1.1.1\n2.2.2.2\r\n3.3.3.3,4.4.4.4;5.5.5.5 6.6.6.6\n')).toEqual([
    '1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4', '5.5.5.5', '6.6.6.6',
  ])
  expect(splitText(' \n ')).toEqual([])
})

it('splitStored handles CRLF from legacy saves', () => {
  expect(splitStored('1.1.1.1\r\n2.2.2.2\r\n')).toEqual(['1.1.1.1', '2.2.2.2'])
  expect(splitStored(null)).toEqual([])
  expect(splitStored('')).toEqual([])
  expect(tagsFromStored('1.1.1.1\r\nbad\r\n1.1.1.1')).toEqual([
    { ip: '1.1.1.1', valid: true }, { ip: 'bad', valid: false }, { ip: '1.1.1.1', valid: true },
  ])
})

it('pasteNeedsSplit only newline comma space', () => {
  for (const value of ['a\nb', 'a,b', 'a b']) expect(pasteNeedsSplit(value), value).toBe(true)
  for (const value of ['a;b', 'a', '']) expect(pasteNeedsSplit(value), value).toBe(false)
})

it('addIps skips duplicates and reports first index', () => {
  const tags = tagsFromStored('1.1.1.1\n2.2.2.2\n3.3.3.3')
  const before = structuredClone(tags)
  const result = addIps(tags, ['4.4.4.4', '3.3.3.3', '1.1.1.1', 'bad', '4.4.4.4'])
  expect(result).toEqual({
    tags: [...before, { ip: '4.4.4.4', valid: true }, { ip: 'bad', valid: false }], added: 2, duplicateIndex: 2,
  })
  expect(tags).toEqual(before)
  expect(result.tags).not.toBe(tags)
  expect(joinIps(result.tags)).toBe('1.1.1.1\n2.2.2.2\n3.3.3.3\n4.4.4.4\nbad')
  expect(addIps([], ['a', 'a'])).toEqual({ tags: [{ ip: 'a', valid: false }], added: 1, duplicateIndex: 0 })
  expect(addIps(tags, ['9.9.9.9']).duplicateIndex).toBeNull()
})

it('ipStats total invalid matched', () => {
  const tags = tagsFromStored('1.1.1.1\n2.2.2.2\n3.3.3.3\n4.4.4.4\n999.1.1.1')
  expect(ipStats(tags, '2.2')).toEqual({ total: 5, invalid: 1, matched: 1 })
  expect(ipStats(tags, '')).toEqual({ total: 5, invalid: 1, matched: null })
  expect(ipStats(tagsFromStored('2001:DB8::1'), 'db8')).toEqual({ total: 1, invalid: 0, matched: 1 })
})

it('normalizeFetchTime pads and rejects', () => {
  expect(normalizeFetchTime('3:00')).toBe('03:00')
  expect(normalizeFetchTime(' 3:00 ')).toBe('03:00')
  expect(normalizeFetchTime('23:59')).toBe('23:59')
  expect(normalizeFetchTime('')).toBe('')
  expect(normalizeFetchTime('  ')).toBe('')
  for (const raw of ['24:00', '25:00', '3:5', '3：00', '3:60', 'x']) expect(normalizeFetchTime(raw), raw).toBeNull()
})
