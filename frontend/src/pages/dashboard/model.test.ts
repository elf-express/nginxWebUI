/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ERROR_CODES,
  REASON_CODES,
  countryText,
  errorKey,
  formatCount,
  makeLatest,
  rankCountries,
  reasonCodes,
  reasonKey,
  sectionText,
  shareOf,
  statusColor,
  statusKey,
  trendOption,
  type Section,
  type Traffic,
} from './model'

const traffic = (data?: Partial<Traffic> | null, status: Section<Traffic>['status'] = 'partial', reason = 'bounded'): Section<Traffic> => ({
  status,
  reason,
  ...(data === undefined ? {} : { data: data as Traffic }),
})

const tr = (key: string, ...args: (string | number)[]) => (args.length ? `${key}(${args.join(',')})` : `T:${key}`)

/** 讀 ISO-8859-1 的 properties 檔，只取 key（續行與註解略過） */
function keysOf(name: string): Set<string> {
  // 假設工作目錄是 frontend（npm test 與 Maven 的 npm-test 都在 frontend 執行）
  const path = resolve(process.cwd(), '../src/main/resources', name)
  const keys = new Set<string>()
  let continued = false
  for (const raw of readFileSync(path, 'latin1').split(/\r?\n/)) {
    const line = raw.trim()
    const wasContinued = continued
    continued = /(^|[^\\])(\\\\)*\\$/.test(line)
    if (wasContinued || line === '' || line.startsWith('#') || line.startsWith('!')) continue
    const m = line.match(/^([^=:\s]+)\s*[=:]?/)
    if (m) keys.add(m[1])
  }
  return keys
}

describe('makeLatest', () => {
  it('latestWins: an earlier request is no longer current once a newer one starts', () => {
    const latest = makeLatest()
    const first = latest.next()
    const second = latest.next()

    expect(latest.isCurrent(first)).toBe(false)
    expect(latest.isCurrent(second)).toBe(true)
  })
})

describe('formatCount', () => {
  it('zeroIsNotMissing: 0 renders as 0, missing data renders as a dash', () => {
    expect(formatCount(traffic({ requests: 0 }), (d) => d.requests)).toBe('0')
    expect(formatCount(traffic(), (d) => d.requests)).toBe('—')
    expect(formatCount(traffic(null), (d) => d.requests)).toBe('—')
    expect(formatCount(undefined, (d: Traffic) => d.requests)).toBe('—')
  })

  it('groups thousands and treats unavailable or absent values as missing', () => {
    expect(formatCount(traffic({ requests: 1234567 }), (d) => d.requests)).toBe('1,234,567')
    expect(formatCount(traffic({ requests: 5 }, 'unavailable', 'error'), (d) => d.requests)).toBe('—')
    expect(formatCount(traffic({}), (d) => d.requests)).toBe('—')
  })
})

describe('reason codes', () => {
  it('reasonCodesMapToText: every reason and error code has a key in all three properties files', () => {
    const files = ['messages.properties', 'messages_en_US.properties', 'messages_zh_TW.properties'].map(keysOf)
    const needed = [
      ...REASON_CODES.map(reasonKey),
      reasonKey('other'),
      ...ERROR_CODES.map(errorKey),
      errorKey(''),
      statusKey('complete'),
      statusKey('partial'),
      statusKey('unavailable'),
    ]
    for (const keys of files) {
      expect(needed.filter((k) => !keys.has(k))).toEqual([])
    }
    // 與 Java 實際會出現的代碼一致：com.cym.service.DashboardService 的 reasons／section(...)，
    // 以及 com.cym.service.DashboardTrafficReader 的 ERROR_MISSING、ERROR_READ
    expect([...REASON_CODES].sort()).toEqual([
      'ambiguous_host', 'bounded', 'error', 'geo_unavailable', 'invalid_lines', 'limit', 'missing', 'never_synced',
      'not_configured', 'read_error', 'retention', 'sync_behind', 'sync_error', 'sync_gap', 'truncated',
    ])
  })

  it('splits the comma separated reason and ignores blanks', () => {
    expect(reasonCodes(traffic(undefined, 'partial', 'bounded, truncated,,'))).toEqual(['bounded', 'truncated'])
    expect(reasonCodes(traffic(undefined, 'complete', ''))).toEqual([])
    expect(reasonCodes(undefined)).toEqual([])
  })

  it('sectionText joins translated reasons and falls back for unknown codes', () => {
    expect(sectionText(traffic(undefined, 'partial', 'bounded,truncated'), tr)).toBe('T:dashboardStr.reason_bounded；T:dashboardStr.reason_truncated')
    expect(sectionText(traffic(undefined, 'complete', ''), tr)).toBe('')
    expect(sectionText(undefined, tr)).toBe('')
    // 未知代碼不把內部代碼原樣顯示
    const missing = (key: string) => key
    expect(sectionText(traffic(undefined, 'partial', 'surprise'), missing)).toBe('dashboardStr.reason_other')
  })

  it('errorKey maps fixed controller codes and anything else to a generic message', () => {
    expect(errorKey('invalid_seconds')).toBe('dashboardStr.error_invalid_seconds')
    expect(errorKey('invalid_server')).toBe('dashboardStr.error_invalid_server')
    expect(errorKey('java.lang.NullPointerException at /home')).toBe('dashboardStr.error_load')
    expect(errorKey(undefined)).toBe('dashboardStr.error_load')
  })
})

describe('presentation helpers', () => {
  it('statusColor maps completeness to a tag colour', () => {
    expect(statusColor('complete')).toBe('success')
    expect(statusColor('partial')).toBe('warning')
    expect(statusColor('unavailable')).toBe('error')
  })

  it('countryText shows unknown and missing countries without inventing a code', () => {
    expect(countryText('tw', tr)).toBe('TW')
    expect(countryText('unknown', tr)).toBe('T:dashboardStr.countryUnknown')
    expect(countryText(undefined, tr)).toBe('—')
    expect(countryText(null, tr)).toBe('—')
  })

  it('shareOf returns a bounded percentage', () => {
    expect(shareOf(5, 20)).toBe(25)
    expect(shareOf(5, 0)).toBe(0)
    expect(shareOf(30, 20)).toBe(100)
  })

  it('rankCountries orders by count descending, ties by code, unknown last, without mutating the input', () => {
    const input = [
      { code: 'unknown', count: 50 },
      { code: 'US', count: 5 },
      { code: 'TW', count: 20 },
      { code: 'JP', count: 5 },
    ]
    const copy = input.map((c) => ({ ...c }))

    expect(rankCountries(input).map((c) => c.code)).toEqual(['TW', 'JP', 'US', 'unknown'])
    expect(input).toEqual(copy)
    expect(rankCountries([])).toEqual([])
    expect(rankCountries([{ code: 'unknown', count: 1 }])).toEqual([{ code: 'unknown', count: 1 }])
  })

  it('trendOption plots the buckets as a time series', () => {
    const option = trendOption([{ at: 1000, count: 2 }, { at: 2000, count: 0 }], 'Requests', '#1e9fff')
    const series = (option.series as { name: string; data: [number, number][]; lineStyle: { color: string } }[])[0]
    expect(series.name).toBe('Requests')
    expect(series.data).toEqual([[1000, 2], [2000, 0]])
    expect(series.lineStyle.color).toBe('#1e9fff')
    expect((option.xAxis as { type: string }).type).toBe('time')
  })
})
