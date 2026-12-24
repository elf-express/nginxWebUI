import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, Select, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { addAsnIntent, fetchAsnCatalog, fetchAsnSyncStatus, startAsnSync, suggestAsnCandidates } from '../api'
import { fmtTime } from '../asnView'
import type { AsMetaRow, AsnSyncStatus, Page } from '../types'
import AsnCatalog from './AsnCatalog.vue'

vi.mock('../api', () => ({
  addAsnIntent: vi.fn(), fetchAsnCatalog: vi.fn(), fetchAsnSyncStatus: vi.fn(), startAsnSync: vi.fn(), suggestAsnCandidates: vi.fn(),
}))
enableAutoUnmount(afterEach)

const SYNCED_AT = 1796700000000
const status = (extra: Partial<AsnSyncStatus> = {}): AsnSyncStatus =>
  ({ syncing: false, processed: 0, total: 25, lastSyncAt: SYNCED_AT, lastSyncError: '', ...extra })
const never = (extra: Partial<AsnSyncStatus> = {}) => status({ total: 0, lastSyncAt: null, ...extra })
const row = (asn: string, extra: Partial<AsMetaRow> = {}): AsMetaRow =>
  ({ asn, handle: `H${asn}`, description: `<b>d${asn}</b>`, countryCode: 'TW', category: 'hosting', ...extra })
const page = (records: AsMetaRow[], curr = 1, count = 25): Page<AsMetaRow> => ({ records, curr, count, limit: 10 })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

beforeEach(() => {
  setMessages({
    'asnStr.syncing': 'syncing {0}', 'asnStr.lastSync': 'last {0} ({1})', 'asnStr.syncFailed': 'failed {0}',
    'asnStr.pageInfo': 'page {0}/{1} total {2}', 'asnStr.suggestAdded': 'added {0}',
  })
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(addAsnIntent).mockReset().mockResolvedValue()
  vi.mocked(fetchAsnCatalog).mockReset().mockImplementation(async ({ curr }) => page([row('1'), row('2')], curr))
  vi.mocked(fetchAsnSyncStatus).mockReset().mockResolvedValue(status())
  vi.mocked(startAsnSync).mockReset().mockResolvedValue()
  vi.mocked(suggestAsnCandidates).mockReset().mockResolvedValue({ added: 3, scanned: 9, capped: true, max: 50 })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Props = InstanceType<typeof AsnCatalog>['$props']
async function catalog(props: Partial<Props> = {}) {
  const w = mount(AsnCatalog, { props: { profile: 'manual', duration: '24h', superAdmin: true, ...props } })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof catalog>>
const button = (w: W, name: string) => w.get<HTMLButtonElement>(`[data-action=${name}]`)
const disabled = (w: W, name: string) => button(w, name).element.disabled
async function click(w: W, name: string) {
  button(w, name).element.click()
  await flushPromises()
}
const statusText = (w: W) => w.get('[role=status]').text()
const cells = (w: W, index = 0) => w.findAll('tbody tr.ant-table-row')[index].findAll('td').map((td) => td.text())
const confirmOk = async (index = -1) => {
  await vi.mocked(Modal.confirm).mock.calls.at(index)![0].onOk!()
  await flushPromises()
}

it('never synced text', async () => {
  vi.mocked(fetchAsnSyncStatus).mockResolvedValue(never())
  vi.mocked(fetchAsnCatalog).mockResolvedValue(page([], 1, 0))
  const w = await catalog()
  expect(statusText(w)).toBe('asnStr.neverSynced')
  expect(w.get('[role=status]').attributes('aria-live')).toBe('polite')
  expect(w.get('tbody').text()).toBe('asnStr.neverSynced')
  expect(disabled(w, 'asn-sync')).toBe(false)
  // 同步過但查無結果：只顯示 --
  vi.mocked(fetchAsnSyncStatus).mockResolvedValue(status())
  const synced = await catalog()
  expect(statusText(synced)).toBe(`last ${fmtTime(SYNCED_AT)} (25)`)
  expect(synced.get('tbody').text()).toBe('--')
})

it('sync starts polls and reloads catalog', async () => {
  vi.useFakeTimers()
  vi.mocked(fetchAsnSyncStatus).mockResolvedValueOnce(never())
  const w = await catalog()
  vi.mocked(fetchAsnSyncStatus)
    .mockResolvedValueOnce(never({ syncing: true, processed: 5 })).mockResolvedValueOnce(never({ syncing: true, processed: 7 }))
    .mockResolvedValue(status())
  await click(w, 'asn-sync')
  expect(startAsnSync).toHaveBeenCalledTimes(1)
  expect(message.success).toHaveBeenCalledExactlyOnceWith('asnStr.syncStarted')
  expect(statusText(w)).toBe('syncing 5')
  expect(disabled(w, 'asn-sync')).toBe(true)
  expect(fetchAsnCatalog).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(2000)
  expect(statusText(w)).toBe('syncing 7')
  await vi.advanceTimersByTimeAsync(2000)
  expect(message.success).toHaveBeenLastCalledWith('asnStr.syncDone')
  expect(statusText(w)).toBe(`last ${fmtTime(SYNCED_AT)} (25)`)
  expect(disabled(w, 'asn-sync')).toBe(false)
  expect(fetchAsnCatalog).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(20000)
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(4)
  expect(message.success).toHaveBeenCalledTimes(2)
})

it('sync finished before the first poll still reloads', async () => {
  const w = await catalog()
  await click(w, 'asn-sync')
  expect(message.success).toHaveBeenLastCalledWith('asnStr.syncDone')
  expect(fetchAsnCatalog).toHaveBeenCalledTimes(2)
})

it('first sync shows rows as soon as they are written', async () => {
  vi.useFakeTimers()
  vi.mocked(fetchAsnSyncStatus)
    .mockResolvedValueOnce(never({ syncing: true })).mockResolvedValueOnce(never({ syncing: true, total: 500 }))
    .mockResolvedValue(never({ syncing: true, total: 900 }))
  await catalog()
  await vi.advanceTimersByTimeAsync(2000)
  expect(fetchAsnCatalog).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(4000)
  expect(fetchAsnCatalog).toHaveBeenCalledTimes(2)
})

it('sync rejected keeps tracking and button usable', async () => {
  vi.mocked(startAsnSync).mockRejectedValueOnce(new ApiError('busy'))
  const w = await catalog()
  await click(w, 'asn-sync')
  expect(message.error).toHaveBeenCalledExactlyOnceWith('busy')
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(2)
  expect(message.success).not.toHaveBeenCalled()
  expect(disabled(w, 'asn-sync')).toBe(false)
})

it('double click on sync sends once', async () => {
  const start = deferred<void>()
  vi.mocked(startAsnSync).mockReturnValueOnce(start.promise)
  const w = await catalog()
  const sync = button(w, 'asn-sync').element
  sync.click()
  sync.click()
  await flushPromises()
  expect(sync.disabled).toBe(true)
  expect(startAsnSync).toHaveBeenCalledTimes(1)
  start.resolve()
  await flushPromises()
  expect(sync.disabled).toBe(false)
})

it('sync failed shows error literally', async () => {
  vi.mocked(fetchAsnSyncStatus).mockResolvedValue(status({ lastSyncError: '<b>x</b>' }))
  const w = await catalog()
  expect(statusText(w)).toBe('failed <b>x</b>')
  expect(w.find('[role=status] b').exists()).toBe(false)
  expect(disabled(w, 'asn-sync')).toBe(false)
})

it('finished with error does not claim done', async () => {
  vi.useFakeTimers()
  vi.mocked(fetchAsnSyncStatus).mockResolvedValueOnce(status({ syncing: true })).mockResolvedValue(status({ lastSyncError: 'sync_failed' }))
  const w = await catalog()
  await vi.advanceTimersByTimeAsync(2000)
  expect(statusText(w)).toBe('failed sync_failed')
  expect(message.success).not.toHaveBeenCalled()
  expect(fetchAsnCatalog).toHaveBeenCalledTimes(2)
})

it('status failure during sync frees the button and offers reload', async () => {
  vi.useFakeTimers()
  vi.mocked(fetchAsnSyncStatus).mockResolvedValueOnce(status({ syncing: true, processed: 5 })).mockRejectedValueOnce(new ApiError('', 502))
  const w = await catalog()
  expect(disabled(w, 'asn-sync')).toBe(true)
  await vi.advanceTimersByTimeAsync(2000)
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  expect(statusText(w)).toBe('')
  expect(disabled(w, 'asn-sync')).toBe(false)
  vi.mocked(fetchAsnSyncStatus).mockResolvedValue(status())
  await click(w, 'asn-catalog-reload')
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(message.success).toHaveBeenCalledExactlyOnceWith('asnStr.syncDone')
})

it.each(['unmount', 'pagehide'])('%s stops polling even with a request in flight', async (how) => {
  vi.useFakeTimers()
  const pending = deferred<AsnSyncStatus>()
  vi.mocked(fetchAsnSyncStatus).mockResolvedValueOnce(status({ syncing: true, processed: 5 })).mockReturnValueOnce(pending.promise)
  const w = await catalog()
  await vi.advanceTimersByTimeAsync(2000)
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(2)
  if (how === 'unmount') w.unmount()
  else window.dispatchEvent(new Event('pagehide'))
  pending.resolve(status({ syncing: true, processed: 8 }))
  await vi.advanceTimersByTimeAsync(20000)
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(2)
  expect(fetchAsnCatalog).toHaveBeenCalledTimes(1)
  if (how === 'pagehide') expect(statusText(w)).toBe('syncing 5')
})

it('request aborted by pagehide is not an error', async () => {
  const pending = deferred<AsnSyncStatus>()
  vi.mocked(fetchAsnSyncStatus).mockReturnValueOnce(pending.promise)
  const w = await catalog()
  window.dispatchEvent(new Event('pagehide'))
  pending.reject(new TypeError('Failed to fetch'))
  await flushPromises()
  expect(w.find('.ant-alert-error').exists()).toBe(false)
})

it('sync started before unmount does not poll afterwards', async () => {
  const start = deferred<void>()
  vi.mocked(startAsnSync).mockReturnValueOnce(start.promise)
  const w = await catalog()
  await click(w, 'asn-sync')
  w.unmount()
  start.resolve()
  await flushPromises()
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(1)
})

it('back from bfcache resumes polling', async () => {
  vi.mocked(fetchAsnSyncStatus).mockResolvedValueOnce(status({ syncing: true, processed: 5 }))
  const w = await catalog()
  window.dispatchEvent(new Event('pagehide'))
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
  await flushPromises()
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(1)
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  await flushPromises()
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(2)
  expect(message.success).toHaveBeenCalledExactlyOnceWith('asnStr.syncDone')
  expect(disabled(w, 'asn-sync')).toBe(false)
})

it('sync button recovers when the status reply is unusable', async () => {
  const w = await catalog()
  const errorHandler = vi.fn()
  w.vm.$.appContext.config.errorHandler = errorHandler
  vi.mocked(fetchAsnSyncStatus).mockResolvedValueOnce(undefined as never)
  await click(w, 'asn-sync')
  expect(errorHandler).toHaveBeenCalledTimes(1)
  expect(disabled(w, 'asn-sync')).toBe(false)
})

it('resume leaves a single polling chain', async () => {
  vi.useFakeTimers()
  vi.mocked(fetchAsnSyncStatus).mockResolvedValue(status({ syncing: true }))
  const w = await catalog()
  // 沒有先收到 pagehide：舊的輪詢還在跑
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  await vi.advanceTimersByTimeAsync(0)
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(2000)
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(3)
  w.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('columns and page info', async () => {
  vi.mocked(fetchAsnCatalog).mockImplementation(async ({ curr }) =>
    page([row('1'), { asn: '2' } as AsMetaRow], curr))
  const w = await catalog()
  expect(w.findAll('thead th').map((th) => th.text())).toEqual([
    'asnStr.asn', 'asnStr.handle', 'asnStr.description', 'asnStr.country', 'asnStr.category', 'commonStr.operation',
  ])
  expect(cells(w)).toEqual(['1', 'H1', '<b>d1</b>', 'TW', 'hosting', 'asnStr.addIntent'])
  expect(w.find('td b').exists()).toBe(false)
  expect(cells(w, 1)).toEqual(['2', '', '', '', '', 'asnStr.addIntent'])
  expect(w.get('.asn-page-info').text()).toBe('page 1/3 total 25')
  expect([button(w, 'asn-prev').text(), button(w, 'asn-next').text()]).toEqual(['asnStr.prevPage', 'asnStr.nextPage'])
  expect([disabled(w, 'asn-prev'), disabled(w, 'asn-next')]).toEqual([true, false])
  await click(w, 'asn-next')
  expect(fetchAsnCatalog).toHaveBeenLastCalledWith({ curr: 2, q: '', category: '', countryCode: '' })
  expect(w.get('.asn-page-info').text()).toBe('page 2/3 total 25')
  await click(w, 'asn-next')
  expect([disabled(w, 'asn-prev'), disabled(w, 'asn-next')]).toEqual([false, true])
  await click(w, 'asn-prev')
  expect(w.get('.asn-page-info').text()).toBe('page 2/3 total 25')
})

it('country uppercased search resets page', async () => {
  const w = await catalog()
  await click(w, 'asn-next')
  const country = w.get('input.asn-country')
  expect(country.attributes('maxlength')).toBe('2')
  await country.setValue('tw')
  await country.trigger('keydown', { key: 'Enter', keyCode: 13 })
  await flushPromises()
  expect(fetchAsnCatalog).toHaveBeenLastCalledWith({ curr: 1, q: '', category: '', countryCode: 'TW' })
  const keyword = w.get('input.asn-keyword')
  await keyword.setValue(' cloud ')
  await keyword.trigger('keydown', { key: 'Enter', keyCode: 13 })
  await flushPromises()
  expect(fetchAsnCatalog).toHaveBeenLastCalledWith({ curr: 1, q: 'cloud', category: '', countryCode: 'TW' })
  // 還沒按搜尋的內容不影響翻頁
  await keyword.setValue('other')
  await click(w, 'asn-next')
  expect(fetchAsnCatalog).toHaveBeenLastCalledWith({ curr: 2, q: 'cloud', category: '', countryCode: 'TW' })
  await click(w, 'asn-search')
  expect(fetchAsnCatalog).toHaveBeenLastCalledWith({ curr: 1, q: 'other', category: '', countryCode: 'TW' })
})

it('category options', async () => {
  const w = await catalog()
  const select = w.getComponent(Select)
  expect((select.props('options') as { value: string; label: string }[]).map((o) => [o.value, o.label])).toEqual([
    ['', 'asnStr.allCategories'], ['hosting', 'hosting'], ['isp', 'isp'], ['business', 'business'],
    ['education_research', 'education_research'], ['government_admin', 'government_admin'],
  ])
  expect(select.text()).toContain('asnStr.allCategories')
  select.vm.$emit('update:value', 'isp')
  await click(w, 'asn-search')
  expect(fetchAsnCatalog).toHaveBeenLastCalledWith({ curr: 1, q: '', category: 'isp', countryCode: '' })
})

it('slow older page does not replace a newer search', async () => {
  const slow = deferred<Page<AsMetaRow>>()
  const w = await catalog()
  vi.mocked(fetchAsnCatalog).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page([row('77')], 1, 1))
  await click(w, 'asn-next')
  // 讀取中不能翻頁，否則會拿舊頁碼去翻新的搜尋結果
  expect(disabled(w, 'asn-next')).toBe(true)
  await w.get('input.asn-keyword').setValue('new')
  await click(w, 'asn-search')
  slow.resolve(page([row('99')], 2))
  await flushPromises()
  expect(cells(w)[0]).toBe('77')
  expect(w.get('.asn-page-info').text()).toBe('page 1/1 total 1')
})

it('catalog failure shows errorInfo and reload', async () => {
  const w = await catalog()
  vi.mocked(fetchAsnCatalog).mockRejectedValueOnce(new ApiError('', 500))
  await click(w, 'asn-next')
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  expect(button(w, 'asn-catalog-reload').text()).toBe('spaStr.reload')
  await click(w, 'asn-catalog-reload')
  expect(fetchAsnCatalog).toHaveBeenLastCalledWith({ curr: 2, q: '', category: '', countryCode: '' })
  expect(fetchAsnSyncStatus).toHaveBeenCalledTimes(1)
  expect(w.find('.ant-alert-error').exists()).toBe(false)
})

it('row add intent disabled in light', async () => {
  const w = await catalog({ profile: 'light' })
  expect(w.findAll<HTMLButtonElement>('[data-action=asn-add-row]').map((b) => b.element.disabled)).toEqual([true, true])
  await w.setProps({ profile: 'manual', duration: ' ' })
  expect(w.findAll<HTMLButtonElement>('[data-action=asn-add-row]').map((b) => b.element.disabled)).toEqual([false, false])
})

it('row add sends once and failure keeps it usable', async () => {
  const add = deferred<void>()
  vi.mocked(addAsnIntent).mockReturnValueOnce(add.promise).mockRejectedValueOnce(new ApiError('dup'))
  const w = await catalog({ duration: ' ' })
  const first = button(w, 'asn-add-row').element
  first.click()
  first.click()
  await flushPromises()
  expect(first.disabled).toBe(true)
  expect(w.findAll<HTMLButtonElement>('[data-action=asn-add-row]')[1].element.disabled).toBe(false)
  expect(addAsnIntent).toHaveBeenCalledExactlyOnceWith('1', '24h')
  add.resolve()
  await flushPromises()
  expect(message.success).toHaveBeenCalledExactlyOnceWith('commonStr.success')
  expect(w.emitted('intents-changed')).toHaveLength(1)
  await click(w, 'asn-add-row')
  expect(message.error).toHaveBeenCalledExactlyOnceWith('dup')
  expect(w.emitted('intents-changed')).toHaveLength(1)
  expect(first.disabled).toBe(false)
})

it('suggest only strict and shows added capped', async () => {
  const manual = await catalog()
  expect(manual.find('[data-action=asn-suggest]').exists()).toBe(false)
  const w = await catalog({ profile: 'strict' })
  expect(button(w, 'asn-suggest').text()).toBe('asnStr.suggestHosting')
  await click(w, 'asn-suggest')
  expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({ content: 'asnStr.suggestConfirm' }))
  expect(suggestAsnCandidates).not.toHaveBeenCalled()
  await confirmOk()
  expect(message.success).toHaveBeenLastCalledWith('added 3 asnStr.suggestCapped')
  expect(w.emitted('intents-changed')).toHaveLength(1)
  vi.mocked(suggestAsnCandidates).mockResolvedValue({ added: 0, scanned: 9, capped: false, max: 50 })
  await click(w, 'asn-suggest')
  await confirmOk()
  expect(message.success).toHaveBeenLastCalledWith('added 0')
})

it('stacked suggest confirms send once and stay usable after failure', async () => {
  const run = deferred<never>()
  vi.mocked(suggestAsnCandidates).mockReturnValueOnce(run.promise)
  const w = await catalog({ profile: 'strict' })
  await click(w, 'asn-suggest')
  await click(w, 'asn-suggest')
  void confirmOk(0)
  await flushPromises()
  expect(disabled(w, 'asn-suggest')).toBe(true)
  run.reject(new ApiError('no'))
  await flushPromises()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('no')
  expect(disabled(w, 'asn-suggest')).toBe(false)
  await confirmOk(1)
  expect(suggestAsnCandidates).toHaveBeenCalledTimes(1)
  await click(w, 'asn-suggest')
  await confirmOk()
  expect(suggestAsnCandidates).toHaveBeenCalledTimes(2)
})

it('limited hides sync suggest and add', async () => {
  const w = await catalog({ profile: 'strict', superAdmin: false })
  for (const name of ['asn-sync', 'asn-suggest', 'asn-add-row']) expect(w.find(`[data-action=${name}]`).exists()).toBe(false)
  expect(statusText(w)).toContain('last ')
  await click(w, 'asn-next')
  expect(w.get('.asn-page-info').text()).toBe('page 2/3 total 25')
  await click(w, 'asn-search')
  expect(fetchAsnCatalog).toHaveBeenLastCalledWith({ curr: 1, q: '', category: '', countryCode: '' })
})
