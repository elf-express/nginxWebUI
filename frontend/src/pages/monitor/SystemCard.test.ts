import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import SystemCard from './SystemCard.vue'
import type { MonitorDisk, MonitorLoad } from './types'

const { fetchLoad } = vi.hoisted(() => ({ fetchLoad: vi.fn() }))
vi.mock('./api', () => ({ fetchLoad }))

const labels: Record<string, string> = {
  'monitorStr.cpuRatio': 'CPU usage',
  'monitorStr.memUse': 'Memory usage',
  'monitorStr.diskUse': 'Disk usage',
  'monitorStr.coreCount': 'Cores',
  'monitorStr.threadCount': 'Threads',
  'monitorStr.used': 'Used',
  'monitorStr.total': 'Total',
  'commonStr.noData': 'No data',
  'spaStr.loadFailed': 'Failed to load',
  'spaStr.reload': 'Reload',
}

const first: MonitorLoad = { cpuRatio: '12.34%', memRatio: '45.60%', cpuCount: 4, threadCount: 8, usedMemory: '1.00G', totalMemorySize: '8.00G' }
const second: MonitorLoad = { cpuRatio: '56.78%', memRatio: '67.89%', cpuCount: 4, threadCount: 8, usedMemory: '2.00G', totalMemorySize: '8.00G' }
const disks: MonitorDisk[] = [
  { path: '<b>/</b>', used: '10G', total: '20G', percent: 50 },
  { path: '/data', used: '1G', total: '8G', percent: 12.5 },
]

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let wrapper: VueWrapper
let hidden = false

async function render(list: MonitorDisk[] = disks) {
  wrapper = mount(SystemCard, { props: { disks: list }, attachTo: document.body })
  await flushPromises()
}
const bar = (id: string) => wrapper.get(`[data-testid="${id}"]`)
const reloadButton = () => wrapper.find('[data-testid="load-reload"]')

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  setMessages(labels)
  fetchLoad.mockResolvedValue(first)
})
afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  setMessages({})
  document.body.innerHTML = ''
})

describe('SystemCard', () => {
  it('cpu section shows the ratio, cores and threads with a progressbar', async () => {
    await render()

    expect(wrapper.get('[data-testid="cpu-section"]').text()).toContain('CPU usage')
    expect(wrapper.get('[data-testid="cpu-detail"]').text()).toBe('( Cores:4 / Threads:8 )')
    expect(bar('cpu-progress').attributes()).toMatchObject({
      role: 'progressbar',
      'aria-valuenow': '12.34',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-label': 'CPU usage',
    })
  })

  it('memory section shows used and total with a progressbar', async () => {
    await render()

    expect(wrapper.get('[data-testid="mem-section"]').text()).toContain('Memory usage')
    expect(wrapper.get('[data-testid="mem-detail"]').text()).toBe('( Used:1.00G / Total:8.00G )')
    expect(bar('mem-progress').attributes()).toMatchObject({
      role: 'progressbar',
      'aria-valuenow': '45.6',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-label': 'Memory usage',
    })
  })

  it('updates to the next load one second after the previous response', async () => {
    fetchLoad.mockResolvedValueOnce(first).mockResolvedValue(second)
    await render()

    await vi.advanceTimersByTimeAsync(1000)

    expect(fetchLoad).toHaveBeenCalledTimes(2)
    expect(bar('cpu-progress').attributes('aria-valuenow')).toBe('56.78')
    expect(wrapper.get('[data-testid="mem-detail"]').text()).toBe('( Used:2.00G / Total:8.00G )')
  })

  it('disk rows show path, used and total literally with the percent as the value', async () => {
    await render()

    const rows = wrapper.findAll('[data-testid="disk-row"]')
    expect(rows.map((row) => row.get('[data-testid="disk-label"]').text())).toEqual(['<b>/</b> (10G / 20G)', '/data (1G / 8G)'])
    expect(wrapper.find('[data-testid="disk-section"] b').exists()).toBe(false)
    expect(rows.map((row) => row.get('[role="progressbar"]').attributes('aria-valuenow'))).toEqual(['50', '12.5'])
    expect(rows[1].get('[role="progressbar"]').attributes('aria-label')).toBe('/data (1G / 8G)')
  })

  it('disk header is only the title without empty brackets', async () => {
    await render()

    expect(wrapper.get('[data-testid="disk-header"]').text()).toBe('Disk usage')
  })

  it('empty disks show no data', async () => {
    await render([])

    expect(wrapper.findAll('[data-testid="disk-row"]')).toHaveLength(0)
    expect(wrapper.get('[data-testid="disk-empty"]').text()).toBe('No data')
  })

  it('load failure shows the error with reload and stops polling', async () => {
    fetchLoad.mockRejectedValue(new ApiError('bad'))
    await render()

    const alert = wrapper.get('[data-testid="load-error"]')
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('Failed to load')
    expect(reloadButton().text()).toBe('Reload')
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchLoad).toHaveBeenCalledTimes(1)
  })

  it('reload restarts polling after a failure', async () => {
    fetchLoad.mockRejectedValueOnce(new ApiError('')).mockResolvedValue(second)
    await render()

    await reloadButton().trigger('click')
    await flushPromises()

    expect(fetchLoad).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
    expect(bar('cpu-progress').attributes('aria-valuenow')).toBe('56.78')
  })

  it('reload shows only after failure and sends once on double click', async () => {
    // Arrange
    const pending = deferred<MonitorLoad>()
    fetchLoad.mockResolvedValueOnce(first).mockRejectedValueOnce(new ApiError('')).mockReturnValueOnce(pending.promise)
    await render()
    expect(reloadButton().exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchLoad).toHaveBeenCalledTimes(2)
    const button = reloadButton()
    expect(button.exists()).toBe(true)

    // Act
    ;(button.element as HTMLButtonElement).click()
    ;(button.element as HTMLButtonElement).click()
    await flushPromises()

    // Assert
    expect(fetchLoad).toHaveBeenCalledTimes(3)
    expect(reloadButton().exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchLoad).toHaveBeenCalledTimes(3)
  })

  it('session expiry shows no error', async () => {
    fetchLoad.mockRejectedValue(new SessionExpiredError(''))
    await render()

    expect(wrapper.find('[data-testid="load-error"]').exists()).toBe(false)
  })

  it('visibility change pauses and resumes polling', async () => {
    await render()
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))

    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchLoad).toHaveBeenCalledTimes(1)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchLoad).toHaveBeenCalledTimes(2)
  })

  it('unmount stops polling', async () => {
    await render()
    const mounted = wrapper
    wrapper = undefined as unknown as VueWrapper
    mounted.unmount()

    await vi.advanceTimersByTimeAsync(5000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchLoad).toHaveBeenCalledTimes(1)
  })
})
