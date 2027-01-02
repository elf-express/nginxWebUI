/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
import HaEnableModal from './HaEnableModal.vue'
import HaStatusPanel from './HaStatusPanel.vue'
import RemotePage from './RemotePage.vue'
import * as api from './api'
import { disableHa, enableHa, fetchHaStatus, type HaDisableResult } from './haApi'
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
it('page title is the failover name', async () => {
  const file = readFileSync(resolve(process.cwd(), '../src/main/resources/messages_zh_TW.properties'), 'latin1')
  const title = /^menuStr\.remote\s*=\s*(.*)$/m.exec(file)![1].trim()
  setMessages({ 'menuStr.remote': title.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) })
  const { w } = await show()
  expect(w.get('h1').text()).toBe('Nginx 主備設定')
  setMessages({})
})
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
  applyPending: [], changed: [], localChanged: false,
}
const on: HaStatus = {
  ...off, enabled: true, role: 'master', vip: '192.0.2.100', peerId: 's2', peerIp: '192.0.2.12', selfIp: '192.0.2.11',
  mailMissing: false, state: 'MASTER', hostFresh: true, vipHere: true, configSame: 'same',
  peer: { reachable: true, enabled: true, state: 'BACKUP', vipHere: false, hostFresh: true },
}
const different: HaStatus = { ...on, configSame: 'different' }

afterEach(() => {
  vi.useRealTimers()
  Modal.destroyAll()
  message.destroy()
})

async function showHa(status: HaStatus, superAdmin = true) {
  // 只換輪詢用的計時器，ant 與 flushPromises 照常
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  document.body.innerHTML = ''
  setMessages({ 'remoteStr.haEnableFor': '將 {0} 設為備機' })
  vi.mocked(fetchCmdTree).mockResolvedValue([])
  vi.mocked(fetchHaStatus).mockResolvedValue(status)
  vi.mocked(api.fetchPageData).mockResolvedValue({ superAdmin, projectVersion: 'v', startCmds: [], stopCmds: [] })
  const w = mount(RemotePage, {
    attachTo: document.body, global: { stubs: { PreviewModal: true, GroupFormModal: true, ServerFormModal: true } },
  })
  await flushPromises()
  const entry = (id: string) => w.find<HTMLButtonElement>(`[data-action="ha-enable"][data-row-id="${id}"]`)
  return {
    w, entry,
    panel: w.getComponent(HaStatusPanel),
    dialog: w.getComponent(HaEnableModal),
    entries: () => w.findAll('[data-action="ha-enable"]').map(b => b.attributes('data-row-id')),
    async openEntry(id: string) {
      entry(id).element.focus()
      await entry(id).trigger('click')
      await flushPromises()
    },
    async submitVip() {
      const field = document.querySelector<HTMLInputElement>('#ha-vip')!
      field.value = '192.0.2.100'
      field.dispatchEvent(new Event('input'))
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

it('super admin has a failover entry on every remote node', async () => {
  const { entries, entry } = await showHa(off)
  expect(entries()).toEqual(['s', 's2'])
  expect(entry('s').text()).toBe('remoteStr.haEnable')
  expect(entry('s').attributes('aria-label')).toBe(`將 ${alias} 設為備機`)
  expect(entry('s').attributes('disabled')).toBeUndefined()
  expect(entry('s').element.previousElementSibling!.getAttribute('data-action')).toBe('del')
})
it('failover entry without an alias is named by address', async () => {
  vi.mocked(api.fetchRows).mockResolvedValue([{ ...server, parentId: '', descr: '' }])
  const { entry } = await showHa(off)
  expect(entry('s').attributes('aria-label')).toBe('將 localhost 設為備機')
})
it('failover entry opens the dialog for its row', async () => {
  const { dialog, openEntry } = await showHa(off)
  expect(dialog.props('open')).toBe(false)
  await openEntry('s2')
  expect(dialog.props()).toMatchObject({ open: true, row: { id: 's2' }, mailMissing: true })
})
it('restricted admin sees the status and standby tag but no failover controls', async () => {
  const { w, entries, panel } = await showHa({ ...on, superAdmin: false }, false)
  expect(entries()).toEqual([])
  expect(panel.text()).toContain('192.0.2.100')
  expect(w.find('[data-action="ha-disable"]').exists()).toBe(false)
  expect(w.get('tr[data-row-key="s2"]').text()).toContain('remoteStr.haStandby')
})
it('active pair disables entries and tags the standby', async () => {
  const { w, entries, entry } = await showHa(on)
  expect(entries()).toEqual(['s', 's2'])
  expect(['s', 's2'].map(id => entry(id).attributes('disabled'))).toEqual(['', ''])
  expect(w.findAll('tbody .ant-tag').map(tag => tag.text())).toEqual(['remoteStr.haStandby'])
  expect(w.get('tr[data-row-key="s2"] td').text()).toContain(alias)
  expect(w.get('tr[data-row-key="s2"] td .ant-tag').text()).toBe('remoteStr.haStandby')
})
it.each([
  ['standby that left the pair', { ...on, peer: { reachable: true, enabled: false } }],
  ['this node being the standby', { ...on, role: 'backup' as const, peerId: '', peer: undefined }],
])('%s has no standby tag but entries stay disabled', async (_, status) => {
  const { w, entry } = await showHa(status)
  expect(w.find('tbody .ant-tag').exists()).toBe(false)
  expect(entry('s').attributes('disabled')).toBeDefined()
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
  const { w, panel } = await showHa(on)
  let finish!: (result: HaDisableResult) => void
  vi.mocked(disableHa).mockReturnValue(new Promise(resolve => { finish = resolve }))
  await w.get('[data-action="ha-disable"]').trigger('click')
  await flushPromises()
  modalButton('.ant-btn-primary').click()
  await flushPromises()
  expect(disableHa).toHaveBeenCalledOnce()
  const before = panel.element
  await failRows(w)
  vi.mocked(fetchHaStatus).mockResolvedValue(off)
  finish({})
  await flushPromises()
  expect(w.getComponent(HaStatusPanel).element).toBe(before)
  expect(panel.text()).toContain('remoteStr.haDisabled')
  expect(reads()).toBe(2)
  expect(panel.props('status')).toEqual(off)
})
it('node list failing keeps running sync and enable dialogs reporting back', async () => {
  const { w } = await showHa(off)
  await failRows(w)
  w.getComponent(AsycModal).vm.$emit('done')
  await flushPromises()
  expect(reads()).toBe(2)
  w.getComponent(HaEnableModal).vm.$emit('enabled')
  await flushPromises()
  expect(reads()).toBe(3)
})

it('enabled rereads the status without closing the dialog', async () => {
  const { dialog, openEntry } = await showHa(off)
  await openEntry('s')
  dialog.vm.$emit('enabled')
  await flushPromises()
  expect(reads()).toBe(2)
  expect(dialog.props('open')).toBe(true)
  dialog.vm.$emit('close')
  await flushPromises()
  expect(dialog.props('open')).toBe(false)
  expect(reads()).toBe(3)
})
it('closing after a failed enable rereads the status', async () => {
  const { panel, openEntry, submitVip } = await showHa(off)
  await openEntry('s2')
  vi.mocked(enableHa).mockRejectedValue(new Error('timeout'))
  await submitVip()
  expect(enableHa).toHaveBeenCalledOnce()
  expect(reads()).toBe(1)
  vi.mocked(fetchHaStatus).mockResolvedValue(on)
  modalButton('.ant-btn:not(.ant-btn-primary)').click()
  await flushPromises()
  expect(reads()).toBe(2)
  expect(panel.props('status')).toEqual(on)
  expect(document.activeElement).toBe(panel.element)
})
it('successful enable rereads only once', async () => {
  const { dialog, openEntry, submitVip } = await showHa(off)
  await openEntry('s2')
  vi.mocked(enableHa).mockResolvedValue({ mailMissing: false })
  await submitVip()
  expect(dialog.props('open')).toBe(false)
  expect(reads()).toBe(2)
})
it.each(['before', 'after'])('closing rereads even if an earlier read is pending, which is dropped when it arrives %s the new one', async order => {
  const { panel, openEntry } = await showHa(off)
  await openEntry('s2')
  const finishOld = pendingRead()
  panel.vm.$emit('changed')
  const finishNew = pendingRead()
  modalButton('.ant-btn:not(.ant-btn-primary)').click()
  await flushPromises()
  expect(reads()).toBe(3)
  if (order === 'after') await finishNew(on)
  await finishOld(off)
  if (order === 'before') await finishNew(on)
  expect(panel.props('status')).toEqual(on)
})
it.each([
  ['succeeds', () => vi.mocked(enableHa).mockResolvedValue({ mailMissing: false })],
  ['times out', () => vi.mocked(enableHa).mockRejectedValue(new DOMException('timed out', 'TimeoutError'))],
])('sync mark from before enabling is dropped when enabling %s', async (_, arrange) => {
  const { w, panel, dialog, openEntry, submitVip } = await showHa(off)
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  w.getComponent(AsycModal).vm.$emit('done')
  await flushPromises()
  expect(panel.props('loadError')).toBe(true)
  vi.mocked(fetchHaStatus).mockResolvedValue(different)
  arrange()
  await openEntry('s2')
  await submitVip()
  if (dialog.props('open')) modalButton('.ant-btn:not(.ant-btn-primary)').click()
  await flushPromises()
  expect(panel.props()).toMatchObject({ status: different, afterSync: false })
})
it('sync done rereads while the sync dialog stays open and marks only that read', async () => {
  const { w, panel, wait } = await showHa(different)
  const sync = w.getComponent(AsycModal)
  await w.get('[data-action="asyc"]').trigger('click')
  await flushPromises()
  const finish = pendingRead()
  sync.vm.$emit('done')
  await flushPromises()
  expect(reads()).toBe(2)
  expect(sync.props('open')).toBe(true)
  expect(panel.props('afterSync')).toBe(false)
  await finish(different)
  expect(panel.props('afterSync')).toBe(true)
  await wait(30)
  expect(reads()).toBe(3)
  expect(panel.props('afterSync')).toBe(false)
})
it('sync mark survives a failed read until the next successful one', async () => {
  const { w, panel, wait } = await showHa(different)
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  w.getComponent(AsycModal).vm.$emit('done')
  await flushPromises()
  expect(panel.props()).toMatchObject({ loadError: true, afterSync: false })
  await wait(30)
  expect(panel.props()).toMatchObject({ loadError: false, afterSync: true })
  await wait(30)
  expect(panel.props('afterSync')).toBe(false)
})
it('sync mark survives a replaced read', async () => {
  const { w, panel } = await showHa(different)
  const finish = pendingRead()
  w.getComponent(AsycModal).vm.$emit('done')
  panel.vm.$emit('changed')
  await flushPromises()
  expect(panel.props('afterSync')).toBe(true)
  await finish(on)
  expect(panel.props()).toMatchObject({ status: different, afterSync: true })
})
it('previous status only advances on success', async () => {
  const { panel, wait } = await showHa(different)
  expect(panel.props()).toMatchObject({ status: different, prev: null })
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  await wait(30)
  expect(panel.props()).toMatchObject({ status: different, prev: null })
  vi.mocked(fetchHaStatus).mockResolvedValue(on)
  await wait(30)
  expect(panel.props()).toMatchObject({ status: on, prev: different })
})
it('disable result rereads the status', async () => {
  const { panel, entry } = await showHa(on)
  vi.mocked(fetchHaStatus).mockResolvedValue(off)
  panel.vm.$emit('changed')
  await flushPromises()
  expect(reads()).toBe(2)
  expect(panel.props('status')).toEqual(off)
  expect(entry('s').attributes('disabled')).toBeUndefined()
})
it.each(['before', 'after'])('status requested before disabling is dropped when it arrives %s the new one', async order => {
  const { panel, wait } = await showHa(on)
  const finishOld = pendingRead()
  await wait(30)
  const finishNew = pendingRead()
  panel.vm.$emit('changed')
  await flushPromises()
  expect(reads()).toBe(3)
  if (order === 'after') await finishNew(off)
  await finishOld(different)
  expect(panel.props('status')).toEqual(order === 'after' ? off : on)
  if (order === 'before') await finishNew(off)
  expect(panel.props('status')).toEqual(off)
})

it('active pair is reread every 30 seconds', async () => {
  const { wait } = await showHa(on)
  await wait(29)
  expect(reads()).toBe(1)
  await wait(1)
  expect(reads()).toBe(2)
  await wait(30)
  expect(reads()).toBe(3)
})
it('polling starts once enabled and stops once disabled', async () => {
  const { dialog, panel, wait } = await showHa(off)
  await wait(300)
  expect(reads()).toBe(1)
  vi.mocked(fetchHaStatus).mockResolvedValue(on)
  dialog.vm.$emit('enabled')
  await flushPromises()
  await wait(30)
  expect(reads()).toBe(3)
  vi.mocked(fetchHaStatus).mockResolvedValue(off)
  panel.vm.$emit('changed')
  await flushPromises()
  await wait(300)
  expect(reads()).toBe(4)
})
it('polling skips a round while the last read is pending', async () => {
  const { wait } = await showHa(on)
  const finish = pendingRead()
  await wait(30)
  await wait(60)
  expect(reads()).toBe(2)
  await finish(on)
  await wait(30)
  expect(reads()).toBe(3)
})
it('polling stops when leaving the page', async () => {
  const { w, wait } = await showHa(on)
  await wait(30)
  w.unmount()
  await wait(300)
  expect(reads()).toBe(2)
})
it('polling keeps collapsed groups collapsed', async () => {
  const { w, wait } = await showHa(on)
  await w.get('.ant-table-row-expand-icon-expanded').trigger('click')
  expect(w.text()).not.toContain(alias)
  // 每次讀到的都是新物件
  vi.mocked(fetchHaStatus).mockResolvedValue({ ...on })
  await wait(30)
  expect(reads()).toBe(2)
  expect(w.text()).not.toContain(alias)
})

it('failed status read keeps the node list and shows only in the panel', async () => {
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const { w } = await show()
  const panel = w.getComponent(HaStatusPanel)
  expect(panel.props()).toMatchObject({ status: null, loadError: true })
  expect(panel.text()).toContain('remoteStr.haLoadError')
  expect(w.text()).toContain('Local')
  expect(w.text()).not.toContain('spaStr.loadFailed')
  expect(notifyError).not.toHaveBeenCalled()
})
it('failed poll keeps the last status, keeps polling and clears the error only on success', async () => {
  const { panel, wait } = await showHa(on)
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new Error('failed'))
  await wait(30)
  expect(panel.props()).toMatchObject({ status: on, loadError: true })
  const finish = pendingRead()
  await wait(30)
  expect(reads()).toBe(3)
  expect(panel.props('loadError')).toBe(true)
  await finish(on)
  expect(panel.props('loadError')).toBe(false)
})
it('expired session does not show a status error', async () => {
  const { panel, wait } = await showHa(on)
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new SessionExpiredError())
  await wait(30)
  expect(reads()).toBe(2)
  expect(panel.props()).toMatchObject({ status: on, loadError: false })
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
it.each([true, false])('cancelling returns focus to the entry (focused by click=%s)', async focused => {
  const { entry } = await showHa(off)
  if (focused) entry('s2').element.focus()
  await entry('s2').trigger('click')
  await flushPromises()
  expect(document.activeElement!.id).toBe('ha-vip')
  modalButton('.ant-btn:not(.ant-btn-primary)').click()
  await flushPromises()
  expect(document.activeElement).toBe(entry('s2').element)
})
it('focus moves to the status panel once enabling disables the entry', async () => {
  const { panel, dialog, entry, openEntry, submitVip } = await showHa(off)
  await openEntry('s2')
  vi.mocked(enableHa).mockResolvedValue({ mailMissing: false })
  const finish = pendingRead()
  await submitVip()
  expect(enableHa).toHaveBeenCalledWith('s2', '192.0.2.100')
  expect(dialog.props('open')).toBe(false)
  expect(document.activeElement).not.toBe(document.body)
  await finish(on)
  expect(entry('s2').attributes('disabled')).toBeDefined()
  expect(document.activeElement).toBe(panel.element)
})
it('cancelling after another pair became active moves focus to the status panel', async () => {
  const { panel, dialog, openEntry } = await showHa(off)
  await openEntry('s')
  vi.mocked(fetchHaStatus).mockResolvedValue(on)
  dialog.vm.$emit('enabled')
  await flushPromises()
  expect(document.activeElement!.id).toBe('ha-vip')
  modalButton('.ant-btn:not(.ant-btn-primary)').click()
  await flushPromises()
  expect(document.activeElement).toBe(panel.element)
})
it('the failover dialog links to the SMTP card until a recipient is set', async () => {
  const { dialog, openEntry, w } = await showHa(off)
  await openEntry('s2')
  const link = document.querySelector<HTMLAnchorElement>('#ha-goto')!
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
  w.getComponent(HaStatusPanel).vm.$emit('changed')
  await flushPromises()
  expect(dialog.props('open')).toBe(true)
  expect(document.querySelector('#ha-goto')).toBeNull()
  expect(document.querySelector('#ha-mail')!.textContent).toBe('mailStr.recipientIs')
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
