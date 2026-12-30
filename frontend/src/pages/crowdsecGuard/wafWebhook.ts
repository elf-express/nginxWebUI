export const MAX_URL = 2048
export const MAX_WINDOW = 1440
export const MAX_THRESHOLD = 1000000

/** 對話框的表單：數字欄保留使用者輸入的原字串，才分得出空白、小數與超過上限 */
export type WafWebhookForm = {
  enabled: boolean
  url: string
  windowMinutes: string
  threshold: string
}

export type WafWebhookTestParams = {
  url: string
  windowMinutes?: number
  threshold?: number
}

function isWebhookUrl(value: string): boolean {
  // 空片段（結尾的 #）在 URL.hash 是空字串，所以直接看原字串
  if (value.length > MAX_URL || value.includes('#')) {
    return false
  }
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}

/** 網址欄：關閉時可以空白，填了就要有效；後端 OutboundUrlGuard.checkSyntax 仍是最後依據 */
export function urlState(raw: string, enabled: boolean): 'ok' | 'required' | 'invalid' {
  const value = raw.trim()
  if (!value) {
    return enabled ? 'required' : 'ok'
  }
  return isWebhookUrl(value) ? 'ok' : 'invalid'
}

/** 時間窗與門檻：先判是不是正整數，再判上限（1440.5 要提醒整數，不是範圍） */
export function numberState(raw: string, enabled: boolean, max: number): 'ok' | 'positive' | 'range' {
  const value = raw.trim()
  if (!value) {
    return enabled ? 'positive' : 'ok'
  }
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    return 'positive'
  }
  return Number(value) > max ? 'range' : 'ok'
}

/** 測試傳送的參數：數字欄不是空白且合格才帶，與開關無關 */
export function testParams(form: Pick<WafWebhookForm, 'url' | 'windowMinutes' | 'threshold'>): WafWebhookTestParams {
  const params: WafWebhookTestParams = { url: form.url.trim() }
  // enabled 固定傳 true：空白會判成 positive，就不會帶進請求
  if (numberState(form.windowMinutes, true, MAX_WINDOW) === 'ok') {
    params.windowMinutes = Number(form.windowMinutes)
  }
  if (numberState(form.threshold, true, MAX_THRESHOLD) === 'ok') {
    params.threshold = Number(form.threshold)
  }
  return params
}

/** 瀏覽器時區的 YYYY-MM-DD HH:mm */
export function formatMinute(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const REASON_KEYS: Record<string, string> = {
  timeout: 'crowdsecGuardStr.wafWebhookTimeout',
  unreachable: 'crowdsecGuardStr.wafWebhookUnreachable',
  blocked: 'crowdsecGuardStr.wafWebhookBlockedAddress',
  http: 'crowdsecGuardStr.wafWebhookHttpStatus',
  invalid: 'crowdsecGuardStr.wafWebhookUrlInvalid',
}

/** 失敗原因碼對應的文案；http 那一句的 {0} 是狀態碼。不認得的原因用通用錯誤文案 */
export function reasonKey(reason: string | null | undefined): string {
  return REASON_KEYS[reason ?? ''] ?? 'commonStr.errorInfo'
}
