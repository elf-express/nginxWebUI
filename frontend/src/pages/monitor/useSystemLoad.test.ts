import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref, type Ref } from 'vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import type { MonitorLoad } from './types'
import { useSystemLoad } from './useSystemLoad'

const { fetchLoad } = vi.hoisted(() => ({ fetchLoad: vi.fn() }))
vi.mock('./api', () => ({ fetchLoad }))

const first: MonitorLoad = { cpuRatio: '12.34%', memRatio: '45.60%', cpuCount: 4, threadCount: 8, usedMemory: '1.00G', totalMemorySize: '8.00G' }
const second: MonitorLoad = { cpuRatio: '56.78%', memRatio: '67.89%', cpuCount: 4, threadCount: 8, usedMemory: '2.00G', totalMemorySize: '8.00G' }

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let wrapper: VueWrapper | undefined
let state: ReturnType<typeof useSystemLoad>
let hidden = false

/** 掛在空元件裡，掛載與卸載的行為才和頁面一樣 */
async function start(active: Ref<boolean> = ref(true)) {
  wrapper = mount(defineComponent({ setup() { state = useSystemLoad(active); return () => null } }))
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers()
  fetchLoad.mockReset().mockResolvedValue(first)
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.useRealTimers()
})

describe('useSystemLoad', () => {
  it('updates to the next load one second after the previous response', async () => {
    fetchLoad.mockResolvedValueOnce(first).mockResolvedValue(second)
    await start()
    expect(state.info.value).toEqual(first)

    await vi.advanceTimersByTimeAsync(1000)

    expect(fetchLoad).toHaveBeenCalledTimes(2)
    expect(state.info.value).toEqual(second)
  })

  it('load failure shows the error with reload and stops polling', async () => {
    fetchLoad.mockRejectedValue(new ApiError('bad'))
    await start()

    expect(state.failed.value).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchLoad).toHaveBeenCalledTimes(1)
  })

  it('reload restarts polling after a failure', async () => {
    fetchLoad.mockRejectedValueOnce(new ApiError('')).mockResolvedValue(second)
    await start()

    state.reload()
    await flushPromises()

    expect(fetchLoad).toHaveBeenCalledTimes(2)
    expect(state.failed.value).toBe(false)
    expect(state.info.value).toEqual(second)
  })

  it('reload shows only after failure and sends once on double click', async () => {
    // Arrange
    const pending = deferred<MonitorLoad>()
    fetchLoad.mockResolvedValueOnce(first).mockRejectedValueOnce(new ApiError('')).mockReturnValueOnce(pending.promise)
    await start()
    expect(state.failed.value).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchLoad).toHaveBeenCalledTimes(2)
    expect(state.failed.value).toBe(true)
    expect(state.info.value).toEqual(first)

    // Act
    state.reload()
    state.reload()
    await flushPromises()

    // Assert
    expect(fetchLoad).toHaveBeenCalledTimes(3)
    expect(state.failed.value).toBe(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchLoad).toHaveBeenCalledTimes(3)
  })

  it('session expiry shows no error', async () => {
    fetchLoad.mockRejectedValue(new SessionExpiredError(''))
    await start()

    expect(fetchLoad).toHaveBeenCalledTimes(1)
    expect(state.failed.value).toBe(false)
  })

  it('visibility change pauses and resumes polling', async () => {
    await start()
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))

    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchLoad).toHaveBeenCalledTimes(1)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchLoad).toHaveBeenCalledTimes(2)
  })

  it('unmount stops polling', async () => {
    await start()
    wrapper?.unmount()
    wrapper = undefined

    await vi.advanceTimersByTimeAsync(5000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchLoad).toHaveBeenCalledTimes(1)
  })

  it('inactive sends no load', async () => {
    await start(ref(false))

    await vi.advanceTimersByTimeAsync(5000)
    document.dispatchEvent(new Event('visibilitychange'))

    expect(fetchLoad).toHaveBeenCalledTimes(0)
    expect(state.info.value).toBeNull()
    expect(state.failed.value).toBe(false)
  })

  it('polling starts when active turns true and stops when it turns false', async () => {
    const active = ref(false)
    await start(active)

    active.value = true
    await flushPromises()
    expect(fetchLoad).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchLoad).toHaveBeenCalledTimes(2)

    active.value = false
    await flushPromises()
    await vi.advanceTimersByTimeAsync(5000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchLoad).toHaveBeenCalledTimes(2)
  })

  it('turning inactive after a failure clears the error and reload sends nothing', async () => {
    const active = ref(true)
    fetchLoad.mockRejectedValue(new ApiError(''))
    await start(active)
    expect(state.failed.value).toBe(true)

    active.value = false
    await flushPromises()
    expect(state.failed.value).toBe(false)
    state.reload()
    await vi.advanceTimersByTimeAsync(5000)

    expect(fetchLoad).toHaveBeenCalledTimes(1)
  })
})
