import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { SessionExpiredError } from '../../shared/http'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/i18n', () => ({
  t: (k: string, ...args: unknown[]) => {
    if (k === 'crowdsecGuardStr.wafSelectEvent' || k === 'crowdsecGuardStr.wafSelected') return [k, ...args].join('|')
    return k === 'crowdsecGuardStr.country' ? '國家' : k
  },
  getLang: () => 'zh_TW',
}))

const { fetchWafEvents, fetchServers, fetchWafStatus, syncWaf, saveWafRetention, notifyError } = vi.hoisted(() => ({
  fetchWafEvents: vi.fn(),
  fetchServers: vi.fn(),
  fetchWafStatus: vi.fn(),
  syncWaf: vi.fn(),
  saveWafRetention: vi.fn(),
  notifyError: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError }))
vi.mock('./api', () => ({ fetchWafEvents, fetchServers, fetchWafStatus, syncWaf, saveWafRetention, previewTargets: vi.fn(), applyTargets: vi.fn() }))

import WafEventsTab from './WafEventsTab.vue'
import WafTargetDialog from './WafTargetDialog.vue'
import { formatTime } from './view'

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
})

const okStatus = { configured: true, retentionDays: 7, categories: ['vpatch'] }

beforeEach(() => {
  fetchWafEvents.mockReset().mockResolvedValue({ records: [], count: 0 })
  fetchServers.mockReset().mockResolvedValue([{ id: 's1', name: 'site1' }])
  fetchWafStatus.mockReset().mockResolvedValue(okStatus)
  syncWaf.mockReset().mockResolvedValue({ outcome: 'ok', added: 3 })
  saveWafRetention.mockReset().mockResolvedValue(undefined)
  notifyError.mockReset()
})

const ev = (id: string, ip: string, country: string | null) => ({
  id, eventTime: 1, ip, country, host: 'a.test', method: 'GET', uri: '/x', userAgent: 'ua', ruleSource: 'crs', action: 'block', message: null, rules: [],
})

describe('WafEventsTab country', () => {
  it('showsCountryUnderIpAndInExpandedRow', async () => {
    fetchWafEvents.mockResolvedValue({ records: [ev('1', '198.51.100.1', 'TW'), ev('2', '198.51.100.2', null)], count: 2 })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    const rows = w.findAll('tbody tr.ant-table-row')
    expect(rows[0].findAll('td')[3].find('.waf-ip-country').text()).toBe('TW 台灣')
    expect(rows[1].findAll('td')[3].find('.waf-ip-country').text()).toBe('—')

    const expanders = w.findAll('.ant-table-row-expand-icon')
    await expanders[0].trigger('click')
    await expanders[1].trigger('click')
    await flushPromises()
    const detail = w.findAll('.waf-detail-country').map((d) => d.text())
    expect(detail).toEqual(['TW 台灣', '—'])
    w.unmount()
  })
})

const withRules = (e: ReturnType<typeof ev>) => ({ ...e, rules: [{ ruleName: 'crowdsecurity/vpatch-x', ruleSource: 'vpatch', category: 'c', message: 'm' }] })

describe('WafEventsTab behaviour', () => {
  async function mountWith(records = [withRules(ev('1', '198.51.100.1', 'TW'))]) {
    fetchWafEvents.mockResolvedValue({ records, count: records.length })
    const w = mount(WafEventsTab, { attachTo: document.body })
    await flushPromises()
    return w
  }

  it('shows status notices', async () => {
    fetchWafStatus.mockResolvedValue({ configured: true, retentionDays: 7, categories: [], lastError: 'x', lastErrorAt: 1, gapFrom: 1, gapTo: 2 })
    const w = await mountWith()
    expect(w.find('.waf-notice-error').exists()).toBe(true)
    expect(w.find('.waf-notice-gap').exists()).toBe(true)
    w.unmount()
  })

  it('renders every gap notice', async () => {
    const gaps = [
      { from: 1_700_000_000_000, to: 1_700_000_600_000 },
      { from: 1_700_003_600_000, to: 1_700_004_200_000 },
    ]
    fetchWafStatus.mockResolvedValue({ configured: true, retentionDays: 7, categories: [], gaps })
    const w = await mountWith()
    expect(w.findAll('.waf-notice-gap')).toHaveLength(2)
    w.unmount()
  })

  it('looks up and tunes through the injected handlers', async () => {
    fetchWafEvents.mockResolvedValue({ records: [withRules(ev('1', '198.51.100.1', 'TW'))], count: 1 })
    const lookup = vi.fn()
    const tune = vi.fn()
    const w = mount(WafEventsTab, { attachTo: document.body, global: { provide: { lookupIp: lookup, tuneRule: tune } } })
    await flushPromises()
    await w.find('.waf-lookup').trigger('click')
    expect(lookup).toHaveBeenCalledWith('198.51.100.1')
    await w.find('.ant-table-row-expand-icon').trigger('click')
    await w.find('.waf-tune').trigger('click')
    expect(tune).toHaveBeenCalledWith('crowdsecurity/vpatch-x')
    w.unmount()
  })

  it('syncs now: success, warning and failure', async () => {
    const w = await mountWith()
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    expect(syncWaf).toHaveBeenCalledTimes(1)
    syncWaf.mockResolvedValueOnce({ outcome: 'busy', added: 0 })
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    syncWaf.mockRejectedValueOnce(new Error('x'))
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('saves the retention, rejecting invalid values', async () => {
    const w = await mountWith()
    await w.find('.waf-retention-save').trigger('click')
    await flushPromises()
    expect(saveWafRetention).toHaveBeenCalledWith(7)
    const input = w.find('.waf-retention input')
    await input.setValue('')
    await input.trigger('blur')
    await w.find('.waf-retention-save').trigger('click')
    await flushPromises()
    expect(saveWafRetention).toHaveBeenCalledTimes(1)
    await input.setValue('30')
    await input.trigger('blur')
    saveWafRetention.mockRejectedValueOnce(new Error('x'))
    await w.find('.waf-retention-save').trigger('click')
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('searches by ip and pages', async () => {
    const w = await mountWith()
    await w.find('.waf-ip input').setValue('198.51')
    await w.find('.waf-ip input').trigger('keydown.enter')
    await flushPromises()
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ ip: '198.51', page: 1 }))
    ;(w.findComponent({ name: 'ATable' }).props('pagination') as { onChange: (p: number) => void }).onChange(2)
    await flushPromises()
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    for (const select of w.findAllComponents({ name: 'ASelect' })) select.vm.$emit('change')
    await flushPromises()
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }))
    w.unmount()
  })

  it('shows load errors, but not for an expired session', async () => {
    fetchWafEvents.mockRejectedValueOnce(new Error('lapi'))
    const w = mount(WafEventsTab)
    await flushPromises()
    expect(w.find('.waf-error').text()).toContain('lapi')
    fetchWafEvents.mockRejectedValueOnce(new SessionExpiredError())
    await w.find('.waf-ip input').trigger('keydown.enter')
    await flushPromises()
    expect(w.find('.waf-error').exists()).toBe(false)
    fetchWafEvents.mockRejectedValueOnce('plain')
    await w.find('.waf-ip input').trigger('keydown.enter')
    await flushPromises()
    expect(w.find('.waf-error').text()).toContain('commonStr.errorInfo')
  })

  it('reports status and site list failures', async () => {
    fetchServers.mockRejectedValue(new Error('s'))
    fetchWafStatus.mockRejectedValue(new Error('st'))
    mount(WafEventsTab)
    await flushPromises()
    expect(notifyError).toHaveBeenCalledTimes(2)
  })
})

describe('WafEventsTab ip actions', () => {
  const A = '198.51.100.1'
  const B = '198.51.100.2'
  const ENTRIES = ['waf-ban-selected', 'waf-allow-selected', 'waf-paste', 'waf-ban-ip', 'waf-allow-ip']

  // 視窗本身由 WafTargetDialog.test.ts 驗，這裡只看它收到什麼
  async function mountRows() {
    fetchWafEvents.mockResolvedValue({ records: [ev('1', A, 'TW'), ev('2', B, null), ev('3', A, 'TW')], count: 60 })
    const w = mount(WafEventsTab, { attachTo: document.body, global: { stubs: { WafTargetDialog: true } } })
    await flushPromises()
    return w
  }
  function button(w: VueWrapper, name: string, row = 0) {
    const found = w.findAll<HTMLButtonElement>(`button.${name}`)
    expect(found.length, name).toBeGreaterThan(row)
    return found[row]
  }
  function dialog(w: VueWrapper) {
    const found = w.findComponent(WafTargetDialog)
    expect(found.exists(), 'WafTargetDialog').toBe(true)
    return found.props()
  }
  const boxes = (w: VueWrapper) => w.findAll<HTMLInputElement>('tbody .ant-table-selection-column input')
  const checkedRows = (w: VueWrapper) => boxes(w).map((b) => b.element.checked)
  const disabledEntries = (w: VueWrapper) => ENTRIES.filter((name) => button(w, name).element.disabled)
  async function check(w: VueWrapper, ...rows: number[]) {
    expect(boxes(w)).toHaveLength(3)
    for (const row of rows) await boxes(w)[row].setValue(true)
  }

  it('row buttons open dialog with that ip', async () => {
    const w = await mountRows()
    const allow = button(w, 'waf-allow-ip', 1)
    await allow.trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'allow', targets: B })
    expect(dialog(w).trigger).toBe(allow.element)
    await button(w, 'waf-ban-ip', 0).trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'ban', targets: A })
    w.unmount()
  })

  it('batch dedupes selected ips', async () => {
    const w = await mountRows()
    // 勾選順序刻意與列的順序相反
    await check(w, 2, 1, 0)
    expect(w.find('.waf-selected-count').text()).toBe('crowdsecGuardStr.wafSelected|3')
    const ban = button(w, 'waf-ban-selected')
    await ban.trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'ban', targets: `${A}\n${B}` })
    expect(dialog(w).trigger).toBe(ban.element)
    await button(w, 'waf-allow-selected').trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'allow', targets: `${A}\n${B}` })
    w.unmount()
  })

  it('paste opens an empty block dialog without a selection', async () => {
    const w = await mountRows()
    expect(w.find('.waf-selected-count').exists()).toBe(false)
    expect(disabledEntries(w)).toEqual(['waf-ban-selected', 'waf-allow-selected'])
    await button(w, 'waf-paste').trigger('click')
    expect(dialog(w)).toMatchObject({ open: true, action: 'ban', targets: '' })
    w.unmount()
  })

  // 每一頁都回同樣的列：要靠換頁或搜尋本身清空，不是因為那些列不見了
  async function expectCleared(w: VueWrapper, act: () => unknown) {
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual([])
    await act()
    await flushPromises()
    expect(checkedRows(w)).toEqual([false, false, false])
    expect(w.find('.waf-selected-count').exists()).toBe(false)
    expect(disabledEntries(w)).toEqual(['waf-ban-selected', 'waf-allow-selected'])
    w.unmount()
  }

  it('clearsSelectionOnPageChange', async () => {
    const w = await mountRows()
    await expectCleared(w, () => w.find('.ant-pagination-item-2').trigger('click'))
    expect(fetchWafEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
  })

  it('clears selection on search', async () => {
    const w = await mountRows()
    await expectCleared(w, () => w.find('.waf-ip input').trigger('keydown.enter'))
    expect(fetchWafEvents).toHaveBeenCalledTimes(2)
  })

  it('drops selected events that are gone after a reload', async () => {
    const w = await mountRows()
    await check(w, 0, 1)
    fetchWafEvents.mockResolvedValue({ records: [ev('4', '198.51.100.4', null), ev('2', B, null)], count: 60 })
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    expect(checkedRows(w)).toEqual([false, true])
    expect(w.find('.waf-selected-count').text()).toBe('crowdsecGuardStr.wafSelectedOne')
    await button(w, 'waf-ban-selected').trigger('click')
    expect(dialog(w).targets).toBe(B)
    w.unmount()
  })

  it('names the checkboxes and keeps the three header states', async () => {
    const w = await mountRows()
    await check(w)
    const all = w.find<HTMLInputElement>('thead .ant-table-selection-column input')
    const partial = () => w.find('thead .ant-checkbox-indeterminate').exists()
    expect(boxes(w)[1].attributes('aria-label')).toBe(`crowdsecGuardStr.wafSelectEvent|${B}|${formatTime(1)}`)
    expect([all.element.checked, partial()]).toEqual([false, false])
    await check(w, 1)
    expect([all.element.checked, partial()]).toEqual([false, true])
    await all.setValue(true)
    expect(checkedRows(w)).toEqual([true, true, true])
    expect([all.element.checked, partial()]).toEqual([true, false])
    expect(all.attributes('aria-label')).toBe('crowdsecGuardStr.wafSelectPage')
    w.unmount()
  })

  it('disables five entries when not configured', async () => {
    fetchWafStatus.mockResolvedValue({ ...okStatus, configured: false })
    const w = await mountRows()
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual(ENTRIES)
    expect(w.find('.waf-actions-unavailable').text()).toBe('crowdsecGuardStr.wafActionsUnavailable')
    w.unmount()
  })

  it('disables five entries when status reload fails', async () => {
    const w = await mountRows()
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual([])
    expect(w.find('.waf-actions-unavailable').exists()).toBe(false)
    fetchWafStatus.mockRejectedValueOnce(new Error('st'))
    await w.find('.waf-retention-save').trigger('click')
    await flushPromises()
    expect(disabledEntries(w)).toEqual(ENTRIES)
    expect(w.find('.waf-actions-unavailable').text()).toBe('crowdsecGuardStr.wafActionsUnavailable')
    expect(notifyError).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('ignores an older status failure that arrives late', async () => {
    let failOlder!: (err: Error) => void
    fetchWafStatus.mockReturnValueOnce(new Promise((_, reject) => { failOlder = reject }))
    const w = await mountRows()
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual([])
    failOlder(new Error('st'))
    await flushPromises()
    expect(disabledEntries(w)).toEqual([])
    expect(notifyError).not.toHaveBeenCalled()
    w.unmount()
  })

  it('ignores an older status success that arrives late', async () => {
    let finishOlder!: (value: typeof okStatus) => void
    fetchWafStatus
      .mockReturnValueOnce(new Promise((resolve) => { finishOlder = resolve }))
      .mockRejectedValueOnce(new Error('st'))
    const w = await mountRows()
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    await check(w, 0, 1)
    expect(disabledEntries(w)).toEqual(ENTRIES)
    finishOlder(okStatus)
    await flushPromises()
    expect(disabledEntries(w)).toEqual(ENTRIES)
    expect(w.find('.waf-actions-unavailable').exists()).toBe(true)
    w.unmount()
  })

  it('drops the selection when a reload fails', async () => {
    const w = await mountRows()
    await check(w, 0, 1)
    expect(w.find('.waf-selected-count').exists()).toBe(true)
    expect(button(w, 'waf-ban-selected').element.disabled).toBe(false)
    expect(button(w, 'waf-allow-selected').element.disabled).toBe(false)
    fetchWafEvents.mockRejectedValueOnce(new Error('lapi'))
    await w.find('.waf-sync').trigger('click')
    await flushPromises()
    expect(w.find('.waf-error').exists()).toBe(true)
    expect(w.find('.waf-selected-count').exists()).toBe(false)
    expect(button(w, 'waf-ban-selected').element.disabled).toBe(true)
    expect(button(w, 'waf-allow-selected').element.disabled).toBe(true)
    // 貼上仍可用：批次停用是因為沒有選取，不是狀態不可用
    expect(button(w, 'waf-paste').element.disabled).toBe(false)
    w.unmount()
  })

  it('waits for the first status without a warning', async () => {
    fetchWafStatus.mockReturnValue(new Promise(() => {}))
    const w = await mountRows()
    await check(w, 0)
    expect(disabledEntries(w)).toEqual(ENTRIES)
    expect(w.find('.waf-actions-unavailable').exists()).toBe(false)
    w.unmount()
  })
})
