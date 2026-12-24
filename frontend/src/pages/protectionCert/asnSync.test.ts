import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSyncPoller } from './asnSync'
import type { AsnSyncStatus } from './types'

const status = (syncing: boolean, processed = 0): AsnSyncStatus => ({ syncing, processed, total: 0, lastSyncAt: null, lastSyncError: '' })
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('polls every 2s while syncing', async () => {
  const fetchStatus = vi.fn(async () => status(true, 5))
  const onStatus = vi.fn()
  const poller = createSyncPoller(fetchStatus, onStatus)
  await poller.refresh()
  expect(fetchStatus).toHaveBeenCalledTimes(1)
  await tick(1999)
  expect(fetchStatus).toHaveBeenCalledTimes(1)
  await tick(1)
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  await tick(4000)
  expect(fetchStatus).toHaveBeenCalledTimes(4)
  expect(onStatus).toHaveBeenCalledTimes(4)
  poller.stop()
})

it('stops when finished and reports done', async () => {
  const fetchStatus = vi.fn<() => Promise<AsnSyncStatus>>().mockResolvedValueOnce(status(true, 5)).mockResolvedValue(status(false))
  const onStatus = vi.fn()
  await createSyncPoller(fetchStatus, onStatus).refresh()
  expect(onStatus).toHaveBeenLastCalledWith(status(true, 5), null)
  await tick(2000)
  expect(onStatus).toHaveBeenLastCalledWith(status(false), status(true, 5))
  await tick(20000)
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('refresh clears previous timer', async () => {
  const fetchStatus = vi.fn(async () => status(true))
  const poller = createSyncPoller(fetchStatus, vi.fn())
  await poller.refresh()
  await tick(1000)
  await poller.refresh()
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(1)
  await tick(1999)
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  await tick(1)
  expect(fetchStatus).toHaveBeenCalledTimes(3)
  poller.stop()
})

it('refresh while a request is pending keeps one chain and ignores the older reply', async () => {
  const first = deferred<AsnSyncStatus>()
  const second = deferred<AsnSyncStatus>()
  const fetchStatus = vi.fn<() => Promise<AsnSyncStatus>>()
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue(status(true, 9))
  const onStatus = vi.fn()
  const poller = createSyncPoller(fetchStatus, onStatus)
  const both = [poller.refresh(), poller.refresh()]
  second.resolve(status(true, 2))
  await tick(0)
  first.resolve(status(true, 1))
  await Promise.all(both)
  expect(onStatus).toHaveBeenCalledExactlyOnceWith(status(true, 2), null)
  expect(vi.getTimerCount()).toBe(1)
  await tick(2000)
  expect(fetchStatus).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(1)
  poller.stop()
})

it('stop on unmount', async () => {
  const pending = deferred<AsnSyncStatus>()
  const fetchStatus = vi.fn<() => Promise<AsnSyncStatus>>().mockResolvedValueOnce(status(true)).mockReturnValueOnce(pending.promise)
  const onStatus = vi.fn()
  const poller = createSyncPoller(fetchStatus, onStatus)
  await poller.refresh()
  await tick(2000)
  // 請求還在路上時停止：回來後不能再排計時器，也不能回報
  poller.stop()
  pending.resolve(status(true, 7))
  await tick(10000)
  expect(onStatus).toHaveBeenCalledTimes(1)
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
  // 卸載後才回來的「同步名錄」會再呼叫 refresh
  await poller.refresh()
  expect(fetchStatus).toHaveBeenCalledTimes(2)
})

it('stop clears a waiting timer', async () => {
  const fetchStatus = vi.fn(async () => status(true))
  const poller = createSyncPoller(fetchStatus, vi.fn())
  await poller.refresh()
  poller.stop()
  expect(vi.getTimerCount()).toBe(0)
  await tick(10000)
  expect(fetchStatus).toHaveBeenCalledTimes(1)
})

it('request failure stops polling', async () => {
  const fetchStatus = vi.fn<() => Promise<AsnSyncStatus>>()
    .mockResolvedValueOnce(status(true, 5)).mockRejectedValueOnce(new Error('net')).mockResolvedValue(status(false))
  const onStatus = vi.fn()
  const poller = createSyncPoller(fetchStatus, onStatus)
  await poller.refresh()
  await tick(2000)
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  await tick(20000)
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  // 再次 refresh 可以接著追，prev 仍是失敗前的狀態
  await poller.refresh()
  expect(onStatus).toHaveBeenLastCalledWith(status(false), status(true, 5))
})
