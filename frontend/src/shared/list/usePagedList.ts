import { ref, shallowRef } from 'vue'
import { SessionExpiredError } from '../http'
import type { PageResult } from './pagination'

export function usePagedList<T>(load: (q: { curr: number; limit?: number }) => Promise<PageResult<T>>) {
  const records = shallowRef<T[]>([])
  const count = ref(0)
  const curr = ref(1)
  const limit = ref(10)
  const loading = ref(false)
  const loadError = ref(false)
  // 初次省略 limit 以沿用 session。失敗時保留請求目標，成功後以伺服器回傳為準。
  let target: { curr: number; limit?: number } = { curr: 1 }
  let latest = 0

  async function goto(page: number, size = target.limit): Promise<void> {
    const request = ++latest
    target = size === undefined ? { curr: page } : { curr: page, limit: size }
    loading.value = true
    loadError.value = false
    try {
      const result = await load(target)
      if (request !== latest) return
      records.value = result.records
      count.value = result.count
      curr.value = result.curr
      limit.value = result.limit
      target = { curr: result.curr, limit: result.limit }
    } catch (error) {
      if (request === latest && !(error instanceof SessionExpiredError)) loadError.value = true
    } finally {
      if (request === latest) loading.value = false
    }
  }

  function reload() {
    return goto(target.curr, target.limit)
  }

  function afterRemove(removed: number) {
    return records.value.length <= removed && curr.value > 1 ? goto(curr.value - 1) : reload()
  }

  return { records, count, curr, limit, loading, loadError, reload, goto, afterRemove }
}
