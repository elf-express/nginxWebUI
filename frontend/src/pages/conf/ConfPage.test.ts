import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import ConfPage from './ConfPage.vue'
import GeneratedPanel from './GeneratedPanel.vue'
import DiffModal from '../../shared/components/DiffModal.vue'
import { confirmAction } from '../../shared/confirm'
vi.mock('../../shared/confirm')
import BackupDialog from './BackupDialog.vue'
import * as api from './api'

vi.mock('./api')
enableAutoUnmount(afterEach)
const paths = { nginxPath: '/tmp/nginx.conf', nginxExe: 'nginx', nginxDir: '/etc/nginx' }
const data = { ...paths, decompose: true, tmp: '/temp/nginx.conf' }
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.loadConf).mockResolvedValue({ status: '', success: true, obj: { conf: 'generated', fileList: [{ name: 'left', conf: 'original' }] } })
  vi.mocked(confirmAction).mockImplementation((_key, ok) => { void ok() })
  vi.mocked(api.fetchPageData).mockResolvedValue(data)
  vi.mocked(api.loadOrg).mockResolvedValue({ status: '', success: true, obj: { conf: 'first', fileList: [] } })
  vi.mocked(api.saveCmd).mockImplementation(async p => p)
  vi.spyOn(Modal, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
async function show() {
  const w = mount(ConfPage, { global: { stubs: { DiffModal: true, BackupDialog: true, ServerFilePicker: true, CodeEditor: true } } })
  await flushPromises()
  return w
}
it('toolbar order before backup', async () => {
  const w = await show()
  expect(w.get('h1').text()).toBe('menuStr.conf')
  expect(w.findAll('.spa-toolbar [data-action]').map(el => el.attributes('data-action')))
    .toEqual(['compare', 'edit-mode', 'bak-open'])
})
it('left loaded from loadConf', async () => {
  expect((await show()).getComponent(GeneratedPanel).props('main')).toBe('generated')
})
it('decompose switch posts and reloads both sides', async () => {
  const w = await show()
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  expect(api.setDecompose).toHaveBeenCalledExactlyOnceWith(false)
  expect(api.loadConf).toHaveBeenCalledTimes(2)
  expect(api.loadOrg).toHaveBeenCalledTimes(2)
})
it('decompose failure reverts', async () => {
  vi.mocked(api.setDecompose).mockRejectedValue(new Error())
  const w = await show()
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  expect(w.get('[role=switch]').attributes('aria-checked')).toBe('true')
  expect(message.error).toHaveBeenCalled()
})
it('decompose blocked in edit mode', async () => {
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  const w = await show()
  await w.get('[data-action=edit-mode]').trigger('click')
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  expect(api.setDecompose).not.toHaveBeenCalled()
  expect(w.get('[role=switch]').attributes('aria-checked')).toBe('true')
  expect(message.warning).toHaveBeenCalledWith('confStr.exitEditConfirm')
})
it('enter edit copies target by file name', async () => {
  vi.mocked(api.loadOrg).mockResolvedValue({ status: '', success: true, obj: { conf: 'disk', fileList: [
    { name: 'extra', conf: 'skip' }, { name: 'left', conf: 'match' },
  ] } })
  const w = await show()
  await w.get('[data-action=edit-mode]').trigger('click')
  await flushPromises()
  expect(w.getComponent(GeneratedPanel).props()).toMatchObject({ editMode: true, main: 'disk', subs: [{ name: 'left', conf: 'match' }] })
})
it('exit edit reloads generated', async () => {
  const w = await show()
  await w.get('[data-action=edit-mode]').trigger('click')
  await w.get('[data-action=exit-edit]').trigger('click')
  await flushPromises()
  expect(api.loadConf).toHaveBeenCalledTimes(2)
  expect(w.getComponent(GeneratedPanel).props()).toMatchObject({ editMode: false, main: 'generated' })
})
it('edit confirm cancel keeps state', async () => {
  vi.mocked(confirmAction).mockImplementation(() => {})
  const w = await show()
  await w.get('[data-action=edit-mode]').trigger('click')
  expect(w.getComponent(GeneratedPanel).props()).toMatchObject({ editMode: false, main: 'generated' })
})
it('compare flushes then opens diff without other request', async () => {
  const w = await show()
  await w.get('#conf-nginxDir').setValue('/pending')
  await w.get('[data-action=compare]').trigger('click')
  await flushPromises()
  expect(api.saveCmd).toHaveBeenCalledExactlyOnceWith({ ...paths, nginxDir: '/pending' })
  expect(api.loadConf).toHaveBeenCalledTimes(1)
  expect(api.loadOrg).toHaveBeenCalledTimes(1)
  expect(w.getComponent(DiffModal).props()).toMatchObject({ open: true, before: 'first', after: 'generated',
    baseTextName: 'confStr.target', newTextName: 'confStr.build' })
})
it('fields filled from pageData', async () => {
  const w = await show()
  for (const [key, value] of Object.entries(paths)) expect((w.get('#conf-' + key).element as HTMLInputElement).value).toBe(value)
  expect(api.loadOrg).toHaveBeenCalledWith(paths.nginxPath)
})
it('typing debounced saveCmd once', async () => {
  const w = await show()
  vi.useFakeTimers()
  await w.get('#conf-nginxDir').setValue('/a')
  await w.get('#conf-nginxDir').setValue('/ab')
  expect(api.saveCmd).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(500)
  expect(api.saveCmd).toHaveBeenCalledExactlyOnceWith({ ...paths, nginxDir: '/ab' })
})
it('invalid exe shows nginxPathInvalid', async () => {
  const w = await show()
  vi.useFakeTimers()
  vi.mocked(api.saveCmd).mockResolvedValue({ nginxPath: paths.nginxPath, nginxDir: paths.nginxDir })
  await w.get('#conf-nginxExe').setValue('/bin/sh')
  await vi.advanceTimersByTimeAsync(500)
  expect(w.text()).toContain('confStr.nginxPathInvalid')
})
it('pick nginxPath saves now and reloads target', async () => {
  const w = await show()
  await w.get('[data-action=pick-nginxPath]').trigger('click')
  const picker = w.findAllComponents(ServerFilePicker).find(p => p.props('open'))!
  picker.vm.$emit('select', '/another')
  await flushPromises()
  expect(api.saveCmd).toHaveBeenCalledWith({ ...paths, nginxPath: '/another' })
  expect(api.loadOrg).toHaveBeenLastCalledWith('/another')
})
it('loadOrg failure shows msg in modal', async () => {
  vi.mocked(api.loadOrg).mockResolvedValue({ status: '', success: false, msg: 'missing file' })
  await show()
  expect(Modal.error).toHaveBeenCalledWith({ content: 'missing file' })
})
it('loadOrg network error uses notifyError', async () => {
  vi.mocked(api.loadOrg).mockRejectedValue(new TypeError())
  await show()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
})
it('backup open flushes first', async () => {
  const w = await show()
  let finish!: () => void
  vi.mocked(api.saveCmd).mockImplementationOnce(() => new Promise(done => { finish = () => done(paths) }))
  await w.get('#conf-nginxDir').setValue('/a')
  await w.get('[data-action=bak-open]').trigger('click')
  const dialog = w.getComponent(BackupDialog)
  expect(dialog.props('open')).toBe(false)
  finish()
  await flushPromises()
  expect(dialog.props('open')).toBe(true)
})
it('restored reloads target', async () => {
  const w = await show()
  w.getComponent(BackupDialog).vm.$emit('restored')
  await flushPromises()
  expect(api.loadOrg).toHaveBeenCalledTimes(2)
})
it('pageData 404 falls back to legacy', async () => {
  const replace = vi.fn()
  vi.stubGlobal('window', Object.create(window, { location: { value: { pathname: '/adminPage/conf', search: '?spa=1', replace } } }))
  vi.mocked(api.fetchPageData).mockRejectedValue(new ApiError('', 404))
  await show()
  expect(replace).toHaveBeenCalledWith('/adminPage/conf?spa=1&legacy=1')
})
it('pageData 500 shows load error and reload recovers', async () => {
  vi.mocked(api.fetchPageData).mockRejectedValueOnce(new ApiError('', 500))
  const w = await show()
  expect(w.text()).toContain('spaStr.loadFailed')
  await w.get('.ant-alert button').trigger('click')
  await flushPromises()
  expect(w.find('#conf-nginxPath').exists()).toBe(true)
})

it.each(['missing', 'network', 'empty'])('guards restore until the edited path is saved (%s)', async problem => {
  const w = await show()
  const dialog = w.getComponent(BackupDialog)
  expect(dialog.props('canRestore')!()).toBe(true)
  if (problem === 'network') vi.mocked(api.saveCmd).mockRejectedValueOnce(Error('offline'))
  if (problem === 'missing') vi.mocked(api.saveCmd).mockResolvedValueOnce({ nginxExe: 'nginx' })
  await w.get('#conf-nginxPath').setValue(problem === 'empty' ? '' : '/unverified')
  expect(dialog.props('canRestore')!()).toBe(false)
  await w.get('[data-action=bak-open]').trigger('click')
  await flushPromises()
  expect(dialog.props('open')).toBe(true)
  expect(dialog.props('canRestore')!()).toBe(false)
  await w.get('#conf-nginxPath').setValue('/corrected')
  await dialog.props('beforeAction')()
  expect(dialog.props('canRestore')!()).toBe(true)
})

it.each(['nginxDir', 'nginxPath'])('flushes pending input before opening picker for %s', async key => {
  const w = await show()
  let finish!: () => void
  vi.mocked(api.saveCmd).mockImplementationOnce(p => new Promise(done => { finish = () => done(p) }))
  await w.get('#conf-nginxDir').setValue('/pending')
  await w.get('[data-action=pick-' + key + ']').trigger('click')
  expect(w.findAllComponents(ServerFilePicker).some(p => p.props('open'))).toBe(false)
  finish()
  await flushPromises()
  expect(w.findAllComponents(ServerFilePicker).some(p => p.props('open'))).toBe(true)
})

it.each(['server', 'network'])('clears old target when the selected target cannot load (%s)', async problem => {
  const w = await show()
  const target = w.getComponent({ name: 'TargetPanel' })
  expect(target.props('ext').conf).toBe('first')
  if (problem === 'server') vi.mocked(api.loadOrg).mockResolvedValueOnce({ status: '', success: false })
  else vi.mocked(api.loadOrg).mockRejectedValueOnce(Error('offline'))
  await w.get('[data-action=pick-nginxPath]').trigger('click')
  const picker = w.findAllComponents(ServerFilePicker).find(p => p.props('open'))!
  picker.vm.$emit('select', '/unreadable')
  await flushPromises()
  expect(target.props('ext')).toBeNull()
})

it('enter edit waits for the target and generated document, including after exit', async () => {
  let finish!: () => void
  vi.mocked(api.loadOrg).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ status: '', success: true, obj: { conf: 'disk', fileList: [] } })
  }))
  const w = await show()
  expect(w.get('[data-action=edit-mode]').attributes('disabled')).toBeDefined()
  finish()
  await flushPromises()
  await w.get('[data-action=edit-mode]').trigger('click')
  vi.mocked(api.loadConf).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ status: '', success: true, obj: { conf: 'regenerated', fileList: [] } })
  }))
  await w.get('[data-action=exit-edit]').trigger('click')
  await flushPromises()
  expect(w.get('[data-action=edit-mode]').attributes('disabled')).toBeDefined()
  finish()
  await flushPromises()
  expect(w.get('[data-action=edit-mode]').attributes('disabled')).toBeUndefined()
  expect(w.getComponent(GeneratedPanel).props('main')).toBe('regenerated')
})
it('cannot copy an unavailable target over generated content', async () => {
  vi.mocked(api.loadOrg).mockRejectedValue(new Error())
  const w = await show()
  expect(w.get('[data-action=edit-mode]').attributes('disabled')).toBeDefined()
  expect(w.getComponent(GeneratedPanel).props('main')).toBe('generated')
})

it('ignores a late exit response after the decompose reload and subsequent edit', async () => {
  const w = await show()
  await w.get('[data-action=edit-mode]').trigger('click')
  let finish!: () => void
  vi.mocked(api.loadConf).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ status: '', success: true, obj: { conf: 'outdated', fileList: [] } })
  }))
  await w.get('[data-action=exit-edit]').trigger('click')
  await flushPromises()
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  await w.get('[data-action=edit-mode]').trigger('click')
  finish()
  await flushPromises()
  expect(w.getComponent(GeneratedPanel).props()).toMatchObject({ main: 'first', editMode: true })
})

it('makes both generated editors unavailable while loading a replacement document', async () => {
  const w = await show()
  let finish!: () => void
  vi.mocked(api.loadConf).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ status: '', success: true, obj: { conf: 'new main', fileList: [{ name: 'new', conf: 'new sub' }] } })
  }))
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  expect(w.findComponent(GeneratedPanel).exists()).toBe(false)
  finish()
  await flushPromises()
  expect(w.getComponent(GeneratedPanel).props()).toMatchObject({ main: 'new main', subs: [{ name: 'new', conf: 'new sub' }] })
})
