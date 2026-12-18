import { SYNC_POLL_MS } from './asnView'
import type { AsnSyncStatus } from './types'

/**
 * 名錄同步狀態的輪詢：同步中才排下一次，永遠只有一條鏈。
 * 請求失敗就停止，可以再呼叫 refresh() 接著追；stop() 之後永久停止。
 */
export function createSyncPoller(
  fetchStatus: () => Promise<AsnSyncStatus>,
  onStatus: (now: AsnSyncStatus, prev: AsnSyncStatus | null) => void,
  intervalMs = SYNC_POLL_MS,
): { refresh(): Promise<void>; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  let latest = 0
  let stopped = false
  let prev: AsnSyncStatus | null = null

  async function refresh(): Promise<void> {
    if (stopped) return
    clearTimeout(timer)
    const request = ++latest
    let now: AsnSyncStatus
    try {
      now = await fetchStatus()
    } catch {
      // 錯誤由 fetchStatus 的提供者顯示；這裡只負責不再排下一次
      return
    }
    // 停止後，或之後又有新的 refresh：這個回應作廢，不回報也不排計時器
    if (stopped || request !== latest) return
    if (now.syncing) timer = setTimeout(() => void refresh(), intervalMs)
    const before = prev
    prev = now
    onStatus(now, before)
  }

  function stop(): void {
    stopped = true
    clearTimeout(timer)
  }

  return { refresh, stop }
}
