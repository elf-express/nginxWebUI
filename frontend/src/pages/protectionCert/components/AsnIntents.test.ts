import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { addAsnIntent, fetchAsnIntents, pushAsnIntent, revokeAsnIntent } from '../api'
import { fmtTime } from '../asnView'
import type { AsBlockIntentRow } from '../types'
import AsnIntents from './AsnIntents.vue'

vi.mock('../api', () => ({ addAsnIntent: vi.fn(), fetchAsnIntents: vi.fn(), pushAsnIntent: vi.fn(), revokeAsnIntent: vi.fn() }))
enableAutoUnmount(afterEach)

const PUSHED_AT = 1796700000000
// snack4 不輸出 null 的鍵，所以第一筆沒有 lastPushAt、lastError
const rows = () => [
  { id: 'i1', asn: '13335', status: 'pending', duration: '24h' },
  { id: 'i2', asn: '64500', status: 'failed', duration: '30m', lastPushAt: PUSHED_AT, lastError: '<b>e</b>' },
] as AsBlockIntentRow[]
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

beforeEach(() => {
  setMessages({})
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  for (const kind of ['success', 'warning', 'error'] as const) vi.spyOn(message, kind).mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(fetchAsnIntents).mockReset().mockImplementation(async () => rows())
  for (const fn of [addAsnIntent, pushAsnIntent, revokeAsnIntent]) vi.mocked(fn).mockReset().mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const AModal = {
  props: ['open', 'title'], emits: ['cancel'],
  template: '<div v-if="open" class="dlg"><h3>{{ title }}</h3><slot /><footer><slot name="footer" /></footer></div>',
}
type Props = InstanceType<typeof AsnIntents>['$props']
async function intents(props: Partial<Props> = {}) {
  const w = mount(AsnIntents, {
    props: {
      profile: 'manual', crowdsecConfigured: true, superAdmin: true, version: 0, duration: '24h',
      'onUpdate:duration': (duration: string) => { void w.setProps({ duration }) }, ...props,
    },
    global: { stubs: { AModal } },
  })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof intents>>
const buttons = (w: W, name: string) => w.findAll<HTMLButtonElement>(`[data-action=${name}]`).map((b) => b.element)
async function click(w: W, name: string, index = 0) {
  buttons(w, name)[index].click()
  await flushPromises()
}
const cells = (w: W, index: number) => w.findAll('tbody tr.ant-table-row')[index].findAll('td').map((td) => td.text())
const confirmOk = async (index = -1) => {
  await vi.mocked(Modal.confirm).mock.calls.at(index)![0].onOk!()
  await flushPromises()
}
async function openAdd(w: W, asn: string) {
  await click(w, 'asn-add-intent')
  await w.get('.dlg input').setValue(asn)
}
const okButton = (w: W) => w.get<HTMLButtonElement>('.dlg footer button').element

it('default duration 24h', async () => {
  const w = await intents()
  const duration = w.get<HTMLInputElement>('input.asn-duration')
  expect(duration.element.value).toBe('24h')
  expect(duration.attributes()).toMatchObject({ placeholder: 'asnStr.durationPlaceholder', 'aria-label': 'asnStr.duration' })
  await duration.setValue(' ')
  await openAdd(w, '1')
  okButton(w).click()
  await flushPromises()
  expect(addAsnIntent).toHaveBeenCalledExactlyOnceWith('1', '24h')
})

it('add intent validates digits', async () => {
  const w = await intents()
  expect(buttons(w, 'asn-add-intent')[0].disabled).toBe(false)
  await openAdd(w, 'AS1')
  expect(w.get('.dlg h3').text()).toBe('asnStr.addIntent')
  okButton(w).click()
  await flushPromises()
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('asnStr.invalidAsn')
  await w.get('.dlg input').setValue('')
  okButton(w).click()
  await flushPromises()
  expect(message.warning).toHaveBeenCalledTimes(2)
  expect(addAsnIntent).not.toHaveBeenCalled()
  expect(w.find('.dlg').exists()).toBe(true)
  await w.setProps({ profile: 'light' })
  expect(buttons(w, 'asn-add-intent')[0].disabled).toBe(true)
})

it('add sends asn duration note', async () => {
  // note='' 由 api.test.ts 的 addAsnIntent sends empty note 驗
  const w = await intents()
  await w.get('input.asn-duration').setValue('48h')
  await openAdd(w, ' 13335 ')
  await w.get('.dlg input').trigger('keydown', { key: 'Enter', keyCode: 13 })
  await flushPromises()
  expect(addAsnIntent).toHaveBeenCalledExactlyOnceWith('13335', '48h')
  expect(w.find('.dlg').exists()).toBe(false)
  expect(fetchAsnIntents).toHaveBeenCalledTimes(2)
  await click(w, 'asn-add-intent')
  expect(w.get<HTMLInputElement>('.dlg input').element.value).toBe('')
})

it('add sends once cannot close while sending and stays open on failure', async () => {
  const add = deferred<void>()
  vi.mocked(addAsnIntent).mockReturnValueOnce(add.promise)
  const w = await intents()
  await openAdd(w, '13335')
  const ok = okButton(w)
  ok.click()
  ok.click()
  await flushPromises()
  await w.findAll('.dlg footer button')[1].trigger('click')
  expect(w.find('.dlg').exists()).toBe(true)
  expect(addAsnIntent).toHaveBeenCalledTimes(1)
  add.reject(new ApiError('dup'))
  await flushPromises()
  expect(message.error).toHaveBeenCalledExactlyOnceWith('dup')
  expect(w.get<HTMLInputElement>('.dlg input').element.value).toBe('13335')
  ok.click()
  await flushPromises()
  expect(addAsnIntent).toHaveBeenCalledTimes(2)
  expect(w.find('.dlg').exists()).toBe(false)
  await click(w, 'asn-add-intent')
  await w.findAll('.dlg footer button')[1].trigger('click')
  expect(w.find('.dlg').exists()).toBe(false)
})

it('push disabled without crowdsec or in light', async () => {
  const states = async (props: Partial<Props>) => {
    const w = await intents(props)
    return [buttons(w, 'asn-push')[0].disabled, buttons(w, 'asn-revoke')[0].disabled]
  }
  expect(await states({})).toEqual([false, false])
  expect(await states({ profile: 'strict' })).toEqual([false, false])
  expect(await states({ crowdsecConfigured: false })).toEqual([true, false])
  expect(await states({ profile: 'light' })).toEqual([true, false])
})

it('revoke without crowdsec only blocks pushed rows', async () => {
  // 七種列：沒有 lastPushAt 鍵的 pending（undefined）與 lastPushAt 為 null 的 pending 都算沒推送過
  const seven = [
    { id: 'c', asn: '1', status: 'candidate', duration: '24h', lastPushAt: null },
    { id: 'p0', asn: '2', status: 'pending', duration: '24h' },
    { id: 'pn', asn: '3', status: 'pending', duration: '24h', lastPushAt: null },
    { id: 'r', asn: '4', status: 'revoked', duration: '24h', lastPushAt: null },
    { id: 'pp', asn: '5', status: 'pending', duration: '24h', lastPushAt: PUSHED_AT },
    { id: 'a', asn: '6', status: 'active', duration: '24h', lastPushAt: PUSHED_AT },
    { id: 'f', asn: '7', status: 'failed', duration: '24h', lastPushAt: null },
  ] as AsBlockIntentRow[]
  vi.mocked(fetchAsnIntents).mockReset().mockImplementation(async () => seven.map((row) => ({ ...row })))
  const revokeStates = (w: W) => buttons(w, 'asn-revoke').map((b) => b.disabled)
  const w = await intents({ crowdsecConfigured: false })
  expect(buttons(w, 'asn-revoke')).toHaveLength(7)
  expect(revokeStates(w)).toEqual([false, false, false, false, true, true, true])
  expect(buttons(w, 'asn-push').map((b) => b.disabled)).toEqual(Array(7).fill(true))
  await w.setProps({ profile: 'light' })
  expect(revokeStates(w)).toEqual([false, false, false, false, true, true, true])
  // 從沒推送過的列可撤銷，送出期間該列停用
  const revoke = deferred<void>()
  vi.mocked(revokeAsnIntent).mockReturnValueOnce(revoke.promise)
  await click(w, 'asn-revoke', 0)
  expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({ content: 'commonStr.confirmDel' }))
  expect(revokeAsnIntent).not.toHaveBeenCalled()
  void confirmOk()
  await flushPromises()
  expect(revokeAsnIntent).toHaveBeenCalledExactlyOnceWith('c')
  expect(revokeStates(w)).toEqual([true, false, false, false, true, true, true])
  revoke.resolve()
  await flushPromises()
  expect(revokeStates(w)).toEqual([false, false, false, false, true, true, true])
  // 已設定 CrowdSec：全部可按
  const configured = await intents({ crowdsecConfigured: true })
  expect(revokeStates(configured)).toEqual(Array(7).fill(false))
})

it('push disables while sending', async () => {
  const push = deferred<void>()
  vi.mocked(pushAsnIntent).mockReturnValueOnce(push.promise).mockRejectedValueOnce(new ApiError('lapi'))
  const w = await intents()
  const [first, second] = buttons(w, 'asn-push')
  first.click()
  first.click()
  await flushPromises()
  expect([first.disabled, second.disabled]).toEqual([true, false])
  expect(pushAsnIntent).toHaveBeenCalledExactlyOnceWith('i1')
  push.resolve()
  await flushPromises()
  expect(message.success).toHaveBeenCalledExactlyOnceWith('commonStr.success')
  expect(fetchAsnIntents).toHaveBeenCalledTimes(2)
  expect(first.disabled).toBe(false)
  // 失敗也重讀，按鈕恢復
  await click(w, 'asn-push', 1)
  expect(message.error).toHaveBeenCalledExactlyOnceWith('lapi')
  expect(fetchAsnIntents).toHaveBeenCalledTimes(3)
  expect(second.disabled).toBe(false)
})

it('revoke confirms confirmDel', async () => {
  const w = await intents()
  await click(w, 'asn-revoke', 1)
  expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({ content: 'commonStr.confirmDel' }))
  expect(revokeAsnIntent).not.toHaveBeenCalled()
  await confirmOk()
  expect(revokeAsnIntent).toHaveBeenCalledExactlyOnceWith('i2')
  expect(message.success).toHaveBeenCalledExactlyOnceWith('commonStr.success')
  expect(fetchAsnIntents).toHaveBeenCalledTimes(2)
})

it('stacked revoke confirms send once and failure reloads', async () => {
  const revoke = deferred<void>()
  vi.mocked(revokeAsnIntent).mockReturnValueOnce(revoke.promise)
  const w = await intents()
  await click(w, 'asn-revoke')
  await click(w, 'asn-revoke')
  void confirmOk(0)
  await flushPromises()
  expect(buttons(w, 'asn-revoke').map((b) => b.disabled)).toEqual([true, false])
  revoke.reject(new ApiError('lapi'))
  await flushPromises()
  await confirmOk(1)
  expect(revokeAsnIntent).toHaveBeenCalledTimes(1)
  expect(message.error).toHaveBeenCalledExactlyOnceWith('lapi')
  expect(fetchAsnIntents).toHaveBeenCalledTimes(2)
  await click(w, 'asn-revoke')
  await confirmOk()
  expect(revokeAsnIntent).toHaveBeenCalledTimes(2)
})

const rowStates = (w: W) => [0, 1].map((i) => [buttons(w, 'asn-push')[i].disabled, buttons(w, 'asn-revoke')[i].disabled])

it('push in flight blocks revoke on the same row only', async () => {
  const push = deferred<void>()
  vi.mocked(pushAsnIntent).mockReturnValueOnce(push.promise)
  const w = await intents()
  await click(w, 'asn-push')
  expect(rowStates(w)).toEqual([[true, true], [false, false]])
  await click(w, 'asn-revoke', 1)
  await confirmOk()
  expect(revokeAsnIntent).toHaveBeenCalledExactlyOnceWith('i2')
  expect(rowStates(w)).toEqual([[true, true], [false, false]])
  push.reject(new ApiError('lapi'))
  await flushPromises()
  expect(rowStates(w)).toEqual([[false, false], [false, false]])
  await click(w, 'asn-revoke')
  await confirmOk()
  expect(revokeAsnIntent).toHaveBeenLastCalledWith('i1')
})

it('revoke confirm opened before the push does not send while pushing', async () => {
  const push = deferred<void>()
  vi.mocked(pushAsnIntent).mockReturnValueOnce(push.promise)
  const w = await intents()
  await click(w, 'asn-revoke')
  await click(w, 'asn-push')
  await confirmOk()
  expect(revokeAsnIntent).not.toHaveBeenCalled()
  push.resolve()
  await flushPromises()
  await click(w, 'asn-revoke')
  await confirmOk()
  expect(revokeAsnIntent).toHaveBeenCalledExactlyOnceWith('i1')
})

it('revoke in flight blocks push on the same row only', async () => {
  const revoke = deferred<void>()
  vi.mocked(revokeAsnIntent).mockReturnValueOnce(revoke.promise)
  const w = await intents()
  const push = buttons(w, 'asn-push')[0]
  await click(w, 'asn-revoke')
  // 同一個 tick 內先確認撤銷再按推送：按鈕還沒停用，要靠 run 本身擋
  void confirmOk()
  push.click()
  await flushPromises()
  expect(pushAsnIntent).not.toHaveBeenCalled()
  expect(rowStates(w)).toEqual([[true, true], [false, false]])
  await click(w, 'asn-push', 1)
  expect(pushAsnIntent).toHaveBeenCalledExactlyOnceWith('i2')
  revoke.reject(new ApiError('lapi'))
  await flushPromises()
  expect(rowStates(w)).toEqual([[false, false], [false, false]])
})

it('last push format and dash', async () => {
  const w = await intents()
  expect(w.findAll('thead th').map((th) => th.text())).toEqual([
    'asnStr.asn', 'asnStr.status', 'asnStr.duration', 'asnStr.lastPush', 'asnStr.error', 'commonStr.operation',
  ])
  expect(cells(w, 0)).toEqual(['13335', 'pending', '24h', '--', '', 'asnStr.pushasnStr.revoke'])
  expect(cells(w, 1)).toEqual(['64500', 'failed', '30m', fmtTime(PUSHED_AT), '<b>e</b>', 'asnStr.pushasnStr.revoke'])
  expect(w.find('td b').exists()).toBe(false)
})

it('version change reloads and older reply is ignored', async () => {
  const slow = deferred<AsBlockIntentRow[]>()
  const w = await intents()
  vi.mocked(fetchAsnIntents).mockReturnValueOnce(slow.promise).mockResolvedValueOnce([])
  await w.setProps({ version: 1 })
  await w.setProps({ version: 2 })
  await flushPromises()
  slow.resolve(rows())
  await flushPromises()
  expect(fetchAsnIntents).toHaveBeenCalledTimes(3)
  expect(w.findAll('tbody tr.ant-table-row')).toHaveLength(0)
})

it('intents failure shows errorInfo and reload', async () => {
  vi.mocked(fetchAsnIntents).mockRejectedValueOnce(new ApiError('', 500)).mockResolvedValueOnce(undefined as never)
  const w = await intents()
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  await click(w, 'asn-intents-reload')
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(w.get('tbody').text()).toContain('commonStr.noData')
})

it('limited hides add push revoke', async () => {
  const w = await intents({ superAdmin: false })
  for (const name of ['asn-add-intent', 'asn-push', 'asn-revoke']) expect(buttons(w, name)).toHaveLength(0)
  expect(cells(w, 0)).toEqual(['13335', 'pending', '24h', '--', '', ''])
})
