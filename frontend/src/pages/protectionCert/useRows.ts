import { usePagedList } from '../../shared/list/usePagedList'

/** 不分頁的列表：沿用 usePagedList 的「只採用最後一次請求」與 loadError */
export function useRows<T>(fetchRows: () => Promise<T[] | null | undefined>) {
  const { records: rows, loading, loadError, reload } = usePagedList<T>(async () => {
    const records = (await fetchRows()) ?? []
    return { records, count: records.length, curr: 1, limit: records.length }
  })
  return { rows, loading, loadError, reload }
}
