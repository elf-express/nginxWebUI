import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { legacyDisableHa, type HaDisableResult } from './haApi'
import type { HaStatus } from './types'
import HaStatusPanel from './HaStatusPanel.vue'

vi.mock('./haApi', () => ({ legacyDisableHa: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  // 只有帶參數的鍵需要字串，其他鍵 t() 原樣回傳
  setMessages(Object.fromEntries(['haImpact', 'haLocalImpact', 'haDetachedImpact', 'haPrimaryOnly', 'haSync', 'haPartialSync', 'haApplyPending']
    .map(key => ['remoteStr.' + key, `${key} <{0}>`])))
  vi.mocked(legacyDisableHa).mockResolvedValue({})
})

const VIP = '192.0.2.100'
const SELF = '192.0.2.11'
const PEER = '192.0.2.12'
const primary: HaStatus = {
  enabled: true, role: 'master', vip: VIP, peerId: 'n2', peerIp: PEER, selfIp: SELF,
  mailMissing: false, state: 'MASTER', hostFresh: true, vipHere: true, superAdmin: true,
  configSame: 'same', certPushPending: false, firstCertPending: false, applyPending: [], changed: [], localChanged: false,
  peer: { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: true },
  phase: 'enabled', request: null, candidates: [], lastResult: null,
}
const standby: HaStatus = {
  ...primary, role: 'backup', peerId: '', peerIp: SELF, selfIp: PEER, state: 'BACKUP', vipHere: false, configSame: null, peer: undefined,
}
const detached: HaStatus = { ...primary, peer: { reachable: true, enabled: false, state: null, vipHere: null, hostFresh: true } }
const off: HaStatus = {
  ...primary, enabled: false, role: null, vip: null, peerId: null, peerIp: null, selfIp: null,
  state: null, hostFresh: null, vipHere: null, configSame: null, peer: undefined, phase: 'off',
}
const different: HaStatus = { ...primary, configSame: 'different' }

type Props = { status: HaStatus | null; prev: HaStatus | null; afterSync: boolean; loadError: boolean }
function panel(props: Partial<Props> = {}) {
  const w = mount(HaStatusPanel, {
    props: { status: primary, prev: null, afterSync: false, loadError: false, ...props }, attachTo: document.body,
  })
  const field = (name: string) => w.find(`dd[data-field="${name}"]`)
  return {
    w,
    value: (name: string) => field(name).text(),
    label: (name: string) => field(name).element.parentElement!.querySelector('dt')!.textContent,
    fields: () => w.findAll('dd').map(dd => dd.attributes('data-field')),
    stop: () => w.find<HTMLButtonElement>('button[data-action="ha-disable"]'),
    /** 依 live region 的 role 取出看得到的訊息與語氣 */
    notices: (role: 'alert' | 'status') => w.findAll(`[role="${role}"] .ant-alert`)
      .map(a => [a.text(), ['success', 'info', 'warning', 'error'].find(type => a.classes('ant-alert-' + type))]),
  }
}
type Panel = ReturnType<typeof panel>

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>('.ant-modal ' + selector)
const ok = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
const cancel = () => find<HTMLButtonElement>('.ant-modal-footer .ant-btn:not(.ant-btn-primary)')!
const title = () => find('.ant-modal-title')!.textContent
const body = () => find('.ant-modal-body')!.textContent
/** 關窗後 DOM 還在（淡出），用 ant 的 open 判斷 */
const isOpen = (p: Panel) => p.w.findComponent({ name: 'AModal' }).props('open') as boolean

async function openDialog(p: Panel) {
  await p.stop().trigger('click')
  await flushPromises()
}
async function disable(p: Panel) {
  await openDialog(p)
  ok().click()
  await flushPromises()
}
/** 送出後停在等待中，由測試決定何時有結果 */
function pending() {
  let resolve!: (result: HaDisableResult) => void
  let reject!: (error: unknown) => void
  vi.mocked(legacyDisableHa).mockReturnValueOnce(new Promise((yes, no) => {
    resolve = yes
    reject = no
  }))
  return { resolve: (result: HaDisableResult = {}) => resolve(result), reject: (error: unknown) => reject(error) }
}

it.each([['no status', null], ['not enabled', off]])('%s shows nothing but empty live regions', (_, status) => {
  const { w } = panel({ status })
  expect(w.text()).toBe('')
  expect(w.find('h2, dl, button, .ant-alert').exists()).toBe(false)
  expect(w.findAll('[role="alert"], [role="status"]').length).toBeGreaterThan(0)
})

it('primary shows VIP, holder, both addresses and configuration', () => {
  const p = panel()
  expect(p.w.get('section').attributes('aria-labelledby')).toBe(p.w.get('h2').attributes('id'))
  expect(p.w.get('h2').text()).toBe('remoteStr.haStatus')
  expect(p.fields().map(name => [p.label(name!), p.value(name!)])).toEqual([
    ['remoteStr.haVip', VIP],
    ['remoteStr.haHolder', `remoteStr.haPrimary ${SELF}`],
    ['remoteStr.haPrimary', SELF],
    ['remoteStr.haStandby', PEER],
    ['remoteStr.haConfig', 'remoteStr.haMatch'],
  ])
  expect(p.w.find('.ant-alert').exists()).toBe(false)
  expect(p.w.get('.ant-tag').text()).toBe('remoteStr.haEnabled')
  expect(p.w.get('.ant-tag').classes()).toContain('ant-tag-success')
})
it('holder on the standby carries the standby address', () => {
  const p = panel({ status: { ...primary, vipHere: false, peer: { ...primary.peer!, vipHere: true } } })
  expect(p.value('holder')).toBe(`remoteStr.haStandby ${PEER}`)
})
it.each<[string, HaStatus, string, string]>([
  ['lost', { ...primary, peer: { reachable: false } }, 'remoteStr.haLost', 'error'],
  ['dual', { ...primary, peer: { ...primary.peer!, vipHere: true } }, 'remoteStr.haDual', 'error'],
  ['expired', { ...primary, hostFresh: false }, 'remoteStr.haExpired', 'warning'],
])('%s warns, holder has no address and the tag is not green', (_, status, text, type) => {
  const p = panel({ status })
  expect(p.notices('alert')).toContainEqual([text, type])
  expect(p.value('holder')).toBe('remoteStr.haUnknown')
  expect(p.w.get('.ant-tag').classes()).not.toContain('ant-tag-success')
})
it('detached standby is labelled as former, without the enabled tag', () => {
  const p = panel({ status: detached })
  expect(p.label('standby')).toBe('remoteStr.haFormer')
  expect(p.value('config')).toBe('remoteStr.haNotPaired')
  expect(p.notices('alert')).toEqual([['remoteStr.haDetached', 'warning']])
  expect(p.w.find('.ant-tag').exists()).toBe(false)
})
it.each<[string, Partial<Props>, string]>([
  ['different', { status: different }, 'haSync <remoteStr.asycSelect>'],
  ['after sync', { status: different, afterSync: true }, 'haPartialSync <remoteStr.asycSelect>'],
  ['apply pending', { status: { ...different, applyPending: ['server', 'mystery', 'basic'] } },
    'haApplyPending <remoteStr.dataServer, mystery, remoteStr.dataBasic>'],
  ['certificate pending', { status: { ...different, certPushPending: true } }, 'remoteStr.haCertPending'],
])('configuration hint: %s', (_, props, text) => {
  const p = panel(props)
  expect(p.value('config')).toBe('remoteStr.haDifferent')
  expect(p.notices('alert')).toEqual([[text, 'warning']])
  expect(p.notices('status')).toEqual([])
})
it('restored configuration is announced politely', () => {
  const p = panel({ prev: different })
  expect(p.notices('status')).toEqual([['remoteStr.haRestored', 'success']])
  expect(p.notices('alert')).toEqual([])
})

it('load error without a status shows only the error', () => {
  const p = panel({ status: null, loadError: true })
  expect(p.w.text()).toBe('remoteStr.haLoadError')
  expect(p.notices('alert')).toEqual([['remoteStr.haLoadError', 'error']])
})
it('load error hides the last holder, configuration, hints and warnings', () => {
  const p = panel({ status: { ...different, peer: { reachable: false } }, loadError: true })
  expect(p.value('vip')).toBe(VIP)
  expect(p.value('holder')).toBe('remoteStr.haUnknown')
  expect(p.value('config')).toBe('remoteStr.haUnknown')
  expect(p.w.findAll('.ant-alert').map(a => a.text())).toEqual(['remoteStr.haLoadError'])
  expect(p.stop().exists()).toBe(true)
})
it('load error on a healthy pair drops the green tag', () => {
  expect(panel({ loadError: true }).w.get('.ant-tag').classes()).not.toContain('ant-tag-success')
})
it('load error on the standby hides local readings', () => {
  const p = panel({ status: { ...standby, vipHere: true, localChanged: true }, loadError: true })
  expect(p.value('here')).toBe('remoteStr.haUnknown')
  expect(p.value('changed')).toBe('remoteStr.haUnknown')
})

it.each<[string, Partial<HaStatus>, string, string]>([
  ['holds, unchanged', { vipHere: true }, 'haYes', 'haNo'],
  ['idle, changed', { localChanged: true }, 'haNo', 'haYes'],
  ['expired report', { hostFresh: false, vipHere: true }, 'haUnknown', 'haNo'],
])('standby shows local information only: %s', (_, change, here, changed) => {
  const p = panel({ status: { ...standby, ...change } })
  expect(p.fields().map(name => [p.label(name!), p.value(name!)])).toEqual([
    ['remoteStr.haRole', 'remoteStr.haStandby'],
    ['remoteStr.haVip', VIP],
    ['remoteStr.haHere', 'remoteStr.' + here],
    ['remoteStr.haChanged', 'remoteStr.' + changed],
  ])
  expect(p.w.text()).not.toContain('remoteStr.haConfig')
  expect(p.w.find('.ant-tag').exists()).toBe(false)
})

it.each([['primary', primary], ['standby', standby]])('only super administrators can disable: %s', (_, status) => {
  expect(panel({ status }).stop().text()).toBe('remoteStr.haDisable')
  const viewer = panel({ status: { ...status, superAdmin: false } })
  expect(viewer.stop().exists()).toBe(false)
  expect(viewer.value('vip')).toBe(VIP)
})
it.each<[string, HaStatus, string, string]>([
  ['primary', primary, 'haConfirm', 'haImpact'],
  ['standby', standby, 'haLocalConfirm', 'haLocalImpact'],
  ['detached', detached, 'haDetachedConfirm', 'haDetachedImpact'],
])('confirmation text: %s', async (_, status, heading, impact) => {
  await openDialog(panel({ status }))
  expect(title()).toBe('remoteStr.' + heading)
  expect(body()).toBe(`${impact} <${VIP}>`)
  expect(ok().textContent).toBe('remoteStr.haDisable')
  expect(ok().classList).toContain('ant-btn-dangerous')
  expect(cancel().textContent).toBe('remoteStr.haCancel')
  const described = document.querySelector('[role="dialog"]')!.getAttribute('aria-describedby')!
  expect(document.getElementById(described)!.textContent).toBe(`${impact} <${VIP}>`)
  expect(document.activeElement).toBe(cancel())
  expect(legacyDisableHa).not.toHaveBeenCalled()
})

it.each<[string, HaStatus, HaDisableResult, [string, string][], [string, string][]]>([
  ['both nodes', primary, {}, [['remoteStr.haDisabled', 'success']], []],
  ['unreachable', primary, { partial: true, reason: 'unreachable' }, [[`haPrimaryOnly <${PEER}>`, 'info']], [['remoteStr.haPartial', 'error']]],
  ['unconfirmed', primary, { partial: true, reason: 'unconfirmed' }, [], [['remoteStr.haPartial', 'error']]],
  ['standby only', standby, { localOnly: true }, [['remoteStr.haLocalDone', 'success']], []],
])('result survives the reload: %s', async (_, status, result, polite, urgent) => {
  vi.mocked(legacyDisableHa).mockResolvedValue(result)
  const p = panel({ status })
  await disable(p)
  expect(p.w.emitted('changed')).toHaveLength(1)
  expect(isOpen(p)).toBe(false)
  await p.w.setProps({ status: off })
  expect(p.w.find('dl').exists()).toBe(false)
  expect(p.notices('status')).toEqual(polite)
  expect(p.notices('alert')).toEqual(urgent)
  expect(document.activeElement!.textContent).toBe([...polite, ...urgent].map(([text]) => text).join(''))
})
it.each<[string, HaStatus, unknown, string]>([
  ['backend message', primary, new ApiError('<b>失敗</b>'), '<b>失敗</b>'],
  ['primary, empty message', primary, new ApiError('', 500), 'remoteStr.haDisableError'],
  ['primary, timeout', primary, new DOMException('timed out', 'TimeoutError'), 'remoteStr.haDisableError'],
  ['standby, network', standby, new TypeError('Failed to fetch'), 'remoteStr.haLocalError'],
])('failure closes the dialog and shows the error: %s', async (_, status, error, text) => {
  vi.mocked(legacyDisableHa).mockRejectedValue(error)
  const p = panel({ status })
  await disable(p)
  expect(isOpen(p)).toBe(false)
  expect(p.notices('alert')).toEqual([[text, 'error']])
  expect(p.w.emitted('changed')).toHaveLength(1)
  expect(p.stop().exists()).toBe(true)
})
it('expired session shows nothing', async () => {
  vi.mocked(legacyDisableHa).mockRejectedValue(new SessionExpiredError())
  const p = panel()
  await disable(p)
  expect(p.w.find('.ant-alert').exists()).toBe(false)
  expect(isOpen(p)).toBe(false)
  expect(p.w.emitted('changed')).toHaveLength(1)
})
it.each<[string, () => void, string]>([
  ['failure', () => vi.mocked(legacyDisableHa).mockRejectedValue(new TypeError('Failed to fetch')), 'remoteStr.haDisableError'],
  ['partial', () => vi.mocked(legacyDisableHa).mockResolvedValue({ partial: true, reason: 'unconfirmed' }), 'remoteStr.haPartial'],
])('readings are unconfirmed after %s until the next status', async (_, arrange, text) => {
  arrange()
  const p = panel({ status: different })
  await disable(p)
  expect(p.value('vip')).toBe(VIP)
  expect(p.value('holder')).toBe('remoteStr.haUnknown')
  expect(p.value('config')).toBe('remoteStr.haUnknown')
  expect(p.w.get('.ant-tag').classes()).not.toContain('ant-tag-success')
  // 舊提示不顯示，也不是讀取失敗
  expect(p.w.findAll('.ant-alert').map(a => a.text())).toEqual([text])
  await p.w.setProps({ status: { ...different } })
  expect(p.value('holder')).toBe(`remoteStr.haPrimary ${SELF}`)
  expect(p.value('config')).toBe('remoteStr.haDifferent')
  expect(p.w.get('.ant-tag').classes()).toContain('ant-tag-success')
  expect(p.w.findAll('.ant-alert').map(a => a.text())).toEqual([text, 'haSync <remoteStr.asycSelect>'])
})
it('standby readings are unconfirmed after failure until the next status', async () => {
  vi.mocked(legacyDisableHa).mockRejectedValue(new TypeError('Failed to fetch'))
  const p = panel({ status: standby })
  await disable(p)
  expect([p.value('here'), p.value('changed')]).toEqual(['remoteStr.haUnknown', 'remoteStr.haUnknown'])
  await p.w.setProps({ status: { ...standby } })
  expect([p.value('here'), p.value('changed')]).toEqual(['remoteStr.haNo', 'remoteStr.haNo'])
})
it('results appear inside live regions that already exist, without nesting', async () => {
  vi.mocked(legacyDisableHa).mockResolvedValue({ partial: true, reason: 'unreachable' })
  const p = panel()
  const regions = p.w.findAll('[role="alert"], [role="status"]').map(r => r.element)
  await disable(p)
  const now = p.w.findAll('[role="alert"], [role="status"]').map(r => r.element)
  expect(now).toEqual(regions)
  expect(now.some(r => r.querySelector('[role="alert"], [role="status"]'))).toBe(false)
  expect(p.w.findAll('.ant-alert')).toHaveLength(2)
})
it('warnings appear inside a live region that existed before the panel', async () => {
  const p = panel({ status: null })
  const regions = p.w.findAll('[role="alert"]').map(r => r.element)
  await p.w.setProps({ status: detached })
  expect(regions).toContain(p.w.get('.ant-alert').element.closest('[role="alert"]'))
})

it('disabling moves focus to progress outside the busy container and blocks resend', async () => {
  const request = pending()
  const p = panel()
  await disable(p)
  expect(document.activeElement!.textContent).toBe('remoteStr.haDisabling')
  expect(find('[aria-busy="true"]')!.contains(document.activeElement)).toBe(false)
  expect(document.activeElement!.closest('[aria-busy]')).toBeNull()
  expect(cancel().disabled).toBe(true)
  ok().click()
  await flushPromises()
  expect(legacyDisableHa).toHaveBeenCalledTimes(1)
  request.resolve()
  await flushPromises()
  expect(isOpen(p)).toBe(false)
})
it.each([
  ['cancel button', () => cancel().click()],
  ['corner X', () => find('.ant-modal-close')!.click()],
  ['Esc', () => cancel().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))],
  ['mask', () => document.querySelector<HTMLElement>('.ant-modal-wrap')!.click()],
])('%s closes only when not disabling, and returns focus', async (_, close) => {
  const p = panel()
  await openDialog(p)
  close()
  await flushPromises()
  expect(isOpen(p)).toBe(false)
  expect(document.activeElement).toBe(p.stop().element)
  expect(legacyDisableHa).not.toHaveBeenCalled()
  pending()
  await disable(p)
  close()
  await flushPromises()
  expect(isOpen(p)).toBe(true)
})
it('confirmation text stays put while disabling, even if a reload sees the standby gone', async () => {
  const request = pending()
  const p = panel()
  await disable(p)
  await p.w.setProps({ status: detached })
  expect(title()).toBe('remoteStr.haConfirm')
  await p.w.setProps({ status: off })
  expect(body()).toContain(`haImpact <${VIP}>`)
  expect(isOpen(p)).toBe(true)
  request.resolve({ partial: true, reason: 'unreachable' })
  await flushPromises()
  expect(p.notices('status')).toEqual([[`haPrimaryOnly <${PEER}>`, 'info']])
})
it('open confirmation follows the status until submitted', async () => {
  const p = panel()
  await openDialog(p)
  await p.w.setProps({ status: detached })
  expect(title()).toBe('remoteStr.haDetachedConfirm')
  await p.w.setProps({ status: off })
  await flushPromises()
  expect(isOpen(p)).toBe(false)
  // 停用鈕已經不在，也沒有結果
  expect(document.activeElement).toBe(p.w.element)
})

it('old result is cleared by the next click on disable', async () => {
  vi.mocked(legacyDisableHa).mockRejectedValue(new ApiError('失敗'))
  const p = panel()
  await disable(p)
  expect(p.w.text()).toContain('失敗')
  await openDialog(p)
  expect(p.w.text()).not.toContain('失敗')
})
it('old result is cleared only when failover is enabled again', async () => {
  const p = panel()
  await disable(p)
  await p.w.setProps({ status: { ...primary } })
  await p.w.setProps({ status: null })
  await p.w.setProps({ status: { ...primary } })
  expect(p.w.text()).toContain('remoteStr.haDisabled')
  await p.w.setProps({ status: off })
  await p.w.setProps({ status: null })
  expect(p.w.text()).toBe('remoteStr.haDisabled')
  await p.w.setProps({ status: primary })
  expect(p.w.text()).not.toContain('remoteStr.haDisabled')
})
it.each<[string, (request: ReturnType<typeof pending>) => void]>([
  ['success', request => request.resolve()],
  ['failure', request => request.reject(new ApiError('失敗'))],
])('late %s does not touch another pair', async (_, settle) => {
  const old = pending()
  const p = panel()
  await disable(p)
  await p.w.setProps({ status: { ...primary, peerId: 'n3', peerIp: '192.0.2.13' } })
  expect(isOpen(p)).toBe(false)
  const current = pending()
  await disable(p)
  expect(legacyDisableHa).toHaveBeenCalledTimes(2)
  settle(old)
  await flushPromises()
  expect(p.w.emitted('changed')).toHaveLength(1)
  expect(p.w.find('.ant-alert').exists()).toBe(false)
  expect(isOpen(p)).toBe(true)
  expect(document.activeElement!.textContent).toBe('remoteStr.haDisabling')
  current.resolve({ partial: true, reason: 'unreachable' })
  await flushPromises()
  expect(p.notices('status')).toEqual([['haPrimaryOnly <192.0.2.13>', 'info']])
})
it('editing the standby address while disabling keeps the late result', async () => {
  const request = pending()
  const p = panel()
  await disable(p)
  await p.w.setProps({ status: { ...primary, peerIp: '192.0.2.13' } })
  expect(isOpen(p)).toBe(true)
  request.resolve({ partial: true, reason: 'unconfirmed' })
  await flushPromises()
  expect(p.notices('alert')).toEqual([['remoteStr.haPartial', 'error']])
})
it('primary tells pairs apart by the VIP alone', async () => {
  const request = pending()
  const p = panel()
  await disable(p)
  await p.w.setProps({ status: { ...primary, vip: '192.0.2.101' } })
  expect(isOpen(p)).toBe(false)
  request.resolve()
  await flushPromises()
  expect(p.w.find('.ant-alert').exists()).toBe(false)
  expect(p.w.emitted('changed')).toHaveLength(1)
})
it('standby tells pairs apart by the primary address', async () => {
  const request = pending()
  const p = panel({ status: standby })
  await disable(p)
  await p.w.setProps({ status: { ...standby, peerIp: '192.0.2.13' } })
  expect(isOpen(p)).toBe(false)
  request.resolve({ localOnly: true })
  await flushPromises()
  expect(p.w.find('.ant-alert').exists()).toBe(false)
})
