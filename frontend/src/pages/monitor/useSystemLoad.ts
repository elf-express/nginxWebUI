import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { fetchLoad } from './api'
import { LOAD_DELAY_MS, createPoller } from './poller'
import type { MonitorLoad } from './types'

/** 輪詢 load（CPU、記憶體）；active 為 true 才輪詢，失敗時保留上次的 info */
export function useSystemLoad(active: Ref<boolean>): {
  info: Ref<MonitorLoad | null>
  failed: Ref<boolean>
  reload(): void
} {
  const info = ref<MonitorLoad | null>(null)
  /** 失敗停止後才為 true：重新載入鈕只在這時出現，輪詢中不會另外送請求 */
  const failed = ref(false)

  const poller = createPoller<MonitorLoad>({
    request: fetchLoad,
    delayMs: LOAD_DELAY_MS,
    onData: (data) => {
      info.value = data
    },
    onError: () => {
      failed.value = true
    },
  })

  function reload(): void {
    // 連按時第二下已不是失敗狀態，不會再送
    if (!failed.value) return
    failed.value = false
    poller.restart()
  }

  /** 一併清掉 failed，停止後 reload 才不會又開始輪詢 */
  function stop(): void {
    poller.stop()
    failed.value = false
  }

  const onVisibilityChange = (): void => poller.onVisibilityChange()

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibilityChange)
    watch(active, (on) => (on ? poller.start() : stop()), { immediate: true })
  })
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    stop()
  })

  return { info, failed, reload }
}
