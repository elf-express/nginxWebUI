import { post, postRaw, type JsonResult, type Params } from '../../shared/http'
import type { HaIps, HaStatus } from './types'

const base = '/adminPage/remote/ha/'

/** 備機關機時後端依序等兩個約 3 秒的查詢 */
export const HA_STATUS_TIMEOUT_MS = 20_000
/** 要等備機套用 nginx 設定，後端最久約 6 分鐘 */
export const HA_ENABLE_TIMEOUT_MS = 7 * 60_000
/** 要等第二台檢查，後端最久約 1 分鐘 */
export const HA_REQUEST_TIMEOUT_MS = 90_000
/** 第一台沒有回應時後端會再送一次，最久約 36 秒 */
export const HA_CONFIRM_TIMEOUT_MS = 60_000
/** 通知第二台作廢，後端最久約 5 秒 */
export const HA_CANCEL_TIMEOUT_MS = 30_000
/** 要等兩端放掉 VIP，後端最久約 28 秒 */
export const HA_DISABLE_TIMEOUT_MS = 60_000

/** refused 是後端明確拒絕，fields 是各欄的訊息；unknown 是不知道有沒有做到，要重讀 status 才知道 */
export type HaResult = { kind: 'ok' } | { kind: 'refused'; msg: string; fields: Partial<HaIps> } | { kind: 'unknown' }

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

export function legacyDisableHa() {
  return post<HaDisableResult>(base + 'disable', {}, { signal: AbortSignal.timeout(HA_DISABLE_TIMEOUT_MS) })
}

/** post 會丟掉失敗時的 obj，拿不到 fields，所以用 postRaw */
async function act(path: string, params: Params, timeout: number): Promise<HaResult> {
  try {
    const reply = await postRaw<JsonResult<{ fields?: Partial<HaIps> } | null>>(
      base + path, params, { signal: AbortSignal.timeout(timeout) })
    if (reply.success === true) return { kind: 'ok' }
    if (reply.success === false) return { kind: 'refused', msg: reply.msg ?? '', fields: reply.obj?.fields ?? {} }
  } catch {
    // 逾時、斷線、HTTP 錯誤與非 JSON 都不知道後端做了沒有；登入過期時頁面正在轉到登入頁
  }
  return { kind: 'unknown' }
}

/** 第一台：送出要求，等第二台確認 */
export const sendRequest = (ips: HaIps) => act('request', { ...ips }, HA_REQUEST_TIMEOUT_MS)
/** 第二台：輸入相同的三個位址才啟用 */
export const confirmRequest = (ips: HaIps) => act('confirm', { ...ips }, HA_CONFIRM_TIMEOUT_MS)
export const cancelRequest = () => act('cancelRequest', {}, HA_CANCEL_TIMEOUT_MS)
export const disableHa = () => act('disable', {}, HA_DISABLE_TIMEOUT_MS)
