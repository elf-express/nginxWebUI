import { flushPromises, mount } from '@vue/test-utils'
import { Modal, Popconfirm } from 'ant-design-vue'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionExpiredError } from '../../shared/http'

vi.mock('../../shared/i18n', () => ({
  t: (k: string) => ({ 'crowdsecGuardStr.country': '國家', 'crowdsecGuardStr.ipOrRange': 'IP / 網段' })[k] ?? k,
  getLang: () => 'zh_TW',
}))

const { fetchBans, banIp, unban, whitelistIp, notifyError } = vi.hoisted(() => ({
  fetchBans: vi.fn(),
  banIp: vi.fn(),
  unban: vi.fn(),
  whitelistIp: vi.fn(),
  notifyError: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError }))
vi.mock('./api', () => ({ fetchBans, banIp, unban, whitelistIp }))

import BlocklistTab from './BlocklistTab.vue'

const page = {
  records: [
    { id: 1, type: 'ban', scope: 'Ip', value: '198.51.100.1', origin: 'cscli', scenario: 'manual', duration: '4h', country: 'TW', createdAt: 1 },
    { id: 2, type: 'ban', scope: 'Range', value: '198.51.100.0/24', origin: 'cscli', scenario: 'manual', duration: '4h', country: null },
  ],
  count: 2,
  createdAvailable: false,
}

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})

beforeEach(() => {
  fetchBans.mockReset().mockResolvedValue(page)
  banIp.mockReset().mockResolvedValue(undefined)
  unban.mockReset().mockResolvedValue(undefined)
  whitelistIp.mockReset().mockResolvedValue({ denyAllow: 'added', crowdsec: 'ok', deleted: 1, rangesKept: 0, allowExact: true })
  notifyError.mockReset()
})

describe('BlocklistTab country column', () => {
  it('rendersCountryColumnAfterValue', async () => {
    const w = mount(BlocklistTab)
    await flushPromises()
    const heads = w.findAll('thead th').map((h) => h.text())
    expect(heads[0]).toBe('IP / 網段')
    expect(heads[1]).toBe('國家')
    const rows = w.findAll('tbody tr.ant-table-row')
    expect(rows[0].findAll('td')[1].text()).toBe('TW 台灣')
    expect(rows[1].findAll('td')[1].text()).toBe('—')
  })
})

describe('BlocklistTab actions', () => {
  it('switches scope and hides local-only actions', async () => {
    const w = mount(BlocklistTab)
    await flushPromises()
    expect(w.find('.bans-add').exists()).toBe(true)
    expect(w.find('.bans-unban').exists()).toBe(true)
    await w.findAll('.bans-scope input')[1].setValue(true)
    await flushPromises()
    expect(fetchBans).toHaveBeenLastCalledWith('community', '', 1, 20)
    expect(w.find('.bans-add').exists()).toBe(false)
    expect(w.find('.bans-unban').exists()).toBe(false)
  })

  it('searches and pages', async () => {
    const w = mount(BlocklistTab)
    await flushPromises()
    await w.find('.bans-search input').setValue('198.51')
    await w.find('.bans-search input').trigger('keydown.enter')
    await flushPromises()
    expect(fetchBans).toHaveBeenLastCalledWith('local', '198.51', 1, 20)
    const pager = w.findComponent({ name: 'ATable' })
    ;(pager.props('pagination') as { onChange: (p: number) => void }).onChange(2)
    await flushPromises()
    expect(fetchBans).toHaveBeenLastCalledWith('local', '198.51', 2, 20)
  })

  it('unbans and reloads, reports unban failure', async () => {
    const w = mount(BlocklistTab)
    await flushPromises()
    const confirms = w.findAllComponents(Popconfirm)
    // 第 0 個是 Ip 列的白名單，第 1 個是 Ip 列的解除
    confirms[1].vm.$emit('confirm')
    await flushPromises()
    expect(unban).toHaveBeenCalledWith(1)
    expect(fetchBans).toHaveBeenCalledTimes(2)
    unban.mockRejectedValueOnce(new Error('x'))
    w.findAllComponents(Popconfirm)[1].vm.$emit('confirm')
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
  })

  it('whitelists an ip, warning and failure paths', async () => {
    const w = mount(BlocklistTab)
    await flushPromises()
    w.findAllComponents(Popconfirm)[0].vm.$emit('confirm')
    await flushPromises()
    expect(whitelistIp).toHaveBeenCalledWith('198.51.100.1')
    whitelistIp.mockResolvedValueOnce({ denyAllow: 'added', crowdsec: 'failed', deleted: 0, rangesKept: 0, allowExact: true, error: 'e' })
    w.findAllComponents(Popconfirm)[0].vm.$emit('confirm')
    await flushPromises()
    whitelistIp.mockRejectedValueOnce(new Error('x'))
    w.findAllComponents(Popconfirm)[0].vm.$emit('confirm')
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
  })

  it('bans manually and reports failure', async () => {
    const w = mount(BlocklistTab, { attachTo: document.body })
    await flushPromises()
    await w.find('.bans-add').trigger('click')
    await flushPromises()
    const modal = w.findComponent(Modal)
    expect(modal.props('open')).toBe(true)
    await w.find('.bans-lookup').trigger('click')
    ;(w.vm as unknown as { banForm: { ip: string } }).banForm.ip = ' 203.0.113.9 '
    modal.vm.$emit('ok')
    await flushPromises()
    expect(banIp).toHaveBeenCalledWith('203.0.113.9', '4h', '')
    expect(modal.props('open')).toBe(false)
    banIp.mockRejectedValueOnce(new Error('x'))
    modal.vm.$emit('ok')
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('shows the error banner, but stays quiet when the session expired', async () => {
    fetchBans.mockRejectedValueOnce(new Error('lapi down'))
    const w = mount(BlocklistTab)
    await flushPromises()
    expect(w.find('.bans-error').text()).toContain('lapi down')
    fetchBans.mockRejectedValueOnce(new SessionExpiredError())
    await w.findAll('.bans-scope input')[1].setValue(true)
    await flushPromises()
    expect(w.find('.bans-error').exists()).toBe(false)
    fetchBans.mockRejectedValueOnce('plain')
    await w.findAll('.bans-scope input')[0].setValue(true)
    await flushPromises()
    expect(w.find('.bans-error').text()).toContain('commonStr.errorInfo')
  })
})
