import { flushPromises, mount } from '@vue/test-utils'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/i18n', () => ({
  t: (k: string) => (k === 'crowdsecGuardStr.country' ? '國家' : k),
  getLang: () => 'zh_TW',
}))
const { fetchBlocked, fetchActiveHttpServers, notifyError } = vi.hoisted(() => ({
  fetchBlocked: vi.fn(),
  fetchActiveHttpServers: vi.fn(),
  notifyError: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError }))
const blockedData = {
    rows: [
      { ip: '198.51.100.1', host: 'a.test', count: 1, lastTime: 1, statuses: { 403: 1 }, country: 'TW' },
      { ip: '198.51.100.2', host: 'b.test', count: 1, lastTime: 1, statuses: { 403: 1 }, country: null },
    ],
    hostSupported: true,
    truncated: false,
    readable: true,
    rowsTruncated: false,
    maxRows: 200,
}
vi.mock('./api', () => ({ fetchActiveHttpServers, fetchBlocked }))

import BlockedIps from './BlockedIps.vue'

beforeEach(() => {
  fetchBlocked.mockReset().mockResolvedValue(blockedData)
  fetchActiveHttpServers.mockReset().mockResolvedValue([{ id: 's1', name: 'site1' }])
  notifyError.mockReset()
})

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})

describe('BlockedIps country column', () => {
  it('rendersCountryColumnAfterIp', async () => {
    const w = mount(BlockedIps)
    await flushPromises()
    const heads = w.findAll('thead th').map((h) => h.text())
    expect(heads[0]).toBe('IP')
    expect(heads[1]).toBe('國家')
    const rows = w.findAll('tbody tr.ant-table-row')
    expect(rows[0].findAll('td')[1].text()).toBe('TW 台灣')
    expect(rows[1].findAll('td')[1].text()).toBe('—')
  })

  it('emits lookup with the row ip', async () => {
    const w = mount(BlockedIps)
    await flushPromises()
    await w.find('.blocked-lookup').trigger('click')
    expect(w.emitted('lookup')![0]).toEqual(['198.51.100.1'])
  })

  it('shows the unreadable, coverage and truncated notes', async () => {
    fetchBlocked.mockResolvedValue({ ...blockedData, readable: false, coverFrom: 1, coverTo: 2, rowsTruncated: true })
    const w = mount(BlockedIps)
    await flushPromises()
    expect(w.find('.blocked-unreadable').exists()).toBe(true)
    expect(w.find('.blocked-rows-truncated').exists()).toBe(true)
    expect(w.findAll('.blocked-cover').length).toBe(2)
  })

  it('shows the no-host note when host is not supported', async () => {
    fetchBlocked.mockResolvedValue({ ...blockedData, hostSupported: false })
    const w = mount(BlockedIps)
    await flushPromises()
    expect(w.text()).toContain('crowdsecGuardStr.noHostColumn')
  })

  it('reloads on refresh and reports failures', async () => {
    const w = mount(BlockedIps)
    await flushPromises()
    fetchBlocked.mockRejectedValueOnce(new Error('boom'))
    await w.find('.blocked-filters button').trigger('click')
    await flushPromises()
    expect(fetchBlocked).toHaveBeenCalledTimes(2)
    expect(notifyError).toHaveBeenCalledTimes(1)
  })

  it('does not query blocked rows when the site list fails', async () => {
    fetchActiveHttpServers.mockRejectedValue(new Error('no servers'))
    mount(BlockedIps)
    await flushPromises()
    expect(fetchBlocked).not.toHaveBeenCalled()
    expect(notifyError).toHaveBeenCalledTimes(1)
  })

  it('reloads when the time span changes', async () => {
    const w = mount(BlockedIps)
    await flushPromises()
    const select = w.findComponent({ name: 'ASelect' })
    select.vm.$emit('change')
    await flushPromises()
    expect(fetchBlocked).toHaveBeenCalledTimes(2)
  })
})
