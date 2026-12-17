import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import ConfPage from './ConfPage.vue'
import BackupDialog from './BackupDialog.vue'
import * as api from './api'

vi.mock('./api')
enableAutoUnmount(afterEach)
const paths = { nginxPath: '/tmp/nginx.conf', nginxExe: 'nginx', nginxDir: '/etc/nginx' }
const data = { ...paths, decompose: true, tmp: '/temp/nginx.conf' }
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.fetchPageData).mockResolvedValue(data)
  vi.mocked(api.loadOrg).mockResolvedValue({ status: '', success: true, obj: { conf: 'first', fileList: [] } })
  vi.mocked(api.saveCmd).mockImplementation(async p => p)
  vi.spyOn(Modal, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
async function show() {
  const w = mount(ConfPage, { global: { stubs: { BackupDialog: true, ServerFilePicker: true, CodeEditor: true } } })
  await flushPromises()
  return w
}
it('h1 and only backup button', async () => {
  const w = await show()
  expect(w.get('h1').text()).toBe('menuStr.conf')
  expect(w.findAll('.spa-toolbar button').map(el => el.text())).toEqual(['bakStr.bakFile'])
  expect(w.text()).not.toMatch(/confStr\.(compare|verifyFile|replaceFile|reload|editMode)/)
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
