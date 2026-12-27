import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setMessages, t } from '../../shared/i18n'
import { cpuDetail, diskLabel, memDetail, ratioValue, systemCards } from './systemView'
import type { MonitorLoad } from './types'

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

describe('systemCards', () => {
  const key = (name: string, ...args: (string | number)[]) => (args.length ? `${name}(${args.join(',')})` : name)
  const load: MonitorLoad = {
    cpuRatio: '0.75%',
    memRatio: '44.81%',
    cpuCount: 4,
    threadCount: 4,
    usedMemory: '1.6 GiB',
    totalMemorySize: '3.6 GiB',
  }
  const disk = { used: '6.6 GiB', total: '26.7 GiB', percent: 24.81 }
  const diskSub = '( monitorStr.used:6.6 GiB / monitorStr.total:26.7 GiB )'

  it('cpu and memory cards show the ratios with their details', () => {
    const cards = systemCards(load, disk, '', key)
    expect(cards.map((card) => card.name)).toEqual(['cpu', 'mem', 'disk'])
    const [cpu, mem] = cards
    expect(cpu).toMatchObject({ label: 'monitorStr.cpuRatio', value: '0.75%', sub: cpuDetail(load, key) })
    expect(mem).toMatchObject({ label: 'monitorStr.memUse', value: '44.81%', sub: memDetail(load, key) })
    expect(cpu.busy).toBeFalsy()
    expect(mem.busy).toBeFalsy()
  })

  it('cards show a dash without subtitle before the first load', () => {
    const [cpu, mem] = systemCards(null, disk, '', key)
    for (const card of [cpu, mem]) {
      expect(card.value).toBe('—')
      expect(card.sub).toBeUndefined()
      expect(card.busy).toBe(true)
    }
  })

  it.each([
    [24.81, '24.81%'],
    [24.8, '24.80%'],
    [0, '0.00%'],
  ])('disk card shows two decimals and used over total: %s', (percent, value) => {
    const card = systemCards(load, { ...disk, percent }, '', key)[2]
    expect(card).toMatchObject({ label: 'monitorStr.diskUse', value, sub: diskSub })
  })

  it.each([null, undefined])('null or missing disk summary shows a dash and no data: %s', (summary) => {
    const card = systemCards(load, summary, '', key)[2]
    expect(card).toMatchObject({ value: '—', sub: 'commonStr.noData' })
  })

  it.each(['24.8', Number.NaN])('non numeric percent shows a dash: %s', (percent) => {
    const card = systemCards(load, { ...disk, percent: percent as number }, '', key)[2]
    expect(card).toMatchObject({ value: '—', sub: 'commonStr.noData' })
  })

  it('remote node tags the three cards', () => {
    expect(systemCards(load, disk, 'node-a', key).map((card) => card.tag)).toEqual(
      Array(3).fill(key('monitorStr.nodeTag', 'node-a')),
    )
    expect(systemCards(load, disk, '', key).map((card) => card.tag)).toEqual([undefined, undefined, undefined])
  })
})
