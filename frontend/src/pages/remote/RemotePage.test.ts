import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmAction, confirmDelete } from '../../shared/confirm'
import { Modal, message } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchNginxStatus } from '../../shared/mail'
import { notifyError } from '../../shared/notify'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import GroupFormModal from './GroupFormModal.vue'
import ServerFormModal from './ServerFormModal.vue'
import AsycModal from './AsycModal.vue'
import HaConfirmModal from './HaConfirmModal.vue'
import HaRequestModal from './HaRequestModal.vue'
import HaStatusPanel from './HaStatusPanel.vue'
import RemotePage from './RemotePage.vue'
import * as api from './api'
import { confirmRequest, disableHa, fetchHaStatus, sendRequest, type HaResult } from './haApi'
import { fetchCmdTree } from './opsApi'
import type { HaStatus, RemoteRow } from './types'

vi.mock('./api')
vi.mock('./haApi')
vi.mock('./opsApi', { spy: true })
vi.mock('../../shared/confirm', () => ({ confirmAction: vi.fn(), confirmDelete: vi.fn() }))
vi.mock('../../shared/mail', async original => ({ ...await original<typeof import('../../shared/mail')>(), fetchNginxStatus: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
const alias = '<img src=x onerror=alert(1)>'
const server: RemoteRow = { id: 's', parentId: 'g', type: 0, descr: alias, protocol: 'http', ip: 'localhost',
  port: 80, version: 'v', status: 1, nginx: 1, system: 'Linux', select: true, monitor: 0 }
const group: RemoteRow = { ...server, id: 'g', type: 1, parentId: '', descr: 'G', select: false, status: null, nginx: null }
enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (e: Element) => style(e))
  vi.mocked(api.fetchRows).mockResolvedValue([
    { ...server, id: 'local', parentId: '', descr: 'Local', select: false }, group, { ...server },
    { ...group, id: 'g2', descr: 'G2', parentId: 'g' }, { ...server, id: 's2', parentId: 'g2', select: false },
  ])
  vi.mocked(api.fetchGroupTree).mockResolvedValue([{ name: 'none', value: '' }])
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: '', monitor: false })
})
async function show(superAdmin = true) {
  vi.mocked(api.fetchPageData).mockResolvedValue({ superAdmin, projectVersion: 'v', startCmds: [], stopCmds: [] })
  const w = mount(RemotePage, { global: { stubs: { PreviewModal: true, GroupFormModal: true, ServerFormModal: true } } })
  await flushPromises()
  async function click(action: string, id?: string) {
    await w.get('[data-action="' + action + '"]' + (id ? '[data-row-id="' + id + '"]' : '')).trigger('click')
    await flushPromises()
  }
  return { w, click }
}
it('super admin has no monitor button either', async () => {
  const { w } = await show()
  const bar = w.get('.spa-toolbar')
  expect(bar.findAll('button').map(b => b.attributes('data-action'))).toEqual(['add-remote', 'add-group', 'cmd', 'asyc'])
  expect(bar.text()).toContain('remoteStr.tips')
})
it('restricted admin has no monitor button', async () => {
  const { w } = await show(false)
  expect(w.findAll('.spa-toolbar button').map(b => b.attributes('data-action'))).toEqual(['add-remote', 'cmd', 'asyc'])
  expect(w.find('[data-action=edit][data-row-id=g]').exists()).toBe(false)
})
it('local notice switch disabled for restricted admin', async () => {
  const { w } = await show(false)
  expect(w.get('[role=switch][data-row-id=local]').attributes('disabled')).toBeDefined()
  expect(w.get('[role=switch][data-row-id=s]').attributes('disabled')).toBeUndefined()
})
it('local notice switch enabled for super admin', async () => {
  const { w } = await show()
  expect(w.get('[role=switch][data-row-id=local]').attributes('disabled')).toBeUndefined()
})
it('rows render as tree with local first', async () => {
  const { w } = await show()
  expect(w.findAll('tbody tr.ant-table-row').map(r => r.attributes('data-row-key'))).toEqual(['local', 'g', 's', 'g2', 's2'])
  for (const text of ['http://localhost:80', 'Linux', 'remoteStr.running', 'remoteStr.online', 'remoteStr.yes']) {
    expect(w.text()).toContain(text)
  }
  await w.get('.ant-table-row-expand-icon-expanded').trigger('click')
  expect(w.text()).not.toContain(alias)
})
it('alias rendered as text', async () => {
  const { w } = await show()
  expect(w.text()).toContain(alias)
  expect(w.find('img').exists()).toBe(false)
})
it('switch failure reverts', async () => {
  const { w } = await show()
  vi.mocked(api.setMonitor).mockRejectedValue('failed')
  const toggle = w.get('[aria-label="remoteStr.mailNotice"][data-row-id=s]')
  await toggle.trigger('click')
  await flushPromises()
  expect(api.setMonitor).toHaveBeenCalledWith('s', true)
  expect(notifyError).toHaveBeenCalledWith('failed')
  expect(toggle.attributes('aria-checked')).toBe('false')
})
it('see conf failure shows error without dialog', async () => {
  const { w, click } = await show()
  vi.mocked(api.readRemoteConf).mockRejectedValue('failed')
  await click('see-conf', 's')
  expect(notifyError).toHaveBeenCalledWith('failed')
  expect(w.getComponent(PreviewModal).props('open')).toBe(false)
})
it('shows local noFile text and remote conf', async () => {
  const { w, click } = await show()
  vi.mocked(api.readLocalConf).mockResolvedValue('noFile')
  vi.mocked(api.readRemoteConf).mockResolvedValue('remote')
  await click('see-conf', 'local')
  const preview = w.getComponent(PreviewModal)
  expect(preview.props()).toMatchObject({ open: true, text: 'noFile' })
  preview.vm.$emit('close')
  await click('see-conf', 's')
  expect(preview.props()).toMatchObject({ open: true, text: 'remote' })
})
function stubReload() {
  const reload = vi.fn()
  const double = Object.create(window, { location: { value: { reload } } })
  vi.stubGlobal('window', double)
  return reload
}
it('delete current node reloads page', async () => {
  const { click } = await show()
  await click('del', 's')
  const reload = stubReload()
  await vi.mocked(confirmDelete).mock.calls[0][0]()
  expect(api.delRemote).toHaveBeenCalledWith('s')
  expect(reload).toHaveBeenCalledOnce()
})
it('change node confirms and reloads', async () => {
  const { click } = await show()
  await click('change', 'local')
  expect(confirmAction).toHaveBeenCalledWith('remoteStr.confirmChange', expect.any(Function))
  const reload = stubReload()
  await vi.mocked(confirmAction).mock.calls[0][1]()
  expect(api.changeTo).toHaveBeenCalledWith('local')
  expect(reload).toHaveBeenCalledOnce()
})
it('delete other node refetches', async () => {
  const { click } = await show()
  await click('del', 's2')
  await vi.mocked(confirmDelete).mock.calls[0][0]()
  expect(api.delRemote).toHaveBeenCalledWith('s2')
  expect(api.fetchRows).toHaveBeenCalledTimes(2)
})
it('delete group confirm shows direct counts', async () => {
  const { click } = await show()
  await click('del', 'g')
  expect(confirmAction).toHaveBeenCalledWith('remoteStr.delGroupConfirm', expect.any(Function), [1, 1])
  await vi.mocked(confirmAction).mock.calls[0][1]()
  expect(api.delGroup).toHaveBeenCalledWith('g')
  expect(api.fetchRows).toHaveBeenCalledTimes(2)
})
it('group edit disables self and descendants', async () => {
  const { w, click } = await show()
  vi.mocked(api.fetchGroupDetail).mockResolvedValue({ id: 'g', name: 'G', parentId: null })
  await click('edit', 'g')
  expect(w.getComponent(GroupFormModal).props()).toMatchObject({ open: true, disabledValues: ['g', 'g2'] })
})
it('add dialogs fetch tree and refetch after saving', async () => {
  const { w, click } = await show()
  await click('add-remote')
  expect(w.getComponent(ServerFormModal).props('open')).toBe(true)
  w.getComponent(ServerFormModal).vm.$emit('saved')
  await flushPromises()
  await click('add-group')
  expect(w.getComponent(GroupFormModal).props('open')).toBe(true)
  w.getComponent(GroupFormModal).vm.$emit('saved')
  await flushPromises()
  expect(api.fetchGroupTree).toHaveBeenCalledTimes(2)
  expect(api.fetchRows).toHaveBeenCalledTimes(3)
})
it('edit loads server and group tree', async () => {
  const { w, click } = await show()
  vi.mocked(api.fetchDetail).mockResolvedValue({ ...server, protocol: 'http', port: '80', name: 'user', pass: '' })
  await click('edit', 's')
  expect(api.fetchDetail).toHaveBeenCalledWith('s')
  expect(w.getComponent(ServerFormModal).props()).toMatchObject({ open: true, initial: { id: 's' } })
})
it('load failure shows alert and reload recovers', async () => {
  vi.mocked(api.fetchRows).mockRejectedValueOnce('failed')
  const { w } = await show()
  expect(w.get('.ant-alert').text()).toContain('spaStr.loadFailed')
  await w.get('.ant-alert button').trigger('click')
  await flushPromises()
  expect(w.text()).toContain('Local')
})

it('ignores stale conf responses after the newer preview closes', async () => {
  const { w, click } = await show()
  let resolveFirst!: (text: string) => void
  const first = new Promise<string>(resolve => { resolveFirst = resolve })
  vi.mocked(api.readRemoteConf).mockReturnValueOnce(first).mockResolvedValueOnce('second')
  await click('see-conf', 's')
  await click('see-conf', 's2')
  const preview = w.getComponent(PreviewModal)
  expect(preview.props()).toMatchObject({ open: true, text: 'second' })
  preview.vm.$emit('close')
  resolveFirst('first')
  await flushPromises()
  expect(preview.props('open')).toBe(false)
})

it.each([true, false])('toolbar has cmd and asyc for both roles (superAdmin=%s)', async role => {
  const { w } = await show(role)
  expect(w.get('.spa-toolbar [data-action=cmd]').text()).toBe('remoteStr.cmdGroup')
  expect(w.get('.spa-toolbar [data-action=asyc]').text()).toBe('remoteStr.asycSelect')
})

const off: HaStatus = {
  enabled: false, role: null, vip: null, peerId: null, peerIp: null, selfIp: null, mailMissing: true, state: null,
  hostFresh: null, vipHere: null, superAdmin: true, configSame: null, certPushPending: false, firstCertPending: false,
  applyPending: [], changed: [], localChanged: false, phase: 'off', request: null, candidates: [], lastResult: null,
}
const on: HaStatus = {
  ...off, enabled: true, role: 'master', vip: '192.0.2.100', peerId: 's2', peerIp: '192.0.2.12', selfIp: '192.0.2.11',
  mailMissing: false, state: 'MASTER', hostFresh: true, vipHere: true, configSame: 'same',
  peer: { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: true }, phase: 'enabled',
}
const different: HaStatus = { ...on, configSame: 'different' }
const waiting: HaStatus = { ...off, phase: 'pending', request: { standbyIp: '192.0.2.12', remainingSeconds: 1750 } }
const incoming: HaStatus = { ...off, phase: 'incoming', request: { requesterIp: '192.0.2.11', remainingSeconds: 1750 } }

afterEach(() => {
  vi.useRealTimers()
  Modal.destroyAll()
  message.destroy()
})

const IPS = { primaryIp: '192.0.2.11', standbyIp: '192.0.2.12', vip: '192.0.2.100' }
type HaEntry = 'request' | 'confirm'
async function showHa(status: HaStatus, superAdmin = true) {
  // 只換輪詢用的計時器，ant 與 flushPromises 照常
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  document.body.innerHTML = ''
  setMessages({})
  vi.mocked(fetchCmdTree).mockResolvedValue([])
  vi.mocked(fetchHaStatus).mockResolvedValue(status)
  vi.mocked(api.fetchPageData).mockResolvedValue({ superAdmin, projectVersion: 'v', startCmds: [], stopCmds: [] })
  const w = mount(RemotePage, {
    attachTo: document.body, global: { stubs: { PreviewModal: true, GroupFormModal: true, ServerFormModal: true } },
  })
  await flushPromises()
  const entry = (action: HaEntry) => w.find<HTMLButtonElement>(`[data-action="ha-${action}"]`)
  const panel = w.getComponent(HaStatusPanel)
  return {
    w, entry, panel,
    /** 主備區最後一次讀到的狀態 */
    status: () => panel.emitted('read')?.at(-1)?.[0],
    dialogs: { request: w.getComponent(HaRequestModal), confirm: w.getComponent(HaConfirmModal) },
    async openEntry(action: HaEntry, focused = true) {
      if (focused) entry(action).element.focus()
      await entry(action).trigger('click')
      await flushPromises()
    },
    async submit(action: HaEntry) {
      for (const [key, value] of Object.entries(IPS)) {
        const field = document.querySelector<HTMLInputElement>(`#ha-${action}-${key}`)!
        field.value = value
        field.dispatchEvent(new Event('input'))
      }
      await flushPromises()
      modalButton('.ant-btn-primary').click()
      await flushPromises()
    },
    async wait(seconds: number) {
      vi.advanceTimersByTime(seconds * 1000)
      await flushPromises()
    },
  }
}
const reads = () => vi.mocked(fetchHaStatus).mock.calls.length
/** 下一次讀取停在等待中，由測試決定何時有結果 */
function pendingRead() {
  let resolve!: (status: HaStatus) => void
  vi.mocked(fetchHaStatus).mockReturnValueOnce(new Promise(yes => { resolve = yes }))
  return async (status: HaStatus) => {
    resolve(status)
    await flushPromises()
  }
}
async function failRows(w: Awaited<ReturnType<typeof showHa>>['w']) {
  vi.mocked(api.fetchRows).mockRejectedValueOnce('failed')
  w.getComponent(GroupFormModal).vm.$emit('saved')
  await flushPromises()
  expect(w.text()).toContain('spaStr.loadFailed')
}
const modalButton = (selector: string) => document.querySelector<HTMLButtonElement>('.ant-modal-footer ' + selector)!

it('a single node already has the failover area with its entry', async () => {
  vi.mocked(api.fetchRows).mockResolvedValue([{ ...server, id: 'local', parentId: '', descr: 'Local', select: false }])
  const { panel, entry, dialogs, openEntry } = await showHa(off)
  expect(panel.text()).toContain('remoteStr.haOffTitle')
  expect(entry('request').exists()).toBe(true)
  expect(dialogs.request.props('open')).toBe(false)
  await openEntry('request')
  expect(dialogs.request.props()).toMatchObject({ open: true, candidates: [], mailMissing: true })
  expect(dialogs.confirm.props('open')).toBe(false)
})
it.each([off, on])('node rows have no failover button and keep the others: $phase', async status => {
  const { w } = await showHa(status)
  expect(w.find('[data-action="ha-enable"]').exists()).toBe(false)
  const actions = (id: string) => w.findAll(`tr[data-row-key="${id}"] button[data-action]`).map(b => b.attributes('data-action'))
  expect(['local', 'g', 's'].map(actions)).toEqual([['change', 'see-conf'], ['edit', 'del'], ['change', 'see-conf', 'edit', 'del']])
})
it('restricted admin sees the status and standby tag but no failover controls', async () => {
  const { w, panel } = await showHa({ ...on, superAdmin: false }, false)
  expect(panel.text()).toContain('192.0.2.100')
  expect(w.find('[data-action^="ha-"]').exists()).toBe(false)
  expect(w.get('tr[data-row-key="s2"]').text()).toContain('remoteStr.haStandby')
})
it('an active pair tags the standby', async () => {
  const { w } = await showHa(on)
  expect(w.findAll('tbody .ant-tag').map(tag => tag.text())).toEqual(['remoteStr.haStandby'])
  expect(w.get('tr[data-row-key="s2"] td').text()).toContain(alias)
  expect(w.get('tr[data-row-key="s2"] td .ant-tag').text()).toBe('remoteStr.haStandby')
})
it.each([
  ['standby that left the pair', { ...on, peer: { reachable: true, enabled: false } }],
  ['this node being the standby', { ...on, role: 'backup' as const, peerId: '', peer: undefined }],
])('%s has no standby tag', async (_, status) => {
  const { w } = await showHa(status)
  expect(w.find('tbody .ant-tag').exists()).toBe(false)
})
it('status panel, toolbar and table come in this order', async () => {
  const { w, panel } = await showHa(on)
  const order = [panel.element, w.get('.spa-toolbar').element, w.get('.ant-table').element]
  for (const [i, next] of order.slice(1).entries()) {
    expect(order[i].compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }
})

it('failed node list keeps the status panel and offers a reload', async () => {
  vi.mocked(api.fetchRows).mockRejectedValueOnce('failed')
  const { w, panel } = await showHa(on)
  expect(panel.text()).toContain('192.0.2.100')
  expect(w.find('.spa-toolbar').exists()).toBe(false)
  expect(w.find('.ant-table').exists()).toBe(false)
  const alert = w.get('.ant-alert-error')
  expect(alert.get('.ant-alert-message').text()).toBe('spaStr.loadFailed')
  expect(alert.get('button').text()).toBe('spaStr.reload')
  await alert.get('button').trigger('click')
  await flushPromises()
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(w.find('.spa-toolbar').exists()).toBe(true)
  expect(w.get('.ant-table').text()).toContain('Local')
})
it('node list failing while disabling keeps the panel, its result and the reread', async () => {
  const { w, panel, status } = await showHa(on)
  let finish!: (result: HaResult) => void
  vi.mocked(disableHa).mockReturnValue(new Promise(resolve => { finish = resolve }))
  await w.get('[data-action="ha-disable"]').trigger('click')
  await flushPromises()
  modalButton('.ant-btn-primary').click()
  await flushPromises()
  expect(disableHa).toHaveBeenCalledOnce()
  const before = panel.element
  await failRows(w)
  const disabled: HaStatus = { ...off, lastResult: { type: 'disabled', cause: null, reason: null, standbyWritten: false } }
  vi.mocked(fetchHaStatus).mockResolvedValue(disabled)
  finish({ kind: 'ok' })
  await flushPromises()
  expect(w.getComponent(HaStatusPanel).element).toBe(before)
  expect(panel.text()).toContain('remoteStr.haDisabled')
  expect(reads()).toBe(2)
  expect(status()).toEqual(disabled)
})
it('node list failing keeps the sync and failover dialogs reporting back', async () => {
  const { w, openEntry, submit, dialogs } = await showHa(off)
  await openEntry('request')
  await failRows(w)
  w.getComponent(AsycModal).vm.$emit('done')
  await flushPromises()
  expect(reads()).toBe(2)
  vi.mocked(sendRequest).mockResolvedValue({ kind: 'ok' })
  await submit('request')
  expect(dialogs.request.props('open')).toBe(false)
  expect(reads()).toBe(3)
})

it.each<[HaEntry, HaStatus, HaStatus, string]>([
  ['request', off, waiting, 'remoteStr.haPending'],
  ['confirm', incoming, { ...incoming, phase: 'confirmed', request: null }, 'remoteStr.haConfirmed'],
])('a successful %s closes the dialog, rereads once and shows the next step', async (action, before, after, text) => {
  const { dialogs, panel, openEntry, submit } = await showHa(before)
  await openEntry(action)
  expect(dialogs[action].props().open).toBe(true)
  const send = vi.mocked(action === 'request' ? sendRequest : confirmRequest).mockResolvedValue({ kind: 'ok' })
  vi.mocked(fetchHaStatus).mockResolvedValue(after)
  await submit(action)
  expect(send).toHaveBeenCalledExactlyOnceWith(IPS)
  expect(dialogs[action].props().open).toBe(false)
  expect(reads()).toBe(2)
  expect(panel.text()).toContain(text)
  // 按下的那顆鈕已經不在
  expect(panel.element.contains(document.activeElement)).toBe(true)
})
it('a refused request keeps the dialog and the entry', async () => {
  const { dialogs, entry, openEntry, submit } = await showHa(off)
  await openEntry('request')
  vi.mocked(sendRequest).mockResolvedValue({ kind: 'refused', msg: '缺少 host.json', fields: {} })
  await submit('request')
  expect(dialogs.request.props('open')).toBe(true)
  expect(reads()).toBe(1)
  expect(entry('request').exists()).toBe(true)
})
it('a confirmation refused without a field shows the reason in the panel, without an entry until the status is read', async () => {
  const { dialogs, panel, entry, openEntry, submit } = await showHa(incoming)
  await openEntry('confirm')
  vi.mocked(confirmRequest).mockResolvedValue({ kind: 'refused', msg: '沒有權限', fields: {} })
  const finish = pendingRead()
  await submit('confirm')
  expect(dialogs.confirm.props('open')).toBe(false)
  expect(panel.text()).toContain('沒有權限')
  expect(entry('confirm').exists()).toBe(false)
  await finish({ ...incoming, superAdmin: false, request: null })
  expect(panel.text()).toContain('沒有權限')
  expect(entry('confirm').exists()).toBe(false)
})
it('an unknown result closes the dialog and waits for the status', async () => {
  const { dialogs, panel, entry, openEntry, submit } = await showHa(off)
  await openEntry('request')
  vi.mocked(sendRequest).mockResolvedValue({ kind: 'unknown' })
  const finish = pendingRead()
  await submit('request')
  expect(dialogs.request.props('open')).toBe(false)
  expect(panel.text()).toContain('remoteStr.haFailed')
  expect(entry('request').exists()).toBe(false)
  await finish(waiting)
  expect(panel.text()).toContain('remoteStr.haPending')
})
it('polling keeps the addresses typed in an open dialog', async () => {
  const { openEntry, wait } = await showHa(off)
  await openEntry('request')
  const field = document.querySelector<HTMLInputElement>('#ha-request-vip')!
  field.value = IPS.vip
  field.dispatchEvent(new Event('input'))
  vi.mocked(fetchHaStatus).mockResolvedValue({ ...off, candidates: [{ address: IPS.primaryIp, prefix: 24 }] })
  await wait(5)
  expect(reads()).toBe(2)
  expect(field.value).toBe(IPS.vip)
  expect(document.querySelector<HTMLInputElement>('#ha-request-primaryIp')!.value).toBe('')
})
it('sync done rereads while the sync dialog stays open', async () => {
  const { w, status } = await showHa(different)
  const sync = w.getComponent(AsycModal)
  await w.get('[data-action="asyc"]').trigger('click')
  await flushPromises()
  vi.mocked(fetchHaStatus).mockResolvedValue(on)
  sync.vm.$emit('done')
  await flushPromises()
  expect(reads()).toBe(2)
  expect(sync.props('open')).toBe(true)
  expect(status()).toEqual(on)
})
it('the entry is back and the standby tag is gone once the pair is gone', async () => {
  const { w, entry, wait } = await showHa(on)
  vi.mocked(fetchHaStatus).mockResolvedValue(off)
  await wait(5)
  expect(entry('request').exists()).toBe(true)
  expect(w.find('tbody .ant-tag').exists()).toBe(false)
})
it.each(['before', 'after'])('status requested earlier is dropped when it arrives %s the new one', async order => {
  const { panel, status, wait } = await showHa(on)
  const finishOld = pendingRead()
  await wait(5)
  const finishNew = pendingRead()
  void panel.vm.read()
  expect(reads()).toBe(3)
  if (order === 'after') await finishNew(off)
  await finishOld(different)
  expect(status()).toEqual(order === 'after' ? off : on)
  if (order === 'before') await finishNew(off)
  expect(status()).toEqual(off)
})
it('polling keeps collapsed groups collapsed', async () => {
  const { w, wait } = await showHa(on)
  await w.get('.ant-table-row-expand-icon-expanded').trigger('click')
  expect(w.text()).not.toContain(alias)
  // 每次讀到的都是新物件
  vi.mocked(fetchHaStatus).mockResolvedValue({ ...on })
  await wait(5)
  expect(reads()).toBe(2)
  expect(w.text()).not.toContain(alias)
})

it('failed status read keeps the node list and shows only in the panel', async () => {
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const { w } = await show()
  const panel = w.getComponent(HaStatusPanel)
  expect(panel.text()).toContain('remoteStr.haLoadError')
  expect(w.text()).toContain('Local')
  expect(w.text()).not.toContain('spaStr.loadFailed')
  expect(notifyError).not.toHaveBeenCalled()
})
it('failed poll keeps the last status, keeps polling and clears the error only on success', async () => {
  const { w, panel, wait } = await showHa(on)
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  await wait(5)
  expect(panel.text()).toContain('192.0.2.100')
  expect(panel.text()).toContain('remoteStr.haLoadError')
  expect(w.find('tbody .ant-tag').exists()).toBe(true)
  const finish = pendingRead()
  await wait(5)
  expect(reads()).toBe(3)
  expect(panel.text()).toContain('remoteStr.haLoadError')
  await finish(on)
  expect(panel.text()).not.toContain('remoteStr.haLoadError')
})
it('expired session does not show a status error', async () => {
  const { panel, wait } = await showHa(on)
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new SessionExpiredError())
  await wait(5)
  expect(reads()).toBe(2)
  expect(panel.text()).toContain('192.0.2.100')
  expect(panel.text()).not.toContain('remoteStr.haLoadError')
})
it('page reload reads the status again', async () => {
  vi.mocked(api.fetchRows).mockRejectedValueOnce('failed')
  const { w } = await show()
  expect(fetchHaStatus).toHaveBeenCalledTimes(1)
  await w.get('.ant-alert button').trigger('click')
  await flushPromises()
  expect(fetchHaStatus).toHaveBeenCalledTimes(2)
})

// Safari 點按鈕不會給它焦點，ant 就沒有地方可還
it.each<[HaEntry, HaStatus, boolean]>([
  ['request', off, true], ['request', off, false], ['confirm', incoming, true], ['confirm', incoming, false],
])('cancelling the %s dialog returns focus to the entry', async (action, status, focused) => {
  const { entry, openEntry } = await showHa(status)
  await openEntry(action, focused)
  expect(document.activeElement!.id).toBe(`ha-${action}-primaryIp`)
  modalButton('.ant-btn:not(.ant-btn-primary)').click()
  await flushPromises()
  expect(document.activeElement).toBe(entry(action).element)
  expect(reads()).toBe(1)
})
it('cancelling after the entry is gone moves focus to the status panel', async () => {
  const { panel, openEntry, wait } = await showHa(incoming)
  await openEntry('confirm')
  vi.mocked(fetchHaStatus).mockRejectedValue(new Error('failed'))
  await wait(2)
  expect(document.activeElement!.id).toBe('ha-confirm-primaryIp')
  modalButton('.ant-btn:not(.ant-btn-primary)').click()
  await flushPromises()
  expect(document.activeElement).toBe(panel.element)
})
it('the failover dialog links to the SMTP card until a recipient is set', async () => {
  const { dialogs, openEntry, w } = await showHa(off)
  await openEntry('request')
  const link = document.querySelector<HTMLAnchorElement>('#ha-request-mail a')!
  expect(link.getAttribute('href')).toBe('/adminPage/admin#smtp-card')
  // jsdom 不會換頁；先記下有沒有被擋，再自己擋掉
  let blocked = true
  document.addEventListener('click', e => {
    blocked = e.defaultPrevented
    e.preventDefault()
  }, { once: true })
  link.click()
  expect(blocked).toBe(false)
  vi.mocked(fetchNginxStatus).mockResolvedValue({ mail: 'a@b.c', monitor: false })
  vi.mocked(fetchHaStatus).mockResolvedValue({ ...off, mailMissing: false })
  await w.getComponent(HaStatusPanel).vm.read()
  await flushPromises()
  expect(dialogs.request.props('open')).toBe(true)
  expect(document.querySelector('#ha-request-mail a')).toBeNull()
  expect(document.querySelector('#ha-request-mail')!.textContent).toBe('mailStr.recipientIs')
})

it('blocked standby deletion shows the backend message', async () => {
  const { confirmDelete: realConfirm } = await vi.importActual<typeof import('../../shared/confirm')>('../../shared/confirm')
  const { notifyError: realNotify } = await vi.importActual<typeof import('../../shared/notify')>('../../shared/notify')
  vi.mocked(confirmDelete).mockImplementation(realConfirm)
  vi.mocked(notifyError).mockImplementation(realNotify)
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.mocked(api.delRemote).mockRejectedValue(new ApiError('Disable failover before deleting the standby'))
  const { w } = await showHa(on)
  await w.get('[data-action="del"][data-row-id="s2"]').trigger('click')
  await vi.waitFor(() => expect(document.querySelector('.ant-modal-confirm .ant-btn-primary')).not.toBeNull())
  document.querySelector<HTMLButtonElement>('.ant-modal-confirm .ant-btn-primary')!.click()
  await vi.waitFor(() => expect(document.querySelector('.ant-message-error')?.textContent)
    .toBe('Disable failover before deleting the standby'))
  expect(api.delRemote).toHaveBeenCalledWith('s2')
  expect(api.fetchRows).toHaveBeenCalledTimes(1)
})
