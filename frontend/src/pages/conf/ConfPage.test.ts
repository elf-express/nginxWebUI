/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import ConfPage from './ConfPage.vue'
import GeneratedPanel from './GeneratedPanel.vue'
import ResultDialog from './ResultDialog.vue'
import ConnectivityModal from './ConnectivityModal.vue'
import { FIX_EVENT } from '../../shell/ai/bridge'
import DiffModal from '../../shared/components/DiffModal.vue'
import { confirmAction } from '../../shared/confirm'
vi.mock('../../shared/confirm')
import BackupDialog from './BackupDialog.vue'
import * as api from './api'
import { fetchHaStatus } from '../remote/haApi'
import type { HaStatus } from '../remote/types'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { fetchCanWrite } from '../../shared/role'
import NginxStatusMark from './NginxStatusMark.vue'
import PathFields from './PathFields.vue'
import TargetPanel from './TargetPanel.vue'

vi.mock('./api')
vi.mock('../remote/haApi')
vi.mock('../../shared/loadFailure')
vi.mock('../../shared/role')
enableAutoUnmount(afterEach)
const paths = { nginxPath: '/tmp/nginx.conf', nginxExe: 'nginx', nginxDir: '/etc/nginx' }
const data = { ...paths, decompose: true, tmp: '/temp/nginx.conf' }
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(fetchCanWrite).mockResolvedValue(true)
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
  const w = mount(ConfPage, { global: { stubs: { DiffModal: true, ResultDialog: true, ConnectivityModal: true, BackupDialog: true, ServerFilePicker: true, CodeEditor: true } } })
  await flushPromises()
  return w
}
it('toolbar order before backup', async () => {
  const w = await show()
  expect(w.get('h1').text()).toBe('menuStr.conf')
  expect(w.findAll('.spa-toolbar [data-action]').map(el => el.attributes('data-action')))
    .toEqual(['compare', 'verify', 'test-conn', 'edit-mode', 'start', 'reload', 'stop', 'replace', 'bak-open'])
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
  expect(w.getComponent(DiffModal).props()).toMatchObject({ open: true, title: 'confStr.compare', before: 'first', after: 'generated',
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
it('typed nginxPath reloads target after the debounced save succeeds', async () => {
  const w = await show()
  vi.useFakeTimers()
  vi.mocked(api.loadOrg).mockResolvedValue({ status: '', success: true, obj: { conf: 'second', fileList: [] } })
  await w.get('#conf-nginxPath').setValue('/second.conf')
  await vi.advanceTimersByTimeAsync(500)
  await flushPromises()
  expect(api.saveCmd).toHaveBeenCalledExactlyOnceWith({ ...paths, nginxPath: '/second.conf' })
  expect(api.loadOrg).toHaveBeenCalledTimes(2)
  expect(api.loadOrg).toHaveBeenLastCalledWith('/second.conf')
  expect(w.getComponent({ name: 'TargetPanel' }).props('ext').conf).toBe('second')
  expect(w.get('[data-action=edit-mode]').attributes('disabled')).toBeUndefined()
})
it('typed invalid nginxPath keeps the error and does not reload target', async () => {
  const w = await show()
  vi.useFakeTimers()
  vi.mocked(api.saveCmd).mockResolvedValue({ nginxExe: paths.nginxExe, nginxDir: paths.nginxDir })
  await w.get('#conf-nginxPath').setValue('/missing.conf')
  await vi.advanceTimersByTimeAsync(500)
  await flushPromises()
  expect(api.loadOrg).toHaveBeenCalledTimes(1)
  expect(w.text()).toContain('confStr.nginxPathInvalid')
})
it('picking nginxPath sends loadOrg only once', async () => {
  const w = await show()
  await w.get('[data-action=pick-nginxPath]').trigger('click')
  const picker = w.findAllComponents(ServerFilePicker).find(p => p.props('open'))!
  picker.vm.$emit('select', '/another')
  await flushPromises()
  expect(vi.mocked(api.loadOrg).mock.calls.filter(([path]) => path === '/another')).toHaveLength(1)
})
it('picking the already loaded nginxPath still reloads target', async () => {
  const w = await show()
  vi.mocked(api.loadOrg).mockResolvedValue({ status: '', success: true, obj: { conf: 'changed on disk', fileList: [] } })
  await w.get('[data-action=pick-nginxPath]').trigger('click')
  const picker = w.findAllComponents(ServerFilePicker).find(p => p.props('open'))!
  picker.vm.$emit('select', paths.nginxPath)
  await flushPromises()
  expect(api.loadOrg).toHaveBeenCalledTimes(2)
  expect(w.getComponent({ name: 'TargetPanel' }).props('ext').conf).toBe('changed on disk')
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
function fakeLocation() {
  const replace = vi.fn()
  vi.stubGlobal('window', Object.create(window, { location: { value: { pathname: '/adminPage/conf', search: '?tab=paths', replace } } }))
  return replace
}
it('pageData 404 on a remote node shows node outdated', async () => {
  const replace = fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
  vi.mocked(api.fetchPageData).mockRejectedValueOnce(new ApiError('', 404))
  const w = await show()
  expect(w.get('.ant-alert-error').text()).toContain('OUTDATED')
  expect(w.get('.ant-alert-error button').text()).toBe('spaStr.reload')
  expect(w.text()).not.toContain('spaStr.loadFailed')
  expect(replace).not.toHaveBeenCalled()
  expect(api.fetchPageData).toHaveBeenCalledTimes(1)
  await w.get('.ant-alert-error button').trigger('click')
  await flushPromises()
  expect(api.fetchPageData).toHaveBeenCalledTimes(2)
  expect(w.text()).not.toContain('OUTDATED')
  expect(w.find('#conf-nginxPath').exists()).toBe(true)
})
it('pageData 404 on local shows load error', async () => {
  const replace = fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue(null)
  vi.mocked(api.fetchPageData).mockRejectedValueOnce(new ApiError('', 404))
  const w = await show()
  expect(w.get('.ant-alert-error').text()).toContain('spaStr.loadFailed')
  expect(w.get('.ant-alert-error button').text()).toBe('spaStr.reload')
  expect(replace).not.toHaveBeenCalled()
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

it('blocks verify and replace during delayed decomposition and discards a stale confirmation', async () => {
  const w = await show()
  let accepted!: () => Promise<void>
  vi.mocked(confirmAction).mockImplementationOnce((_key, ok) => { accepted = ok })
  await w.get('[data-action=replace]').trigger('click')
  let finish!: () => void
  vi.mocked(api.setDecompose).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await w.get('[role=switch]').trigger('click')
  await flushPromises()
  for (const name of ['verify','replace']) expect(w.get('[data-action=' + name + ']').attributes('disabled')).toBeDefined()
  await accepted()
  expect(api.replaceConf).not.toHaveBeenCalled()
  finish()
  await flushPromises()
})

const success = <T,>(obj: T) => ({ status: '', success: true, obj })
const failed = (msg?: string) => ({ status: '', success: false, msg })
const detail = { passed: false, timedOut: false, html: 'output' }
type Page = Awaited<ReturnType<typeof show>>
async function clickAction(w: Page, action: string) {
  await w.get('[data-action=' + action + ']').trigger('click')
  await flushPromises()
}

it.each(['verify','reload','replace'])('%s front checks block', async action => {
  const w = await show()
  const warning = vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  for (const [path, exe, dir, key] of [
    ['', 'nginx', '', 'jserror2'], [paths.nginxPath, '', '', 'jserror3'], [paths.nginxPath, '/bin/nginx', '', 'jserror4'],
  ]) {
    if (action === 'replace' && path) continue
    await w.get('#conf-nginxPath').setValue(path)
    await w.get('#conf-nginxExe').setValue(exe)
    await w.get('#conf-nginxDir').setValue(dir)
    await clickAction(w, action)
    expect(warning).toHaveBeenLastCalledWith('confStr.' + key)
  }
  expect(api.checkDetail).not.toHaveBeenCalled()
  expect(api.replaceConf).not.toHaveBeenCalled()
  expect(api.reloadNginx).not.toHaveBeenCalled()
})

it('verify uses checkDetail and AI fix dispatches checked json and edit mode', async () => {
  const w = await show()
  vi.stubGlobal('__nwuAiFixReady', true)
  vi.mocked(api.checkDetail).mockResolvedValue(success(detail))
  await clickAction(w, 'edit-mode')
  await clickAction(w, 'verify')
  const dialog = w.getComponent(ResultDialog)
  expect(dialog.props()).toMatchObject({ raw: 'output', showAiFix: true })
  const event = vi.fn()
  window.addEventListener(FIX_EVENT, event, { once: true })
  dialog.vm.$emit('aiFix')
  expect(event.mock.calls[0][0].detail).toEqual({ json: JSON.stringify(vi.mocked(api.checkDetail).mock.calls[0][1]), editMode: true })
  w.getComponent(GeneratedPanel).vm.$emit('update:main', '# new')
  await flushPromises()
  expect(dialog.props('showAiFix')).toBe(false)
})
it.each(['invalid','throws'])('verify falls back when %s', async mode => {
  const w = await show()
  if (mode === 'throws') vi.mocked(api.checkDetail).mockRejectedValue(new Error())
  else vi.mocked(api.checkDetail).mockResolvedValue({ status: '', success: true })
  vi.mocked(api.checkLegacy).mockResolvedValue(success('legacy'))
  await clickAction(w, 'verify')
  expect(w.getComponent(ResultDialog).props()).toMatchObject({ raw: 'legacy', showAiFix: false })
})

it.each(['verify','replace','reload','test-conn'])('%s failure msg and fallback', async name => {
  const w = await show()
  vi.mocked(api.checkDetail).mockRejectedValue(new Error())
  for (const msg of ['<b>x</b>', undefined]) {
    const response = failed(msg)
    vi.mocked(api.checkLegacy).mockResolvedValue(response)
    vi.mocked(api.replaceConf).mockResolvedValue(response)
    vi.mocked(api.reloadNginx).mockResolvedValue(response)
    vi.mocked(api.testConnectivity).mockResolvedValue(response)
    await clickAction(w, name)
    expect(Modal.error).toHaveBeenLastCalledWith({ content: msg || 'commonStr.errorInfo' })
  }
})
it('replace confirm cancel sends nothing', async () => {
  const w = await show()
  vi.mocked(confirmAction).mockImplementationOnce(() => {})
  await clickAction(w, 'replace')
  expect(api.replaceConf).not.toHaveBeenCalled()
})
it.each([false,true])('replace success refreshes target in edit mode %s', async edit => {
  const w = await show()
  if (edit) await clickAction(w, 'edit-mode')
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.mocked(api.replaceConf).mockResolvedValue(success('replaced'))
  await clickAction(w, 'replace')
  expect(message.success).toHaveBeenCalledWith('replaced')
  expect(api.loadOrg).toHaveBeenCalledTimes(2)
  expect(api.loadConf).toHaveBeenCalledTimes(edit ? 2 : 1)
  expect(w.getComponent(GeneratedPanel).props('editMode')).toBe(false)
})
it('reload result dialog', async () => {
  const w = await show()
  vi.mocked(api.reloadNginx).mockResolvedValue(success('reload output'))
  await clickAction(w, 'reload')
  expect(w.getComponent(ResultDialog).props('raw')).toBe('reload output')
})
it('connectivity empty info and table', async () => {
  const w = await show()
  const info = vi.spyOn(message, 'info').mockImplementation(vi.fn())
  vi.mocked(api.testConnectivity).mockResolvedValue(success([]))
  await clickAction(w, 'test-conn')
  expect(info).toHaveBeenCalledWith('confStr.testConnNoTarget')
  const row = { server: 's', location: '/', destination: 'host', status: 'OK' }
  vi.mocked(api.testConnectivity).mockResolvedValue(success([row]))
  await clickAction(w, 'test-conn')
  expect(w.getComponent(ConnectivityModal).props('results')).toEqual([row])
})
it.each(['verify','replace','reload','test-conn'])('%s flushes before sending', async name => {
  const w = await show()
  let resolve!: () => void
  vi.mocked(api.saveCmd).mockImplementationOnce(() => new Promise(done => { resolve = () => done(paths) }))
  await w.get('#conf-nginxDir').setValue('/pending')
  await clickAction(w, name)
  const calls = { verify: api.checkDetail, replace: api.replaceConf, reload: api.reloadNginx, 'test-conn': api.testConnectivity }
  const request = calls[name as keyof typeof calls]
  expect(api.saveCmd).toHaveBeenCalledOnce()
  expect(request).not.toHaveBeenCalled()
  resolve()
  await flushPromises()
  expect(request).toHaveBeenCalledOnce()
})

import RunCmdModal from './RunCmdModal.vue'
import { APPLY_EVENT } from '../../shell/ai/bridge'
import type { ApplyDetail } from '../../shell/ai/types'

function apply(overrides: Partial<ApplyDetail> = {}) {
  const detail: ApplyDetail = { main: true, file: '', line: 1, original: 'generated', replacement: 'updated', writtenBack: false, ...overrides }
  window.dispatchEvent(new CustomEvent(APPLY_EVENT, { detail }))
  return detail.handled
}
it('status loaded once on mount', async () => {
  vi.useFakeTimers()
  await show()
  await vi.advanceTimersByTimeAsync(10000)
  expect(api.nginxStatus).toHaveBeenCalledTimes(1)
})
async function runSelection(name: 'start' | 'stop') {
  vi.mocked(api.getLastCmd).mockResolvedValue(success(''))
  const w = await show()
  await clickAction(w, name)
  const dialog = w.getComponent(RunCmdModal)
  dialog.vm.$emit('submit', dialog.props('options')[0])
  await flushPromises()
  return w
}
it('stop flow confirm then run then status after 3s', async () => {
  vi.useFakeTimers()
  vi.mocked(api.runCmd).mockResolvedValue(success('done'))
  await runSelection('stop')
  expect(confirmAction).toHaveBeenCalledWith('confStr.confirmStop', expect.any(Function))
  expect(api.runCmd).toHaveBeenCalledWith('stopNormal', 'cmdStop')
  await vi.advanceTimersByTimeAsync(2999)
  expect(api.nginxStatus).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(api.nginxStatus).toHaveBeenCalledTimes(2)
})
it('start flow no confirm', async () => {
  vi.mocked(api.runCmd).mockResolvedValue(success('done'))
  await runSelection('start')
  expect(confirmAction).not.toHaveBeenCalled()
  expect(api.runCmd).toHaveBeenCalledWith('startNormal', 'cmdStart')
})
it('stop confirm cancel sends nothing', async () => {
  vi.mocked(confirmAction).mockImplementationOnce(() => {})
  await runSelection('stop')
  expect(api.runCmd).not.toHaveBeenCalled()
})
it('getLastCmd failure shows msg', async () => {
  vi.mocked(api.getLastCmd).mockResolvedValue({ success: false, status: '', msg: 'lookup failed' })
  await clickAction(await show(), 'stop')
  expect(JSON.stringify(vi.mocked(Modal.error).mock.calls)).toContain('lookup failed')
})
it('runCmd failure shows msg and still refreshes status', async () => {
  vi.useFakeTimers()
  vi.mocked(api.runCmd).mockResolvedValue({ success: false, status: '', msg: 'command failed' })
  await runSelection('stop')
  expect(JSON.stringify(vi.mocked(Modal.error).mock.calls)).toContain('command failed')
  await vi.advanceTimersByTimeAsync(3000)
  expect(api.nginxStatus).toHaveBeenCalledTimes(2)
})
it('apply sets handled synchronously', async () => {
  await show()
  expect(apply()).toBe(true)
  await flushPromises()
  expect(api.checkDetail).toHaveBeenCalledTimes(1)
  expect(apply({ original: 'absent' })).toBe(false)
  expect(JSON.stringify(vi.mocked(Modal.error).mock.calls)).toContain('aiStr.applyNotFound')
  expect(apply({ original: 'absent', writtenBack: true })).toBe(true)
  await flushPromises()
  expect(api.loadConf).toHaveBeenCalledTimes(2)
  expect(api.checkDetail).toHaveBeenCalledTimes(2)
})
it('apply invalid detail false', async () => {
  await show()
  expect(apply({ original: null as unknown as string })).toBe(false)
})
it('apply edit mode only changes editor', async () => {
  const w = await show()
  await clickAction(w, 'edit-mode')
  expect(apply({ original: 'first' })).toBe(true)
  await flushPromises()
  expect(w.getComponent(GeneratedPanel).props('main')).toBe('updated')
  expect(api.replaceConf).not.toHaveBeenCalled()
  expect(api.loadConf).toHaveBeenCalledTimes(1)
})
it('apply updates editor through reactive doc', async () => {
  const w = await show()
  expect(apply()).toBe(true)
  await flushPromises()
  expect(apply({ main: false, file: 'left', original: 'original', replacement: 'updated sub' })).toBe(true)
  await flushPromises()
  const editors = w.findAllComponents({ name: 'CodeEditor' })
  expect(editors.map(e => e.props('modelValue'))).toEqual(expect.arrayContaining(['updated', 'updated sub']))
})

it.each(['verify', 'reload'])('%s rechecks paths after a pending save', async name => {
  const w = await show()
  const warning = vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  let resolve!: () => void
  vi.mocked(api.saveCmd).mockImplementationOnce(() => new Promise(done => { resolve = () => done(paths) }))
  await w.get('#conf-nginxDir').setValue('/pending')
  await clickAction(w, name)
  await w.get('#conf-nginxPath').setValue('')
  resolve()
  await flushPromises()
  expect(warning).toHaveBeenCalledWith('confStr.jserror2')
  expect(api.checkDetail).not.toHaveBeenCalled()
  expect(api.reloadNginx).not.toHaveBeenCalled()
})

it('rejects AI apply while a document action is pending and accepts retry', async () => {
  let finish!: () => void
  vi.mocked(api.checkDetail).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(success(detail))
  }))
  const w = await show()
  await clickAction(w, 'verify')
  expect(apply()).toBe(false)
  expect(w.getComponent(GeneratedPanel).props('main')).toBe('generated')
  finish()
  await flushPromises()
  expect(apply()).toBe(true)
  await flushPromises()
  expect(api.checkDetail).toHaveBeenCalledTimes(2)
  expect(w.getComponent(GeneratedPanel).props('main')).toBe('updated')
})
it('rejects AI apply while switching the document', async () => {
  let finish!: () => void
  vi.mocked(api.setDecompose).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const w = await show()
  await w.get('[role=switch]').trigger('click')
  expect(apply()).toBe(false)
  finish()
  await flushPromises()
  expect(apply()).toBe(true)
})
it('latest nginx status wins when mount response arrives last', async () => {
  vi.useFakeTimers()
  let finish!: (status: string) => void
  vi.mocked(api.nginxStatus).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce('current')
  vi.mocked(api.runCmd).mockResolvedValue(success('started'))
  const w = await runSelection('start')
  await vi.advanceTimersByTimeAsync(3000)
  finish('outdated')
  await flushPromises()
  expect(w.get('.nginx-status').text()).toBe('current')
})

it.each([true, false])('defers persisted AI changes while busy, original exists %s', async exists => {
  let finish!: () => void
  vi.mocked(api.checkDetail).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(success(detail))
  })).mockResolvedValue(success(detail))
  const w = await show()
  await clickAction(w, 'verify')
  expect(apply({ writtenBack: true, original: exists ? 'generated' : 'missing' })).toBe(true)
  expect(api.checkDetail).toHaveBeenCalledTimes(1)
  vi.mocked(api.loadConf).mockResolvedValue(success({ conf: 'from database', fileList: [] }))
  finish()
  await flushPromises()
  expect(w.getComponent(GeneratedPanel).props('main')).toBe(exists ? 'updated' : 'from database')
  expect(api.loadConf).toHaveBeenCalledTimes(exists ? 1 : 2)
  expect(api.checkDetail).toHaveBeenCalledTimes(2)
})

const allActions = ['compare', 'verify', 'test-conn', 'edit-mode', 'start', 'reload', 'stop', 'replace', 'bak-open']
const readActions = ['compare', 'test-conn', 'bak-open']
function toolbar(w: Page) {
  return w.findAll('.spa-toolbar [data-action]').map(el => el.attributes('data-action'))
}
/** 三個路徑輸入、三顆選擇路徑按鈕與拆分開關的停用狀態 */
function lockedControls(w: Page) {
  const inputs = w.findAll<HTMLInputElement>('.path-input input')
  const picks = w.findAll<HTMLButtonElement>('[data-action^="pick-"]')
  expect([inputs.length, picks.length]).toEqual([3, 3])
  return [...inputs, ...picks, w.get<HTMLButtonElement>('[role=switch]')].map(el => el.element.disabled)
}
function writeProps(w: Page) {
  const fields = w.findAllComponents(PathFields)
  expect(fields).toHaveLength(1)
  return [...fields.map(c => c.props('canWrite')), w.getComponent(BackupDialog).props('canWrite')]
}
function expectContentShown(w: Page) {
  expect(w.getComponent(GeneratedPanel).props('main')).toBe('generated')
  expect(w.getComponent(TargetPanel).props('ext')?.conf).toBe('first')
  expect(w.findComponent(NginxStatusMark).exists()).toBe(true)
  expect(w.text()).not.toContain('spaStr.loadFailed')
}
function expectReadOnly(w: Page) {
  expect(toolbar(w)).toEqual(readActions)
  expect(lockedControls(w)).toEqual(Array(7).fill(true))
  expect(writeProps(w)).toEqual([false, false])
  expectContentShown(w)
}
function expectWritable(w: Page) {
  expect(toolbar(w)).toEqual(allActions)
  expect(lockedControls(w)).toEqual(Array(7).fill(false))
  expect(writeProps(w)).toEqual([true, true])
  expect(w.find('.conf-readonly').exists()).toBe(false)
}
it('super admin sees every control', async () => {
  expectWritable(await show())
})
it('limited is read only', async () => {
  vi.mocked(fetchCanWrite).mockResolvedValue(false)
  const w = await show()
  expect(w.get('.conf-readonly').text()).toBe('spaStr.readOnlyConf')
  expectReadOnly(w)
})
it('role failure is read only', async () => {
  vi.mocked(fetchCanWrite).mockRejectedValue(new Error())
  const w = await show()
  expect(w.get('.conf-readonly').text()).toBe('spaStr.readOnlyConf')
  expectReadOnly(w)
})
it('no write control while role is pending', async () => {
  let settle!: (canWrite: boolean) => void
  vi.mocked(fetchCanWrite).mockReturnValue(new Promise(resolve => { settle = resolve }))
  const w = await show()
  expectReadOnly(w)
  expect(w.find('.conf-readonly').exists()).toBe(false)
  settle(true)
  await flushPromises()
  expectWritable(w)
})
it.each([false, true])('apply event is ignored when read only', async writtenBack => {
  vi.mocked(fetchCanWrite).mockResolvedValue(false)
  const w = await show()
  expect(apply({ writtenBack })).toBe(false)
  await flushPromises()
  expect(api.checkDetail).not.toHaveBeenCalled()
  expect(w.getComponent(GeneratedPanel).props('main')).toBe('generated')
})

const groups = (w: Page) => w.findAll('.spa-toolbar .conf-tool-group[role=group]')
const actionsOf = (el: { findAll: Page['findAll'] }) => el.findAll('[data-action]').map(b => b.attributes('data-action'))
const actionsWith = (w: Page, className: string) =>
  w.findAll('.spa-toolbar [data-action]').filter(b => b.classes(className)).map(b => b.attributes('data-action'))
it('toolbar groups have labels and kinds', async () => {
  const w = await show()
  expect(groups(w).map(g => g.attributes('aria-label')))
    .toEqual(['confStr.groupView', 'confStr.groupEdit', 'confStr.groupService', 'confStr.groupFile'])
  expect(groups(w).map(actionsOf))
    .toEqual([['compare', 'verify', 'test-conn'], ['edit-mode'], ['start', 'reload', 'stop'], ['replace', 'bak-open']])
  expect(actionsWith(w, 'ant-btn-primary')).toEqual(['edit-mode'])
  expect(actionsWith(w, 'ant-btn-dangerous')).toEqual(['stop', 'replace'])
})
it.each(['limited', 'failed', 'pending'])('read only shows two groups (%s role)', async role => {
  if (role === 'limited') vi.mocked(fetchCanWrite).mockResolvedValue(false)
  if (role === 'failed') vi.mocked(fetchCanWrite).mockRejectedValue(new Error())
  if (role === 'pending') vi.mocked(fetchCanWrite).mockReturnValue(new Promise(() => {}))
  const w = await show()
  expect(groups(w).map(g => g.attributes('aria-label'))).toEqual(['confStr.groupView', 'confStr.groupFile'])
  expect(groups(w).map(actionsOf)).toEqual([['compare', 'test-conn'], ['bak-open']])
})
it('read only shows two groups: none without data', async () => {
  vi.mocked(api.fetchPageData).mockReturnValue(new Promise(() => {}))
  const w = await show()
  expect(w.find('.spa-toolbar').exists()).toBe(true)
  expect(groups(w)).toHaveLength(0)
  expect(toolbar(w)).toEqual([])
})
it('exit edit keeps the slot', async () => {
  const w = await show()
  expect(toolbar(w)[3]).toBe('edit-mode')
  await clickAction(w, 'edit-mode')
  expect(toolbar(w)[3]).toBe('exit-edit')
  expect(w.get('[data-action=exit-edit]').classes()).toContain('ant-btn-primary')
})

const styleOf = (file: string) =>
  readFileSync(resolve(process.cwd(), 'src/pages/conf', file), 'utf8').split('<style scoped>')[1]
it('path fields render in one three column row', async () => {
  const w = await show()
  const fields = w.findAllComponents(PathFields)
  expect(fields).toHaveLength(1)
  const keys = ['nginxExe', 'nginxDir', 'nginxPath']
  expect(fields[0].classes()).toContain('path-fields')
  expect(fields[0].findAll('.path-field input').map(el => el.attributes('id'))).toEqual(keys.map(key => 'conf-' + key))
  expect(keys.map(key => fields[0].find('label[for=conf-' + key + '] .required').exists())).toEqual([true, false, true])
  expect(fields[0].findAll('button[data-action^="pick-"]').map(el => el.attributes('aria-label')))
    .toEqual(Array(3).fill('commonStr.selectPath'))

  const style = styleOf('PathFields.vue')
  expect(style).toMatch(/\.path-fields \{ display: grid; grid-template-columns: 1\.05fr 1fr 1\.25fr; gap: 12px;/)
  const two = style.search(/@media \(max-width: 999px\) \{\s*\.path-fields \{ grid-template-columns: 1fr 1fr; \}\s*\.path-field:last-child \{ grid-column: 1 \/ -1; \}/)
  const one = style.search(/@media \(max-width: 639px\) \{\s*\.path-fields \{ grid-template-columns: 1fr; \}\s*\.path-field:last-child \{ grid-column: auto; \}/)
  // 兩條在 639px 以下同時成立，單欄要排在後面才會生效
  expect(two).toBeGreaterThan(-1)
  expect(one).toBeGreaterThan(two)
})
it('target heading follows the path field', async () => {
  const w = await show()
  expect(w.get('#conf-target-title').text()).toBe('confStr.target：' + paths.nginxPath)
  await w.get('#conf-nginxPath').setValue('/other/nginx.conf')
  expect(w.get('#conf-target-title').text()).toBe('confStr.target：/other/nginx.conf')
})
it('both panel headings share one 36px title row', async () => {
  const w = await show()
  expect(w.findAll('.conf-columns h2.panel-title').map(el => el.text()))
    .toEqual(['confStr.build：' + data.tmp, 'confStr.target：' + paths.nginxPath])
  const rule = styleOf('ConfPage.vue').match(/\.conf-columns :deep\(\.panel-title\) \{([^}]*)\}/)?.[1]
  for (const value of ['margin: 0;', 'height: 36px;', 'line-height: 36px;', 'font-size: 12.5px;', 'font-weight: 600;',
    'white-space: nowrap;', 'overflow: hidden;', 'text-overflow: ellipsis;']) expect(rule).toContain(value)
})
it('main editors use 12px text, 20px lines and a 42px gutter', () => {
  const style = styleOf('ConfPage.vue')
  expect(style).toMatch(/:deep\(\.main-editor \.CodeMirror\) \{[^}]*font-size: 12px; line-height: 20px;/)
  // CodeMirror 量到 CSS 寬度後會再加 1px 寫回 inline style，所以 41px 才會得到 42px
  expect(style).toMatch(/:deep\(\.main-editor \.CodeMirror-linenumbers\) \{ width: 41px; \}/)
  expect(style.match(/[^\s{}][^{}]*\.CodeMirror[^{}]*(?=\{)/g)?.every(selector => selector.includes('.main-editor '))).toBe(true)
})

const NO_SYNC = { titleKey: 'confStr.replaceFile', key: 'confStr.replaceNoSync' }
const haStatus = (enabled: boolean) => ({ enabled }) as HaStatus
type Part = 'main' | 'subs'
const PARTS: Part[] = ['main', 'subs']
/** 進入編輯模式時的內容：主檔來自線上檔案；線上沒有的子檔保留產生的內容 */
const ENTERED = { main: 'first', subs: 'original' }
async function edit(w: Page, part: Part, text: string) {
  const panel = w.getComponent(GeneratedPanel)
  if (part === 'main') panel.vm.$emit('update:main', text)
  else panel.vm.$emit('update:subs', [{ name: 'left', conf: text }])
  await flushPromises()
}
/** 按下會先確認的按鈕，並在確認視窗按確定 */
async function confirmed(w: Page, action: string) {
  await clickAction(w, action)
  await vi.mocked(confirmAction).mock.lastCall![1]()
  await flushPromises()
}
/** 進入編輯模式；確認視窗都停在開啟，不會自動按確定 */
async function editing() {
  vi.mocked(confirmAction).mockImplementation(() => {})
  const w = await show()
  await confirmed(w, 'edit-mode')
  expect(w.getComponent(GeneratedPanel).props('editMode')).toBe(true)
  return w
}
/** 按「替換文件」，回傳開出的確認視窗各帶什麼警告；沒有開視窗是空陣列 */
async function replaceWarnings(w: Page) {
  const before = vi.mocked(confirmAction).mock.calls.length
  await clickAction(w, 'replace')
  const calls = vi.mocked(confirmAction).mock.calls.slice(before)
  expect(calls.every(([key]) => key === 'confStr.replaceConfirm')).toBe(true)
  return calls.map(call => call[4])
}

it.each(PARTS)('reminds that %s edits are not synced while failover is enabled', async part => {
  vi.mocked(fetchHaStatus).mockResolvedValue(haStatus(true))
  const w = await editing()
  await edit(w, part, '# edited')
  expect(await replaceWarnings(w)).toEqual([NO_SYNC])
})
it.each(PARTS)('no reminder for %s edits while failover is disabled', async part => {
  vi.mocked(fetchHaStatus).mockResolvedValue(haStatus(false))
  const w = await editing()
  await edit(w, part, '# edited')
  expect(await replaceWarnings(w)).toEqual([undefined])
  expect(fetchHaStatus).toHaveBeenCalledOnce()
})
it.each(PARTS)('no reminder when the edit was undone (%s)', async part => {
  vi.mocked(fetchHaStatus).mockResolvedValue(haStatus(true))
  const w = await editing()
  await edit(w, part, '# edited')
  expect(await replaceWarnings(w)).toEqual([NO_SYNC])
  await edit(w, part, ENTERED[part])
  expect(await replaceWarnings(w)).toEqual([undefined])
  expect(fetchHaStatus).toHaveBeenCalledOnce()
})
it('no reminder and no status request without edits', async () => {
  vi.mocked(fetchHaStatus).mockResolvedValue(haStatus(true))
  expect(await replaceWarnings(await editing())).toEqual([undefined])
  expect(fetchHaStatus).not.toHaveBeenCalled()
})
it('line endings normalized by the editor are not edits', async () => {
  vi.mocked(fetchHaStatus).mockResolvedValue(haStatus(true))
  vi.mocked(api.loadOrg).mockResolvedValue(success({ conf: 'a\r\nb', fileList: [] }))
  const w = await editing()
  await edit(w, 'main', 'a\nb')
  expect(await replaceWarnings(w)).toEqual([undefined])
  expect(fetchHaStatus).not.toHaveBeenCalled()
})
it('no reminder outside edit mode', async () => {
  vi.mocked(fetchHaStatus).mockResolvedValue(haStatus(true))
  vi.mocked(confirmAction).mockImplementation(() => {})
  const w = await show()
  await edit(w, 'main', '# edited')
  expect(await replaceWarnings(w)).toEqual([undefined])
  expect(fetchHaStatus).not.toHaveBeenCalled()
})
it.each(['replace', 'exit-edit'])('reminder starts over after %s', async leave => {
  vi.mocked(fetchHaStatus).mockResolvedValue(haStatus(true))
  vi.mocked(api.replaceConf).mockResolvedValue(success('replaced'))
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  const w = await editing()
  await edit(w, 'main', '# edited')
  expect(await replaceWarnings(w)).toEqual([NO_SYNC])
  await confirmed(w, leave)
  expect(w.getComponent(GeneratedPanel).props('editMode')).toBe(false)
  await confirmed(w, 'edit-mode')
  vi.mocked(fetchHaStatus).mockClear()
  expect(await replaceWarnings(w)).toEqual([undefined])
  expect(fetchHaStatus).not.toHaveBeenCalled()
})
it.each([true, false])('reads the failover status again before replacing edited files (enabled %s)', async enabled => {
  vi.mocked(fetchHaStatus).mockRejectedValueOnce(new ApiError('status failed')).mockResolvedValueOnce(haStatus(enabled))
  vi.mocked(api.replaceConf).mockResolvedValue(success('replaced'))
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  const w = await editing()
  await edit(w, 'main', '# edited')
  expect(await replaceWarnings(w)).toEqual([])
  expect(message.error).toHaveBeenCalledExactlyOnceWith('status failed')
  expect(api.replaceConf).not.toHaveBeenCalled()
  expect(w.getComponent(GeneratedPanel).props()).toMatchObject({ editMode: true, main: '# edited' })

  expect(await replaceWarnings(w)).toEqual([enabled ? NO_SYNC : undefined])
  expect(fetchHaStatus).toHaveBeenCalledTimes(2)
  await vi.mocked(confirmAction).mock.lastCall![1]()
  expect(api.replaceConf).toHaveBeenCalledOnce()
})
/** 停在讀取主備狀態；回傳讓它讀完的函式 */
function holdStatus() {
  let finish!: () => void
  vi.mocked(fetchHaStatus).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(haStatus(true)) }))
  return async () => { finish(); await flushPromises() }
}
it('an edit undone while the failover status is read gets no reminder', async () => {
  const finish = holdStatus()
  const w = await editing()
  await edit(w, 'main', '# edited')
  expect(await replaceWarnings(w)).toEqual([])
  expect(w.get('[data-action=replace]').attributes('disabled')).toBeDefined()
  await edit(w, 'main', ENTERED.main)
  await finish()
  expect(vi.mocked(confirmAction).mock.lastCall![0]).toBe('confStr.replaceConfirm')
  expect(vi.mocked(confirmAction).mock.lastCall![4]).toBeUndefined()
})
it('no confirmation after leaving the page while the failover status is read', async () => {
  const finish = holdStatus()
  const w = await editing()
  await edit(w, 'main', '# edited')
  expect(await replaceWarnings(w)).toEqual([])
  const before = vi.mocked(confirmAction).mock.calls.length
  w.unmount()
  await finish()
  expect(vi.mocked(confirmAction).mock.calls).toHaveLength(before)
})
