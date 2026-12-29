import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('../../shared/http', () => ({ get, post }))

import { abortWafTrend, fetchDashboard, fetchWafTrend } from './api'
import { bucketWidthOf, checkCustom, customLimit, customSeconds, type TrendUnit } from './model'

type Options = { signal: AbortSignal }
type Check = 'empty' | 'invalid' | 'tooLong' | null

const DAY_MS = 86_400_000
const signalOf = (call: number) => (get.mock.calls[call][2] as Options).signal

beforeEach(() => {
  get.mockReset()
  post.mockReset()
})

describe('checkCustom', () => {
  it.each<[string, TrendUnit, number, Check]>([
    ['', 'hour', 30, 'empty'],
    ['   ', 'hour', 30, 'empty'],
    ['0', 'hour', 30, 'invalid'],
    ['1.5', 'hour', 30, 'invalid'],
    ['abc', 'hour', 30, 'invalid'],
    ['720', 'hour', 30, null],
    ['30', 'day', 30, null],
    ['1', 'day', 1, null],
    ['721', 'hour', 30, 'tooLong'],
    ['31', 'day', 30, 'tooLong'],
    ['25', 'hour', 1, 'tooLong'],
  ])('checks "%s" %s against %i retention days as %s', (raw, unit, retentionDays, expected) => {
    expect(checkCustom(raw, unit, retentionDays)).toBe(expected)
  })
})

describe('customLimit', () => {
  it.each<[TrendUnit, number, number]>([
    ['hour', 30, 720],
    ['day', 30, 30],
  ])('expresses the limit in %ss for %i retention days', (unit, retentionDays, expected) => {
    expect(customLimit(unit, retentionDays)).toBe(expected)
  })
})

describe('customSeconds', () => {
  it.each<[number, TrendUnit, number]>([
    [12, 'hour', 43200],
    [3, 'day', 259200],
  ])('converts %i %s to %i seconds', (amount, unit, expected) => {
    expect(customSeconds(amount, unit)).toBe(expected)
  })
})

describe('bucketWidthOf', () => {
  it('uses one-day buckets beyond 7 days and keeps 6 hours at exactly 7 days', () => {
    expect(bucketWidthOf(30 * DAY_MS)).toBe(86_400_000)
    expect(bucketWidthOf(7 * DAY_MS)).toBe(21_600_000)
  })
})

describe('fetchWafTrend', () => {
  it('requests the WAF trend with the site and seconds and an abort signal', async () => {
    get.mockResolvedValue({ generatedAt: 1 })

    await expect(fetchWafTrend('s1', 43200)).resolves.toEqual({ generatedAt: 1 })

    expect(get.mock.calls[0][0]).toBe('/adminPage/dashboard/wafTrend')
    expect(get.mock.calls[0][1]).toEqual({ serverId: 's1', seconds: 43200 })
    expect(signalOf(0).aborted).toBe(false)
  })

  it('aborts the previous request when a newer one starts', async () => {
    let resolveFirst!: (v: unknown) => void
    get.mockReturnValueOnce(new Promise((r) => (resolveFirst = r))).mockResolvedValueOnce({ generatedAt: 2 })

    const first = fetchWafTrend('', 43200)
    await fetchWafTrend('', 259200)

    expect(signalOf(0).aborted).toBe(true)
    expect(signalOf(1).aborted).toBe(false)
    resolveFirst({ generatedAt: 1 })
    await first
  })

  it('abortWafTrend cancels only the pending WAF trend, not the snapshot request', async () => {
    let resolveSnapshot!: (v: unknown) => void
    let resolveTrend!: (v: unknown) => void
    get.mockReturnValueOnce(new Promise((r) => (resolveSnapshot = r))).mockReturnValueOnce(new Promise((r) => (resolveTrend = r)))

    const snapshot = fetchDashboard('', 86400)
    const trend = fetchWafTrend('', 43200)
    abortWafTrend()

    expect(signalOf(0).aborted).toBe(false)
    expect(signalOf(1).aborted).toBe(true)
    resolveSnapshot({ generatedAt: 1 })
    resolveTrend({ generatedAt: 1 })
    await Promise.all([snapshot, trend])
  })
})
