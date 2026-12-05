import type { ApplyDetail, FixRequest } from './types'

// conf 頁（Layui）與右側面板（Vue）之間的 window 事件
export const FIX_EVENT = 'nwu:ai-conf-fix'
export const APPLY_EVENT = 'nwu:ai-conf-apply'

type AiWindow = Window & { __nwuAiFixReady?: boolean }

/** conf 頁只在這個旗標為 true 時顯示「交給 AI 修正」 */
export function setReady(ready: boolean): void {
  if (ready) (window as AiWindow).__nwuAiFixReady = true
  else delete (window as AiWindow).__nwuAiFixReady
}

function toRequest(detail: unknown): FixRequest | null {
  if (typeof detail !== 'object' || detail === null) return null
  const { json, editMode } = detail as Record<string, unknown>
  return typeof json === 'string' && json.length > 0 && typeof editMode === 'boolean' ? { json, editMode } : null
}

export function installAiBridge(onFix: (request: FixRequest) => void): () => void {
  const listener = (event: Event): void => {
    const request = toRequest((event as CustomEvent).detail)
    if (request) onFix(request)
  }
  window.addEventListener(FIX_EVENT, listener)
  return () => {
    window.removeEventListener(FIX_EVENT, listener)
    setReady(false)
  }
}

/** 同步通知 conf 頁套用；conf 頁找不到要改的內容時把 detail.handled 設為 false，此時回傳 false */
export function emitApply(detail: ApplyDetail): boolean {
  const payload: ApplyDetail = { ...detail }
  window.dispatchEvent(new CustomEvent(APPLY_EVENT, { detail: payload }))
  return payload.handled !== false
}
