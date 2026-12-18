import { afterEach, expect, it, vi } from 'vitest'
import { CATALOG_CATEGORIES, SYNC_POLL_MS, canCreateIntent, canPush, canSuggest, fmtTime, totalPages } from './asnView'

afterEach(() => vi.unstubAllEnvs())

it('fmtTime formats or dashes', () => {
  vi.stubEnv('TZ', 'Asia/Taipei')
  expect(fmtTime(Date.UTC(2026, 11, 17, 19, 5))).toBe('2026-12-18 03:05')
  expect(fmtTime(Date.UTC(2026, 0, 2, 3, 4))).toBe('2026-01-02 11:04')
  expect(fmtTime(null)).toBe('--')
  expect(fmtTime(0)).toBe('--')
  // snack4 不輸出 null 的鍵
  expect(fmtTime(undefined as never)).toBe('--')
})

it('totalPages at least one', () => {
  expect(totalPages(25, 10)).toBe(3)
  expect(totalPages(20, 10)).toBe(2)
  expect(totalPages(0, 10)).toBe(1)
})

it('gates by profile and crowdsec', () => {
  expect([canCreateIntent('light'), canCreateIntent('manual'), canCreateIntent('strict')]).toEqual([false, true, true])
  expect([canPush('light', true), canPush('manual', true), canPush('strict', true)]).toEqual([false, true, true])
  expect([canPush('manual', false), canPush('strict', false)]).toEqual([false, false])
  expect([canSuggest('light'), canSuggest('manual'), canSuggest('strict')]).toEqual([false, false, true])
  expect(CATALOG_CATEGORIES).toEqual(['hosting', 'isp', 'business', 'education_research', 'government_admin'])
  expect(SYNC_POLL_MS).toBe(2000)
})
