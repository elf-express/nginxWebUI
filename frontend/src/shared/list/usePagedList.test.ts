import { expect, it, vi } from 'vitest'
import { SessionExpiredError } from '../http'
import { usePagedList } from './usePagedList'

const page = { curr: 2, limit: 10, count: 11, records: ['last'] }

it('reload sets loadError on failure and clears on retry', async () => {
  const list = usePagedList(vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(page))
  await list.reload()
  expect(list.loadError.value).toBe(true)
  const retry = list.reload()
  expect(list.loading.value).toBe(true)
  await retry
  expect(list.loading.value).toBe(false)
  expect(list.loadError.value).toBe(false)
  expect(list.records.value).toEqual(page.records)
  expect(list.count.value).toBe(11)
})

it('does not show loadError during login redirect', async () => {
  const list = usePagedList(vi.fn().mockRejectedValue(new SessionExpiredError()))
  await list.reload()
  expect(list.loadError.value).toBe(false)
})

it('limit follows server response', async () => {
  const load = vi.fn().mockResolvedValue(page)
  const list = usePagedList(load)
  await list.reload()
  expect(load).toHaveBeenCalledWith({ curr: 1 })
  await list.goto(2, 30)
  expect(load).toHaveBeenCalledWith({ curr: 2, limit: 30 })
  expect(list.limit.value).toBe(10)
  await list.reload()
  expect(load).toHaveBeenLastCalledWith({ curr: 2, limit: 10 })
})

it('afterRemove goes to previous page when last row removed', async () => {
  const load = vi.fn().mockResolvedValue(page)
  const list = usePagedList(load)
  await list.reload()
  await list.afterRemove(1)
  expect(load).toHaveBeenLastCalledWith({ curr: 1, limit: 10 })
})

it('afterRemove stays on page otherwise', async () => {
  const load = vi.fn().mockResolvedValue({ ...page, count: 12, records: ['a', 'b'] })
  const list = usePagedList(load)
  await list.reload()
  await list.afterRemove(1)
  expect(load).toHaveBeenLastCalledWith({ curr: 2, limit: 10 })
})

it('ignores a stale result when page changes during load', async () => {
  let finish!: (data: typeof page) => void
  const first = new Promise<typeof page>((resolve) => { finish = resolve })
  const list = usePagedList(vi.fn().mockReturnValueOnce(first).mockResolvedValue(page))
  const pending = list.reload()
  await list.goto(2)
  finish({ ...page, curr: 1 })
  await pending
  expect(list.curr.value).toBe(2)
})

it('reload retries the previous page after afterRemove fails to load it', async () => {
  const first = { curr: 1, limit: 10, count: 10, records: Array.from({ length: 10 }, (_, i) => String(i)) }
  const load = vi.fn().mockResolvedValueOnce(page).mockRejectedValueOnce(new Error()).mockResolvedValue(first)
  const list = usePagedList(load)
  await list.goto(2)
  await list.afterRemove(1)
  expect(list.loadError.value).toBe(true)
  expect(load).toHaveBeenLastCalledWith({ curr: 1, limit: 10 })
  await list.reload()
  expect(load).toHaveBeenLastCalledWith({ curr: 1, limit: 10 })
  expect(list.loadError.value).toBe(false)
  expect(list.records.value).toEqual(first.records)
})

it('reload retries the requested page size after a failed size change', async () => {
  const load = vi.fn().mockResolvedValueOnce(page).mockRejectedValueOnce(new Error()).mockResolvedValue(page)
  const list = usePagedList(load)
  await list.reload()
  await list.goto(1, 30)
  await list.reload()
  expect(load).toHaveBeenLastCalledWith({ curr: 1, limit: 30 })
})
