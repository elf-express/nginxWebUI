import { ref, type Ref } from 'vue'
import { fetchCanWrite } from './role'

export function useCanWrite(): { canWrite: Ref<boolean>; roleSettled: Ref<boolean>; loadRole: () => Promise<void> } {
  const canWrite = ref(false)
  const roleSettled = ref(false)
  let loading: Promise<void> | null = null

  async function load(): Promise<void> {
    try {
      canWrite.value = await fetchCanWrite()
    } catch {
      canWrite.value = false
    }
    roleSettled.value = true
  }

  /** 只發一次請求，之後都回同一個 Promise；永不 reject */
  function loadRole(): Promise<void> {
    loading ??= load()
    return loading
  }

  return { canWrite, roleSettled, loadRole }
}
