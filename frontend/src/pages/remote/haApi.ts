import { post } from '../../shared/http'
import type { HaStatus } from './types'

const base = '/adminPage/remote/ha/'

/** 備機關機時後端依序等兩個約 3 秒的查詢 */
export const HA_STATUS_TIMEOUT_MS = 20_000
/** 要等備機套用 nginx 設定，後端最久約 6 分鐘 */
export const HA_ENABLE_TIMEOUT_MS = 7 * 60_000
/** 要等兩端放掉 VIP，後端最久約 28 秒 */
export const HA_DISABLE_TIMEOUT_MS = 60_000

/** 主機停用時有 partial，備機沒確認才有 reason；備機停用時只有 localOnly */
export interface HaDisableResult {
  partial?: boolean
  reason?: 'unreachable' | 'unconfirmed'
  localOnly?: boolean
}

// ha/status 不在 AdminCsrfGuard.SAFE_GET_PATHS，用 GET 會回 405
export function fetchHaStatus() {
  return post<HaStatus>(base + 'status', {}, { signal: AbortSignal.timeout(HA_STATUS_TIMEOUT_MS) })
}

export function enableHa(remoteId: string, vip: string) {
  return post<{ mailMissing: boolean }>(base + 'enable', { remoteId, vip }, { signal: AbortSignal.timeout(HA_ENABLE_TIMEOUT_MS) })
}

export function disableHa() {
  return post<HaDisableResult>(base + 'disable', {}, { signal: AbortSignal.timeout(HA_DISABLE_TIMEOUT_MS) })
}
