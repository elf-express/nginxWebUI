import { afterEach, expect, it, vi } from 'vitest'
import { CATALOG_CATEGORIES, SYNC_POLL_MS, canCreateIntent, canPush, canRevokeIntent, canSuggest, fmtTime, totalPages } from './asnView'
import type { AsBlockIntentRow } from './types'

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

it('canRevokeIntent by row and crowdsec', () => {
  // snack4 不輸出 null 的鍵：從沒推送過的 pending 是 undefined，也要算沒推送過
  type Row = Partial<Pick<AsBlockIntentRow, 'status' | 'lastPushAt'>>
  const rows: Record<string, Row> = {
    candidate: { status: 'candidate', lastPushAt: null },
    pendingNoKey: { status: 'pending' },
    pendingNull: { status: 'pending', lastPushAt: null },
    revoked: { status: 'revoked', lastPushAt: null },
    pendingPushed: { status: 'pending', lastPushAt: 1796700000000 },
    active: { status: 'active', lastPushAt: 1796700000000 },
    failed: { status: 'failed', lastPushAt: null },
  }
  const check = (crowdsec: boolean) => Object.values(rows).map((row) => canRevokeIntent(row as Pick<AsBlockIntentRow, 'status' | 'lastPushAt'>, crowdsec))
  expect(check(false)).toEqual([true, true, true, true, false, false, false])
  expect(check(true)).toEqual([true, true, true, true, true, true, true])
})
