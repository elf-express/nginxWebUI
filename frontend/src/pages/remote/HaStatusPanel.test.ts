import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { cancelRequest, disableHa, fetchHaStatus, type HaResult } from './haApi'
import {
  confirmedStatus, dualStatus, enabledStatus, enablingStatus, incomingStatus, lostNode, MEASURED_AT, offStatus, pendingStatus,
  PRIMARY_IP, primaryNode, STANDBY_IP, standbyDownStatus, standbyNode, VIP,
} from './haStatus.fixture'
import type { HaNode, HaStatus, HaSync } from './types'
import HaStatusPanel from './HaStatusPanel.vue'

vi.mock('./haApi', () => ({ fetchHaStatus: vi.fn(), cancelRequest: vi.fn(), disableHa: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  vi.resetAllMocks()
  // 只換輪詢用的計時器，ant 與 flushPromises 照常
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  document.body.innerHTML = ''
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  // 只有帶參數的鍵需要字串，其他鍵 t() 原樣回傳
  setMessages(Object.fromEntries([
    'haImpact', 'haIncomingHint', 'haHeartbeatOn', 'haHeartbeatOff', 'haHeartbeatCenterOn', 'haHeartbeatCenterOff', 'haSeconds',
    'haLastUpdate', 'haStandbyDown', 'haPendingHint', 'haExpiredLocal',
  ].map(key => ['remoteStr.' + key, `${key} <{0}>`])))
  vi.mocked(cancelRequest).mockResolvedValue({ kind: 'ok' })
  vi.mocked(disableHa).mockResolvedValue({ kind: 'ok' })
})

const LABELS = {
  'ha-request': 'remoteStr.haSetPrimary', 'ha-cancel-request': 'remoteStr.haCancelRequest',
  'ha-confirm': 'remoteStr.haConfirmRequest', 'ha-disable': 'remoteStr.haDisable',
}
const refused = (msg = '不能這樣做'): HaResult => ({ kind: 'refused', msg, fields: {} })
const reads = () => vi.mocked(fetchHaStatus).mock.calls.length

async function panel(status: HaStatus | Error) {
  if (status instanceof Error) vi.mocked(fetchHaStatus).mockRejectedValue(status)
  else vi.mocked(fetchHaStatus).mockResolvedValue(status)
  const w = mount(HaStatusPanel, { attachTo: document.body })
  await flushPromises()
  const node = (role: 'primary' | 'standby') => w.get(`[data-node="${role}"]`)
  return {
    w, node,
    actions: () => w.findAll('button[data-action^="ha-"]').map(b => b.attributes('data-action')),
    async click(action: keyof typeof LABELS) {
      const button = w.get<HTMLButtonElement>(`button[data-action="${action}"]`)
      button.element.focus()
      await button.trigger('click')
      await flushPromises()
    },
    value: (name: string) => w.get(`dd[data-field="${name}"]`).text(),
    async wait(seconds: number) {
      vi.advanceTimersByTime(seconds * 1000)
      await flushPromises()
    },
    next(status: HaStatus | Error) {
      if (status instanceof Error) vi.mocked(fetchHaStatus).mockRejectedValue(status)
      else vi.mocked(fetchHaStatus).mockResolvedValue(status)
    },
  }
}
type Panel = Awaited<ReturnType<typeof panel>>
/** 下一次讀取停在等待中，由測試決定何時有結果 */
function pendingRead() {
  let resolve!: (status: HaStatus) => void
  let reject!: (error: unknown) => void
  vi.mocked(fetchHaStatus).mockReturnValueOnce(new Promise((yes, no) => {
    resolve = yes
    reject = no
  }))
  return {
    async resolve(status: HaStatus) {
      resolve(status)
      await flushPromises()
    },
    async reject(error: unknown) {
      reject(error)
      await flushPromises()
    },
  }
}

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>('.ant-modal ' + selector)
const ok = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
const keep = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn:not(.ant-btn-primary)')!
/** 關窗後 DOM 還在（淡出），用 ant 的 open 判斷 */
const isOpen = ({ w }: Panel) => w.findComponent({ name: 'AModal' }).props('open') as boolean
async function disable(p: Panel) {
  await p.click('ha-disable')
  ok().click()
  await flushPromises()
}

it.each<[string, HaStatus, (keyof typeof LABELS)[]]>([
  ['off', offStatus, ['ha-request']],
  ['pending', pendingStatus, ['ha-cancel-request']],
  ['incoming', incomingStatus, ['ha-confirm']],
  ['confirmed', confirmedStatus, []],
  ['enabling', enablingStatus, []],
  ['enabled', enabledStatus, ['ha-disable']],
])('%s has at most one action', async (_, status, actions) => {
  const { w, actions: shown } = await panel(status)
  expect(shown()).toEqual(actions)
  for (const action of actions) expect(w.get(`[data-action="${action}"]`).text()).toBe(LABELS[action])
})
it.each([offStatus, pendingStatus, incomingStatus, enabledStatus])('only super administrators have an action: $phase', async status => {
  expect((await panel({ ...status, superAdmin: false })).actions()).toEqual([])
})
const title = (w: Panel['w']) => w.get('#ha-title')
const spinning = (w: Panel['w']) => w.find('.anticon-loading').exists()
it.each<[string, HaStatus, string, string[], boolean]>([
  ['off', offStatus, 'remoteStr.haOffTitle', ['remoteStr.haOffHelp'], false],
  ['off for others', { ...offStatus, superAdmin: false }, 'remoteStr.haOffTitle', ['remoteStr.haOffHelp', 'remoteStr.haPermission'], false],
  ['pending', pendingStatus, 'remoteStr.haPending', [`haPendingHint <${STANDBY_IP}>`], false],
  ['incoming', incomingStatus, 'remoteStr.haIncoming', [`haIncomingHint <${PRIMARY_IP}>`], false],
  ['incoming for others', { ...incomingStatus, superAdmin: false, request: null }, 'remoteStr.haOffTitle', ['remoteStr.haPermission'], false],
  ['confirmed', confirmedStatus, 'remoteStr.haConfirmed', ['remoteStr.haConfirmedHint', 'remoteStr.haEnabling'], true],
  ['enabling', enablingStatus, 'remoteStr.haEnablingTitle', ['remoteStr.haEnabling', 'remoteStr.haFirstCert'], true],
])('%s has its title and text', async (_, status, heading, texts, busy) => {
  const { w } = await panel(status)
  expect(title(w).text()).toBe(heading)
  expect(title(w).classes()).not.toContain('visually-hidden')
  expect(w.attributes('aria-labelledby')).toBe('ha-title')
  for (const text of texts) expect(w.text()).toContain(text)
  expect(spinning(w)).toBe(busy)
  expect(w.find('[data-field], [data-node]').exists()).toBe(false)
})
it('an enabled pair is named only for screen readers', async () => {
  const { w } = await panel(enabledStatus)
  expect(title(w).text()).toBe('remoteStr.haStatus')
  expect(title(w).classes()).toContain('visually-hidden')
})
it.each<[string, HaStatus['lastResult'], string[]]>([
  ['cancelled', { type: 'cancelled', cause: null, reason: null, standbyWritten: false }, ['remoteStr.haCancelled']],
  ['expired', { type: 'expired', cause: null, reason: null, standbyWritten: false }, ['haExpiredLocal <30>']],
  ['failed', { type: 'failed', cause: 'enable', reason: '檢查不過', standbyWritten: true },
    ['remoteStr.haEnableFailed', '檢查不過', 'remoteStr.haNoRestore']],
])('the last result is above the entry: %s', async (_, lastResult, texts) => {
  const { w, actions } = await panel({ ...offStatus, lastResult })
  expect(w.get('.ant-alert').findAll('.ant-alert-message > div').map(line => line.text())).toEqual(texts)
  expect(title(w).text()).toBe('remoteStr.haOffTitle')
  expect(actions()).toEqual(['ha-request'])
})
it('a single node can become the primary', async () => {
  const { w, click } = await panel({ ...offStatus, candidates: [] })
  await click('ha-request')
  expect(w.emitted('request')).toHaveLength(1)
})
it('reports every status to the page', async () => {
  const { w, next, wait } = await panel(offStatus)
  expect(w.emitted('read')).toEqual([[offStatus]])
  next(pendingStatus)
  await wait(5)
  expect(w.emitted('read')).toEqual([[offStatus], [pendingStatus]])
})

it.each<[string, HaStatus, number]>([
  ['off', offStatus, 5], ['enabled', enabledStatus, 5],
  ['pending', pendingStatus, 2], ['incoming', incomingStatus, 2], ['confirmed', confirmedStatus, 2], ['enabling', enablingStatus, 2],
])('%s is read again at its own pace', async (_, status, seconds) => {
  const { wait } = await panel(status)
  expect(reads()).toBe(1)
  await wait(seconds - 1)
  expect(reads()).toBe(1)
  await wait(1)
  expect(reads()).toBe(2)
  await wait(seconds)
  expect(reads()).toBe(3)
})
it('the pace follows the phase', async () => {
  const { wait, next } = await panel(offStatus)
  next(pendingStatus)
  await wait(5)
  next(offStatus)
  await wait(2)
  expect(reads()).toBe(3)
  await wait(4)
  expect(reads()).toBe(3)
  await wait(1)
  expect(reads()).toBe(4)
})
it('a round is skipped while the last read is pending', async () => {
  const { wait } = await panel(pendingStatus)
  const read = pendingRead()
  await wait(2)
  await wait(20)
  expect(reads()).toBe(2)
  await read.resolve(pendingStatus)
  await wait(2)
  expect(reads()).toBe(3)
})
it('reading stops when leaving the page', async () => {
  const { w, wait } = await panel(enabledStatus)
  w.unmount()
  await wait(60)
  expect(reads()).toBe(1)
})

it('nothing can be done before the first status', async () => {
  const read = pendingRead()
  const { w, actions } = await panel(offStatus)
  expect(actions()).toEqual([])
  expect(title(w).text()).toBe('menuStr.remote')
  expect(w.get('[role="status"] .anticon-loading').element.parentElement!.textContent).toContain('remoteStr.haLoading')
  await read.resolve(offStatus)
  expect(actions()).toEqual(['ha-request'])
  expect(w.text()).not.toContain('remoteStr.haLoading')
})
it('a first read that fails can only be tried again', async () => {
  const p = await panel(new Error('boom'))
  expect(title(p.w).text()).toBe('menuStr.remote')
  expect(p.w.findAll('.ant-alert').map(a => a.text())).toEqual(['remoteStr.haLoadError'])
  expect(p.w.text()).not.toContain('remoteStr.haLoading')
  expect(p.w.findAll('button').map(b => b.text())).toEqual(['commonStr.retry'])
  const read = pendingRead()
  const retry = p.w.get<HTMLButtonElement>('[data-action="retry"]')
  retry.element.focus()
  await retry.trigger('click')
  await flushPromises()
  expect(p.w.text()).toContain('remoteStr.haLoading')
  expect(p.w.text()).not.toContain('remoteStr.haLoadError')
  // 重試鈕不見了，焦點不能掉到 body
  expect(document.activeElement).toBe(p.w.element)
  await read.resolve(offStatus)
  expect(p.actions()).toEqual(['ha-request'])
})
it('a failed read keeps the last picture without an action and can be retried', async () => {
  const p = await panel(enabledStatus)
  p.next(new Error('boom'))
  await p.wait(5)
  expect(p.value('vip')).toBe(VIP)
  expect(p.w.text()).toContain('remoteStr.haLoadError')
  expect(p.actions()).toEqual([])
  p.next(enabledStatus)
  await p.w.get('[data-action="retry"]').trigger('click')
  await flushPromises()
  expect(reads()).toBe(3)
  expect(p.w.text()).not.toContain('remoteStr.haLoadError')
  expect(p.actions()).toEqual(['ha-disable'])
})
it('an expired session is not a read error', async () => {
  const { w } = await panel(new SessionExpiredError())
  expect(w.text()).not.toContain('remoteStr.haLoadError')
})
it('losing this node after confirming is expected', async () => {
  const p = await panel(confirmedStatus)
  p.next(new Error('closed'))
  await p.wait(2)
  expect(p.w.text()).toContain('remoteStr.haConfirmed')
  expect(p.w.text()).not.toContain('remoteStr.haLoadError')
})
it('a confirmation that went through waits for the primary even if this node closes at once', async () => {
  const p = await panel(incomingStatus)
  p.next(new Error('closed'))
  p.w.vm.settled('confirm', { kind: 'ok' })
  await flushPromises()
  expect(p.w.text()).toContain('remoteStr.haConfirmed')
  expect(p.w.text()).not.toContain('remoteStr.haLoadError')
  expect(p.actions()).toEqual([])
})
it('a refused confirmation leaves no entry', async () => {
  const p = await panel(incomingStatus)
  await p.click('ha-confirm')
  expect(p.w.emitted('confirm')).toHaveLength(1)
  const read = pendingRead()
  p.w.vm.settled('confirm', refused('沒有權限'))
  await flushPromises()
  expect(p.actions()).toEqual([])
  expect(p.w.text()).toContain('沒有權限')
  await read.resolve({ ...incomingStatus, superAdmin: false })
  expect(p.actions()).toEqual([])
  expect(p.w.text()).toContain('沒有權限')
})
it('a confirmation refused without a message still gives a reason', async () => {
  const p = await panel(incomingStatus)
  p.w.vm.settled('confirm', refused(''))
  await flushPromises()
  expect(p.w.get('[role="alert"]').text()).toBe('remoteStr.haFailed')
})
it.each<['ha-cancel-request' | 'ha-disable', HaStatus]>([['ha-cancel-request', pendingStatus], ['ha-disable', enabledStatus]])(
  'an expired session during %s shows no error', async (action, status) => {
    vi.mocked(cancelRequest).mockResolvedValue({ kind: 'expired' })
    vi.mocked(disableHa).mockResolvedValue({ kind: 'expired' })
    const p = await panel(status)
    p.next(new SessionExpiredError())
    if (action === 'ha-disable') await disable(p)
    else await p.click(action)
    expect(reads()).toBe(2)
    expect(p.w.get('[role="alert"]').text()).toBe('')
  })
it('after a refused confirmation the entry comes back only when a read still allows it', async () => {
  const p = await panel(incomingStatus)
  p.next(new Error('boom'))
  p.w.vm.settled('confirm', refused())
  await flushPromises()
  expect(p.actions()).toEqual([])
  p.next(incomingStatus)
  await p.wait(2)
  expect(p.actions()).toEqual(['ha-confirm'])
})
it.each<['request' | 'confirm', HaStatus]>([['request', offStatus], ['confirm', incomingStatus]])(
  'an unknown %s result offers nothing until the status is read', async (action, status) => {
    const p = await panel(status)
    // 結果出來之前送出的讀取是舊狀態
    const old = pendingRead()
    await p.wait(5)
    const read = pendingRead()
    p.w.vm.settled(action, { kind: 'unknown' })
    await flushPromises()
    expect(p.actions()).toEqual([])
    // 不說還沒啟用，也不說已經啟用
    expect(title(p.w).text()).toBe('menuStr.remote')
    expect(p.w.get('[role="alert"]').text()).toBe('remoteStr.haFailed')
    expect(p.w.text()).toContain('remoteStr.haLoading')
    await old.resolve(status)
    expect(p.actions()).toEqual([])
    await read.resolve(pendingStatus)
    expect(p.actions()).toEqual(['ha-cancel-request'])
    expect(p.w.text()).not.toContain('remoteStr.haFailed')
  })

it('cancelling the request needs no confirmation and is sent once', async () => {
  let finish!: (result: HaResult) => void
  vi.mocked(cancelRequest).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const p = await panel(pendingStatus)
  await p.click('ha-cancel-request')
  // 取消中沒有按鈕可以再按
  expect(p.actions()).toEqual([])
  expect(title(p.w).text()).toBe('remoteStr.haPending')
  expect(document.activeElement!.textContent).toContain('remoteStr.haCancelling')
  expect(spinning(p.w)).toBe(true)
  expect(cancelRequest).toHaveBeenCalledTimes(1)
  p.next(offStatus)
  finish({ kind: 'ok' })
  await flushPromises()
  expect(reads()).toBe(2)
  expect(p.actions()).toEqual(['ha-request'])
  // 按下的那顆鈕已經不在
  expect(document.activeElement).not.toBe(document.body)
})
it('the reason for not cancelling is shown', async () => {
  vi.mocked(cancelRequest).mockResolvedValue(refused('<b>不能取消</b>'))
  const p = await panel(pendingStatus)
  await p.click('ha-cancel-request')
  expect(p.w.text()).toContain('<b>不能取消</b>')
  expect(p.actions()).toEqual(['ha-cancel-request'])
})

it('a request that may not be cancelled says so only while it is still waiting', async () => {
  vi.mocked(cancelRequest).mockResolvedValue({ kind: 'unknown' })
  const p = await panel(pendingStatus)
  await p.click('ha-cancel-request')
  expect(p.w.get('[role="alert"]').text()).toBe('remoteStr.haCancelError')
  expect(title(p.w).text()).toBe('remoteStr.haPending')
  expect(p.actions()).toEqual(['ha-cancel-request'])
  p.next({ ...offStatus, lastResult: { type: 'cancelled', cause: null, reason: null, standbyWritten: false } })
  await p.wait(2)
  expect(p.w.text()).not.toContain('remoteStr.haCancelError')
  expect(p.w.text()).toContain('remoteStr.haCancelled')
})

it('each node has only connection, Nginx and keepalived', async () => {
  const { node } = await panel(enabledStatus)
  for (const [role, ip] of [['primary', PRIMARY_IP], ['standby', STANDBY_IP]] as const) {
    expect(node(role).text()).toContain(ip)
    expect(node(role).findAll('dt').map(dt => dt.text())).toEqual(['remoteStr.haConn', 'remoteStr.nginxCol', 'remoteStr.haKeepalived'])
    expect(node(role).findAll('dd').map(dd => dd.text())).toEqual(['remoteStr.online', 'remoteStr.running', 'remoteStr.running'])
    expect(node(role).text()).not.toContain('remoteStr.haLastUpdate')
  }
  expect([node('primary').text().includes('remoteStr.haThisNode'), node('standby').text().includes('remoteStr.haThisNode')])
    .toEqual([true, false])
  expect([node('primary').text().includes('remoteStr.haHoldsVip'), node('standby').text().includes('remoteStr.haHoldsVip')])
    .toEqual([true, false])
})
it('shows the VIP, where it is, the heartbeat and the sync state', async () => {
  const p = await panel(enabledStatus)
  expect(['vip', 'vip-at', 'heartbeat', 'sync'].map(p.value))
    .toEqual([VIP, 'remoteStr.haPrimary', 'haHeartbeatOn <2.4>', 'remoteStr.haSyncDone'])
  expect(p.w.get('[data-field="link"]').text()).toBe('haHeartbeatCenterOn <2.4>remoteStr.haAutoSync')
})
it('the card of the node that holds the VIP stands out', async () => {
  const p = await panel(enabledStatus)
  expect([p.node('primary').classes('hold'), p.node('standby').classes('hold')]).toEqual([true, false])
  p.next({ ...enabledStatus, vipAt: 'standby', nodes: [{ ...primaryNode, vipHere: false }, { ...standbyNode, vipHere: true }] })
  await p.wait(5)
  expect(p.value('vip-at')).toBe('remoteStr.haStandby')
  expect([p.node('primary').classes('hold'), p.node('standby').classes('hold')]).toEqual([false, true])
})
it.each<[string, Partial<HaSync>, string, string, string]>([
  ['same', { state: 'same' }, 'remoteStr.haSyncDone', 'remoteStr.haAutoSync', 'ok'],
  ['mail waiting', { state: 'same', mailPending: true }, 'remoteStr.haSmtpPending', 'remoteStr.haAutoSync', 'ok'],
  ['changes not applied', { state: 'pendingApply' }, 'remoteStr.haSyncPendingApply', 'remoteStr.haAutoSync', 'ok'],
  ['failed', { state: 'retrying' }, 'remoteStr.haSyncRetrying', 'remoteStr.haAutoSync', 'bad'],
  ['failed and mail waiting', { state: 'retrying', mailPending: true }, 'remoteStr.haSyncRetrying remoteStr.haSmtpPending', 'remoteStr.haAutoSync', 'bad'],
  ['paused', { state: 'paused' }, 'remoteStr.haSyncPausedRow', 'remoteStr.haSyncPaused', 'bad'],
  ['syncing', { state: 'syncing' }, 'remoteStr.haSyncSyncing', 'remoteStr.haSyncSyncing', ''],
  ['cannot tell', { state: 'unknown' }, 'remoteStr.haUndetermined', 'remoteStr.haUndetermined', 'warn'],
])('sync in the row and between the nodes: %s', async (_, sync, row, center, tone) => {
  const p = await panel({ ...enabledStatus, sync: { state: 'same', reason: null, mailPending: false, ...sync } })
  expect(p.value('sync')).toBe(row)
  expect(p.w.get('[data-field="link"]').text()).toBe('haHeartbeatCenterOn <2.4>' + center)
  expect(p.w.get('[data-field="sync"]').classes().filter(name => ['ok', 'bad', 'warn'].includes(name)).join()).toBe(tone)
  expect(p.w.get('[data-field="link"]').classes('syncing')).toBe(sync.state === 'syncing')
  expect(p.w.find('[stroke-dasharray]').exists()).toBe(false)
})
it('the reason for not syncing is a warning above the nodes', async () => {
  const { w } = await panel({ ...enabledStatus, sync: { state: 'retrying', reason: '重新載入失敗', mailPending: false } })
  expect(w.get('[role="alert"]').text()).toBe('重新載入失敗')
})
it('a lost standby shows when it was last seen and no milliseconds', async () => {
  const p = await panel(enabledStatus)
  const region = p.w.get('[data-field="heartbeat"]')
  expect(region.attributes('aria-live')).toBe('polite')
  p.next(standbyDownStatus)
  await p.wait(5)
  expect(region.element.isConnected).toBe(true)
  expect(region.text()).toBe('haHeartbeatOff <haSeconds <17>>')
  expect(p.w.text()).not.toContain('haHeartbeatOn')
  expect(p.w.text()).not.toContain('haHeartbeatCenterOn')
  expect(p.node('standby').findAll('dd').map(dd => dd.text()))
    .toEqual(['remoteStr.haUnreachableShort', 'remoteStr.unknown', 'remoteStr.unknown'])
  expect(p.node('standby').get('time').attributes('datetime')).toBe(MEASURED_AT)
  expect(p.node('standby').get('time').text()).toMatch(/^haLastUpdate <\d{4}-\d\d-\d\d \d\d:\d\d:\d\d>$/)
  expect(p.node('standby').classes('down')).toBe(true)
  expect(p.w.get('[data-field="link"]').text()).toBe('haHeartbeatCenterOff <haSeconds <17>>remoteStr.haSyncPaused')
  expect(p.w.findAll('[data-field="link"] [stroke-dasharray]')).toHaveLength(2)
  expect(p.w.text()).toContain(`haStandbyDown <${STANDBY_IP}>`)
  p.next(enabledStatus)
  await p.wait(5)
  expect(region.text()).toBe('haHeartbeatOn <2.4>')
})
it('a node that was never measured has no last update', async () => {
  const never: HaNode = { ...lostNode, updatedAt: null }
  const { node } = await panel({ ...standbyDownStatus, nodes: [primaryNode, never] })
  expect(node('standby').find('time').exists()).toBe(false)
})
it('two holders are the only warning', async () => {
  const { w, value } = await panel(dualStatus)
  expect(value('vip-at')).toBe('remoteStr.unknown')
  expect(w.findAll('.ant-alert').map(a => a.text())).toEqual(['remoteStr.haDual'])
  const stopped = { ...dualStatus, nodes: [primaryNode, { ...standbyNode, vipHere: true, nginx: false }] }
  expect((await panel(stopped)).node('standby').text()).toContain('remoteStr.stopped')
})
it('syncing is announced politely and marked busy until it ends', async () => {
  const sync = (state: HaSync['state']): HaStatus => ({ ...enabledStatus, sync: { state, reason: null, mailPending: false } })
  const p = await panel(sync('same'))
  const region = p.w.get('[data-field="sync"]')
  expect(region.attributes('aria-live')).toBe('polite')
  expect(region.attributes('aria-busy')).toBe('false')
  expect(region.find('.anticon-loading').exists()).toBe(false)
  p.next(sync('syncing'))
  await p.wait(5)
  expect(region.element.isConnected).toBe(true)
  expect(region.text()).toBe('remoteStr.haSyncSyncing')
  expect(region.attributes('aria-busy')).toBe('true')
  expect(region.find('.anticon-loading').exists()).toBe(true)
  p.next(sync('unknown'))
  await p.wait(5)
  expect(region.text()).toBe('remoteStr.haUndetermined')
  expect(region.attributes('aria-busy')).toBe('false')
  expect(region.find('.anticon-loading').exists()).toBe(false)
})

it('the second node never shows the addresses typed on the primary', async () => {
  const { w } = await panel(incomingStatus)
  expect(w.text()).toContain(`haIncomingHint <${PRIMARY_IP}>`)
  expect(w.text()).not.toContain(VIP)
  expect(w.text()).not.toContain(STANDBY_IP)
})

it('disabling asks first and names the VIP', async () => {
  const p = await panel(enabledStatus)
  await p.click('ha-disable')
  expect(find('.ant-modal-title')!.textContent).toBe('remoteStr.haConfirm')
  const described = document.querySelector('[role="dialog"]')!.getAttribute('aria-describedby')!
  expect(document.getElementById(described)!.textContent).toBe(`haImpact <${VIP}>`)
  expect(ok().textContent).toBe('remoteStr.haDisable')
  expect(keep().textContent).toBe('remoteStr.haKeep')
  expect(document.activeElement).toBe(keep())
  expect(disableHa).not.toHaveBeenCalled()
})
it.each([
  ['keep button', () => keep().click()],
  ['corner X', () => find('.ant-modal-close')!.click()],
  ['Esc', () => keep().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))],
  ['mask', () => document.querySelector<HTMLElement>('.ant-modal-wrap')!.click()],
])('%s closes only when not disabling, sends nothing and returns focus', async (_, close) => {
  const p = await panel(enabledStatus)
  await p.click('ha-disable')
  close()
  await flushPromises()
  expect(isOpen(p)).toBe(false)
  expect(disableHa).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(p.w.get('[data-action="ha-disable"]').element)
  vi.mocked(disableHa).mockReturnValueOnce(new Promise(() => {}))
  await disable(p)
  close()
  ok().click()
  await flushPromises()
  expect(isOpen(p)).toBe(true)
  expect(disableHa).toHaveBeenCalledTimes(1)
  expect(document.activeElement!.textContent).toBe('remoteStr.haCancellingPair')
  expect(document.activeElement!.closest('[aria-busy]')).toBeNull()
})
it.each<[string, HaStatus['lastResult'], string[]]>([
  ['both nodes', { type: 'disabled', cause: null, reason: null, standbyWritten: false }, ['remoteStr.haDisabled']],
  ['this node only', { type: 'disabledLocal', cause: 'unreachable', reason: '連不到備節點', standbyWritten: false },
    ['連不到備節點', 'remoteStr.haCancelledLocal']],
])('the result of disabling comes from the next status: %s', async (_, lastResult, texts) => {
  const p = await panel(enabledStatus)
  p.next({ ...offStatus, lastResult })
  await disable(p)
  expect(isOpen(p)).toBe(false)
  for (const text of texts) expect(p.w.text()).toContain(text)
  expect(p.actions()).toEqual(['ha-request'])
  expect(document.activeElement).not.toBe(document.body)
})
it('an unknown result of disabling offers nothing until the status is read', async () => {
  vi.mocked(disableHa).mockResolvedValue({ kind: 'unknown' })
  const p = await panel(enabledStatus)
  const read = pendingRead()
  await disable(p)
  expect(isOpen(p)).toBe(false)
  expect(p.actions()).toEqual([])
  expect(p.w.get('[role="alert"]').text()).toBe('remoteStr.haDisableError')
  expect(title(p.w).text()).toBe('menuStr.remote')
  expect(p.w.text()).toContain('remoteStr.haLoading')
  expect(p.w.find('[data-node]').exists()).toBe(false)
  await read.reject(new Error('boom'))
  expect(p.actions()).toEqual([])
  expect(p.w.text()).toContain('remoteStr.haLoadError')
  expect(p.w.text()).not.toContain('remoteStr.haLoading')
  await p.wait(5)
  expect(p.actions()).toEqual(['ha-disable'])
  expect(p.w.text()).not.toContain('remoteStr.haDisableError')
})
it('the reason for not disabling stays until the next action', async () => {
  vi.mocked(disableHa).mockResolvedValue(refused())
  const p = await panel(enabledStatus)
  await disable(p)
  await p.wait(5)
  expect(p.w.text()).toContain('不能這樣做')
  await p.click('ha-disable')
  expect(p.w.text()).not.toContain('不能這樣做')
})
it('an open confirmation closes when the pair is gone or is another one', async () => {
  for (const status of [offStatus, { ...enabledStatus, vip: '192.0.2.101' }, { ...enabledStatus, peerId: 'n3' }]) {
    const p = await panel(enabledStatus)
    await p.click('ha-disable')
    p.next(status)
    await p.wait(5)
    expect(isOpen(p)).toBe(false)
    expect(document.activeElement).not.toBe(document.body)
    p.w.unmount()
  }
})
it('a late refusal for the previous pair is not shown on the new one', async () => {
  let finish!: (result: HaResult) => void
  vi.mocked(disableHa).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const p = await panel(enabledStatus)
  await disable(p)
  p.next({ ...enabledStatus, vip: '192.0.2.101' })
  await p.wait(5)
  expect(isOpen(p)).toBe(false)
  finish(refused())
  await flushPromises()
  expect(p.w.text()).not.toContain('不能這樣做')
  expect(p.actions()).toEqual(['ha-disable'])
})
it('warnings appear inside a live region that already exists', async () => {
  const p = await panel(enabledStatus)
  const regions = p.w.findAll('[role="alert"], [role="status"]').map(r => r.element)
  p.next(dualStatus)
  await p.wait(5)
  expect(regions).toContain(p.w.get('.ant-alert').element.closest('[role="alert"]'))
  expect(regions.some(r => r.querySelector('[role="alert"], [role="status"]'))).toBe(false)
})
