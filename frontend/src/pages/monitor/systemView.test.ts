import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setMessages, t } from '../../shared/i18n'
import { cpuDetail, diskLabel, memDetail, ratioValue } from './systemView'

beforeEach(() => {
  setMessages({
    'monitorStr.coreCount': 'Core count',
    'monitorStr.threadCount': 'Thread count',
    'monitorStr.used': 'Used',
    'monitorStr.total': 'Total',
  })
})
afterEach(() => setMessages({}))

describe('ratioValue', () => {
  it('drops the percent sign of the load response', () => {
    expect(ratioValue('12.34%')).toBe(12.34)
    expect(ratioValue('0.50%')).toBe(0.5)
    expect(ratioValue('100.00%')).toBe(100)
  })

  it('accepts the numeric disk percent as is', () => {
    expect(ratioValue(42.5)).toBe(42.5)
    expect(ratioValue(0)).toBe(0)
  })

  it('clamps to 0 to 100', () => {
    expect(ratioValue('120%')).toBe(100)
    expect(ratioValue(-3)).toBe(0)
    expect(ratioValue('-0.5%')).toBe(0)
  })

  it('treats missing or unreadable values as 0', () => {
    for (const value of ['', 'abc', '%', null, undefined, Number.NaN]) {
      expect(ratioValue(value), String(value)).toBe(0)
    }
  })
})

describe('card text', () => {
  it('cpu detail shows core and thread counts like the legacy page', () => {
    expect(cpuDetail({ cpuCount: 8, threadCount: 312 }, t)).toBe('( Core count:8 / Thread count:312 )')
  })

  it('memory detail shows used and total like the legacy page', () => {
    expect(memDetail({ usedMemory: '3.2 GB', totalMemorySize: '15.6 GB' }, t)).toBe('( Used:3.2 GB / Total:15.6 GB )')
  })

  it('disk label is path (used / total) and keeps the path literal', () => {
    expect(diskLabel({ path: '/', used: '20 GB', total: '100 GB', percent: 20 })).toBe('/ (20 GB / 100 GB)')
    expect(diskLabel({ path: '<b>/data</b>', used: '1 GB', total: '2 GB', percent: 50 })).toBe('<b>/data</b> (1 GB / 2 GB)')
  })
})
