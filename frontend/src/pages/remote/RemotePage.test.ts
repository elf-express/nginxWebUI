import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmAction, confirmDelete } from '../../shared/confirm'
import { notifyError } from '../../shared/notify'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import GroupFormModal from './GroupFormModal.vue'
import ServerFormModal from './ServerFormModal.vue'
import RemotePage from './RemotePage.vue'
import * as api from './api'
import type { RemoteRow } from './types'

vi.mock('./api')
vi.mock('../../shared/confirm', () => ({ confirmAction: vi.fn(), confirmDelete: vi.fn() }))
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
it('super admin keeps monitor button', async () => {
  const { w } = await show()
  const bar = w.get('.spa-toolbar')
  expect(bar.findAll('button').map(b => b.attributes('data-action'))).toEqual(['add-remote', 'add-group', 'cmd', 'asyc', 'monitor'])
  expect(bar.text()).toContain('remoteStr.tips')
  expect(bar.text()).toContain('remoteStr.nginxMonitor')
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
