/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  ERROR_CODES,
  QPS_REASON_CODES,
  REASON_CODES,
  bucketWidthOf,
  countryText,
  createCountryRankLabel,
  errorKey,
  formatCount,
  formatRate,
  formatSeconds,
  hasQpsTrend,
  polygonsCenter,
  makeLatest,
  qpsActions,
  qpsAvailable,
  qpsLatest,
  qpsReasonKey,
  qpsReasonText,
  qpsTrendOption,
  qpsValue,
  rankCountries,
  reasonCodes,
  reasonKey,
  sectionText,
  shareOf,
  statusColor,
  statusKey,
  trendOption,
  type QpsSection,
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

/** 讀 ISO-8859-1 的 properties 檔，回傳 key → 原始值（續行接起來、註解略過，\uXXXX 不解碼） */
function entriesOf(name: string): Map<string, string> {
  const path = resolve(process.cwd(), '../src/main/resources', name)
  const entries = new Map<string, string>()
  let pending: { key: string; value: string } | null = null
  for (const raw of readFileSync(path, 'latin1').split(/\r?\n/)) {
    const line: string = pending ? raw.trimStart() : raw.trim()
    if (!pending && (line === '' || line.startsWith('#') || line.startsWith('!'))) continue
    const continues = /(^|[^\\])(\\\\)*\\$/.test(line)
    const text: string = continues ? line.slice(0, -1) : line
    if (pending) {
      pending.value += text
    } else {
      const m: RegExpMatchArray | null = text.match(/^([^=:\s]+)\s*[=:]?\s*(.*)$/)
      if (!m) continue
      pending = { key: m[1], value: m[2] }
    }
    if (!continues) {
      entries.set(pending.key, pending.value)
      pending = null
    }
  }
  return entries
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

  it('formatsCountryRankLabelsInUiLocales', () => {
    expect(createCountryRankLabel('zh_TW')('tw')).toBe('TW 台灣')
    expect(createCountryRankLabel('zh')('TW')).toBe('TW 台湾')
    expect(createCountryRankLabel('zh_CN')('TW')).toBe('TW 台湾')
    expect(createCountryRankLabel('en_US')('TW')).toBe('TW Taiwan')
  })

  it('showsDashWhenTheUiLocaleIsUnsupported', () => {
    const supported = vi.spyOn(Intl.DisplayNames, 'supportedLocalesOf').mockReturnValue([])
    try {
      expect(createCountryRankLabel('zh_TW')('TW')).toBe('—')
      expect(supported).toHaveBeenCalledWith('zh-TW')
    } finally {
      supported.mockRestore()
    }
  })

  it('showsDashForUnresolvableCountryRankLabels', () => {
    const label = createCountryRankLabel('en_US')
    for (const code of [null, undefined, '', '  ', 'unknown', 'ZZ', 'AA', 'T1', 'USA']) {
      expect(label(code)).toBe('—')
    }

    vi.stubGlobal('Intl', Object.create(Intl, { DisplayNames: { value: undefined } }))
    try {
      expect(createCountryRankLabel('en_US')('TW')).toBe('—')
    } finally {
      vi.unstubAllGlobals()
    }

    const ctor = vi.spyOn(Intl, 'DisplayNames').mockImplementation(function () {
      throw new RangeError('Locale data is unavailable')
    })
    try {
      expect(createCountryRankLabel('en_US')('TW')).toBe('—')
    } finally {
      ctor.mockRestore()
    }

    const name = vi.spyOn(Intl.DisplayNames.prototype, 'of').mockImplementation(() => {
      throw new RangeError('Region data is unavailable')
    })
    try {
      expect(createCountryRankLabel('en_US')('TW')).toBe('—')
    } finally {
      name.mockRestore()
    }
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
    const option = trendOption([{ at: 1000, count: 2 }, { at: 2000, count: 0 }], 'Requests', '#1e9fff', 1000)
    const series = (option.series as { name: string; data: [number, number][]; lineStyle: { color: string } }[])[0]
    expect(series.name).toBe('Requests')
    expect(series.data).toEqual([[1000, 2], [2000, 0]])
    expect(series.lineStyle.color).toBe('#1e9fff')
    expect((option.xAxis as { type: string }).type).toBe('time')
  })

  it('trendOption pins the x axis to the buckets and hides symbols when there are several', () => {
    const option = trendOption([{ at: 60_000, count: 1 }, { at: 120_000, count: 0 }, { at: 180_000, count: 3 }], 'Requests', '#1e9fff', 60_000)
    expect(option.xAxis).toEqual({ type: 'time', min: 60_000, max: 180_000 })
    expect((option.series as { showSymbol: boolean }[])[0].showSymbol).toBe(false)
  })

  it('singleBucketVisible: one bucket shows its point, centred one bucket width from each edge (E-502)', () => {
    const at = 1_765_191_600_000
    const option = trendOption([{ at, count: 20 }], 'Requests', '#1e9fff', 3_600_000)
    expect(option.xAxis).toEqual({ type: 'time', min: at - 3_600_000, max: at + 3_600_000 })
    const series = (option.series as { showSymbol: boolean; data: [number, number][] }[])[0]
    expect(series.showSymbol).toBe(true)
    expect(series.data).toEqual([[at, 20]])
  })

  it('trendOption leaves the axis to ECharts when there are no buckets', () => {
    expect(trendOption([], 'Requests', '#1e9fff', 60_000).xAxis).toEqual({ type: 'time' })
  })

  it('bucketWidthOf matches the backend bucket widths for each span', () => {
    expect(bucketWidthOf(3600 * 1000)).toBe(60_000)
    expect(bucketWidthOf(86400 * 1000)).toBe(3_600_000)
    expect(bucketWidthOf(604800 * 1000)).toBe(21_600_000)
  })
})

const qps = (rate: number | null = 2.5, status: QpsSection['status'] = 'complete', reason = ''): QpsSection => ({
  status,
  reason,
  ...(status === 'unavailable'
    ? {}
    : {
        data: {
          scope: 'instance' as const,
          includesMonitorRequests: true,
          windowSeconds: 60,
          rate: rate as number,
          series: [{ at: 1000, rate: 1 }, { at: 6000 }],
        },
      }),
})

describe('qps', () => {
  it('formatRate keeps two decimals, groups thousands and never turns a missing value into 0', () => {
    expect(formatRate(2)).toBe('2.00')
    expect(formatRate(0)).toBe('0.00')
    expect(formatRate(1234.5)).toBe('1,234.50')
    expect(formatRate(null)).toBe('—')
    expect(formatRate(undefined)).toBe('—')
    expect(formatRate(Number.NaN)).toBe('—')
    expect(formatRate(Number.POSITIVE_INFINITY)).toBe('—')
  })

  it('qpsValue shows a number only for a complete section with a finite rate', () => {
    expect(qpsValue(qps(12.3))).toBe('12.30')
    expect(qpsValue(qps(0))).toBe('0.00')
    expect(qpsValue(qps(null))).toBe('—')
    expect(qpsValue(qps(5, 'unavailable', 'warmingUp'))).toBe('—')
    // 不可用時就算帶了 data 也不顯示
    expect(qpsValue({ status: 'unavailable', reason: 'warmingUp', data: qps(9).data })).toBe('—')
    expect(qpsValue(null)).toBe('—')
    expect(qpsValue(undefined)).toBe('—')
    expect(qpsAvailable(qps(1))).toBe(true)
    expect(qpsAvailable(qps(null))).toBe(false)
  })

  it('formatSeconds shows the actual window without trailing zeros', () => {
    expect(formatSeconds(60)).toBe('60')
    expect(formatSeconds(61.25)).toBe('61.25')
    expect(formatSeconds(60.004)).toBe('60')
  })

  it('qpsReasonText maps every backend code and falls back for unknown ones', () => {
    for (const code of QPS_REASON_CODES) {
      expect(qpsReasonText(qps(null, 'unavailable', code), tr)).toBe(`T:dashboardStr.qpsReason_${code}`)
    }
    expect(qpsReasonKey('surprise')).toBe('dashboardStr.qpsReason_error')
    expect(qpsReasonKey(undefined)).toBe('dashboardStr.qpsReason_error')
    // complete 但數值不合法時當作讀取失敗
    expect(qpsReasonText(qps(null), tr)).toBe('T:dashboardStr.qpsReason_error')
    expect(qpsReasonText(qps(3), tr)).toBe('')
    expect(qpsReasonText(null, tr)).toBe('')
    // 與 Java 一致：com.cym.service.QpsMonitorConf 的 10 個原因代碼，加上 DashboardService.guarded 的 error
    expect([...QPS_REASON_CODES].sort()).toEqual([
      'applyFailed', 'disabled', 'error', 'moduleMissing', 'nginxNotRunning', 'pendingChanges', 'portInUse',
      'remoteNode', 'sampleGap', 'tokenMismatch', 'warmingUp',
    ])
  })

  it('qpsActions offers retry after a failed apply or when disabled, disable until disabled, nothing for a remote node', () => {
    const cases: [QpsSection | null, boolean, boolean][] = [
      [qps(3), false, true],
      [qps(null, 'unavailable', 'warmingUp'), false, true],
      [qps(null, 'unavailable', 'sampleGap'), false, true],
      [qps(null, 'unavailable', 'tokenMismatch'), false, true],
      [qps(null, 'unavailable', 'pendingChanges'), false, true],
      [qps(null, 'unavailable', 'nginxNotRunning'), false, true],
      [qps(null, 'unavailable', 'applyFailed'), true, true],
      [qps(null, 'unavailable', 'disabled'), true, false],
      [qps(null, 'unavailable', 'remoteNode'), false, false],
      [null, false, false],
    ]
    for (const [section, retry, disable] of cases) {
      expect(qpsActions(section), JSON.stringify(section)).toEqual({ retry, disable })
    }
  })

  it('qpsTrendOption leaves gaps empty instead of drawing zero', () => {
    const option = qpsTrendOption([{ at: 1000, rate: 0 }, { at: 6000 }, { at: 11000, rate: null }, { at: 16000, rate: 2.5 }], 'QPS', '#16b777')
    const series = (option.series as { name: string; data: [number, number | string][]; connectNulls: boolean; lineStyle: { color: string } }[])[0]
    expect(series.name).toBe('QPS')
    expect(series.data).toEqual([[1000, 0], [6000, '-'], [11000, '-'], [16000, 2.5]])
    expect(series.connectNulls).toBe(false)
    expect(series.lineStyle.color).toBe('#16b777')
    expect((option.xAxis as { type: string }).type).toBe('time')
  })

  it('qpsLatest and hasQpsTrend only count points that carry a rate', () => {
    expect(qpsLatest([{ at: 1, rate: 1 }, { at: 2, rate: 2.5 }])).toBe(2.5)
    expect(qpsLatest([{ at: 1, rate: 1 }, { at: 2 }])).toBeNull()
    expect(qpsLatest([])).toBeNull()
    expect(hasQpsTrend(qps(1))).toBe(true)
    const gapsOnly: QpsSection = { ...qps(1), data: { ...qps(1).data!, series: [{ at: 1 }, { at: 2 }] } }
    expect(hasQpsTrend(gapsOnly)).toBe(false)
    expect(hasQpsTrend(qps(null, 'unavailable', 'warmingUp'))).toBe(false)
    expect(hasQpsTrend(null)).toBe(false)
  })

  it('a malformed complete section counts as unavailable without throwing', () => {
    const noSeries = { status: 'complete', reason: '', data: { rate: 1 } } as unknown as QpsSection
    expect(qpsAvailable(noSeries)).toBe(false)
    expect(qpsValue(noSeries)).toBe('—')
    expect(hasQpsTrend(noSeries)).toBe(false)
    expect(qpsReasonText(noSeries, tr)).toBe('T:dashboardStr.qpsReason_error')
    expect(() => qpsActions(noSeries)).not.toThrow()

    const noWindow = { ...qps(1), data: { ...qps(1).data!, windowSeconds: undefined } } as unknown as QpsSection
    expect(qpsAvailable(noWindow)).toBe(false)
    const badWindow: QpsSection = { ...qps(1), data: { ...qps(1).data!, windowSeconds: Number.NaN } }
    expect(qpsAvailable(badWindow)).toBe(false)
  })

  it('qpsAvailable rejects a partial section even with a finite rate', () => {
    expect(qpsAvailable(qps(1, 'partial'))).toBe(false)
    expect(qpsValue(qps(1, 'partial'))).toBe('—')
  })

  it('qpsActions for the remaining reasons, unknown codes and an invalid complete rate (current behaviour)', () => {
    const cases: [QpsSection, boolean, boolean][] = [
      [qps(null, 'unavailable', 'moduleMissing'), false, true],
      [qps(null, 'unavailable', 'portInUse'), false, true],
      [qps(null, 'unavailable', 'error'), false, true],
      [qps(null, 'unavailable', 'surprise'), false, true],
      [qps(null), false, true],
      [qps(1, 'partial'), false, true],
    ]
    for (const [section, retry, disable] of cases) {
      expect(qpsActions(section), JSON.stringify(section)).toEqual({ retry, disable })
    }
  })
})

describe('qps strings', () => {
  it('qpsKeysInAllLanguages: every QPS string has a non-empty value with the same placeholders in all three properties files', () => {
    const needed = [
      ...QPS_REASON_CODES.map(qpsReasonKey),
      'dashboardStr.qps',
      'dashboardStr.qpsScope',
      'dashboardStr.qpsScopeNote',
      'dashboardStr.qpsNote',
      'dashboardStr.qpsTrend',
      'dashboardStr.qpsTrendLabel',
      'dashboardStr.qpsRetry',
      'dashboardStr.qpsDisable',
      'dashboardStr.qpsDisableConfirm',
      'dashboardStr.qpsActionFailed',
      'dashboardStr.loading',
      'dashboardStr.noData',
      'commonStr.close',
    ]
    const names = ['messages.properties', 'messages_en_US.properties', 'messages_zh_TW.properties']
    const files = names.map(entriesOf)
    const placeholders = (value: string) => [...new Set(value.match(/\{\d+\}/g) ?? [])].sort()
    files.forEach((entries, i) => {
      expect(needed.filter((k) => !entries.has(k)), names[i]).toEqual([])
      expect(needed.filter((k) => entries.has(k) && entries.get(k)!.trim() === ''), names[i]).toEqual([])
    })
    for (const key of needed) {
      const sets = files.map((entries) => placeholders(entries.get(key) ?? ''))
      expect(sets[1], `${key} (en_US)`).toEqual(sets[0])
      expect(sets[2], `${key} (zh_TW)`).toEqual(sets[0])
    }
  })
})

describe('polygonsCenter', () => {
  it('returns the centre of the largest outer ring', () => {
    const mainland: [number, number][][] = [[[-120, 30], [-100, 30], [-100, 45], [-120, 30]]]
    const island: [number, number][][] = [[[-160, 20], [-155, 20], [-155, 22], [-160, 20]]]
    expect(polygonsCenter([island, mainland])).toEqual([-110, 37.5])
  })

  it('returns null without coordinates', () => {
    expect(polygonsCenter([])).toBeNull()
    expect(polygonsCenter([[]])).toBeNull()
  })
})
