import type { AsBlockIntentRow, AsnProfile } from './types'

export const CATALOG_CATEGORIES = ['hosting', 'isp', 'business', 'education_research', 'government_admin']
export const SYNC_POLL_MS = 2000

/** 瀏覽器時區的 yyyy-MM-dd HH:mm；沒有值時 -- */
export function fmtTime(ms: number | null): string {
  if (!ms) return '--'
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function totalPages(count: number, limit: number): number {
  return Math.max(1, Math.ceil(count / limit))
}

export function canCreateIntent(profile: AsnProfile): boolean {
  return profile === 'manual' || profile === 'strict'
}

export function canPush(profile: AsnProfile, crowdsecConfigured: boolean): boolean {
  return canCreateIntent(profile) && crowdsecConfigured
}

export function canSuggest(profile: AsnProfile): boolean {
  return profile === 'strict'
}

/** 沒設定 CrowdSec 時，只擋已推送過的意圖（active、failed、推送過的 pending）；用 != null：snack4 不輸出 null 的鍵 */
export function canRevokeIntent(row: Pick<AsBlockIntentRow, 'status' | 'lastPushAt'>, crowdsecConfigured: boolean): boolean {
  if (crowdsecConfigured) return true
  if (row.status === 'active' || row.status === 'failed') return false
  return !(row.status === 'pending' && row.lastPushAt != null)
}
