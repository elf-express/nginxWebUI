import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import DescrModal from '../../shared/components/DescrModal.vue'
import PreviewModal from '../../shared/components/PreviewModal.vue'
import { nodeOutdatedMessage } from '../../shared/loadFailure'
import { fetchLocalSuperAdmin, fetchPage, removeServers, setEnable, testPorts } from './api'
import { EMPTY_OPTIONS, type ServerRow } from './types'
import ServerFormModal from './ServerFormModal.vue'
import ServerPage from './ServerPage.vue'

vi.mock('./api', async original => ({
  ...await original<typeof import('./api')>(),
  fetchPage: vi.fn(), removeServers: vi.fn(), setEnable: vi.fn(), testPorts: vi.fn(), fetchLocalSuperAdmin: vi.fn(),
}))
vi.mock('../../shared/loadFailure')
enableAutoUnmount(afterEach)

const row: ServerRow = {
  id: 'a', proxyType: 0, enable: true, listenValid: true, listen: '443', serverName: 'a.test', descr: 'a\nb',
  ssl: 1, rewrite: 1, http2: 0, locationCount: 1, locations: [{ id: 'l', type: 0, path: '/' }],
}

function data(records: ServerRow[]) {
  return { ...EMPTY_OPTIONS, curr: 1, limit: 10, count: records.length, records, superAdmin: true }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'warning').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.mocked(fetchLocalSuperAdmin).mockResolvedValue(true)
  vi.mocked(fetchPage).mockResolvedValue(data([row, { ...row, id: 'b', listen: 'abc', listenValid: false, serverName: '*.b' }]))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function show() {
  const page = mount(ServerPage, { global: { stubs: { DescrModal: true, PreviewModal: true, ImportModal: true, ServerFormModal: true } } })
  await flushPromises()
  return page
}
const confirmation = () => vi.mocked(Modal.confirm).mock.calls.at(-1)![0]

it('toolbar add button first', async () => {
  const page = await show()
  expect(page.get('h1').text()).toBe('menuStr.server')
  expect(page.findAll('.spa-toolbar button').map(b => b.attributes('data-action'))).toEqual(['add-server', 'import', 'test-port', 'del-all', 'search'])
  expect(page.get('[data-action="add-server"]').text()).toBe('serverStr.add')
})

it('row edit and clone buttons', async () => {
  const page = await show()
  expect(page.get('.actions').findAll('button').map(b => b.text()))
    .toEqual(['preview', 'edit', 'clone', 'del', 'up', 'down'].map(key => 'commonStr.' + key))
})

it('clone asks confirmClone first', async () => {
  const page = await show()
  await page.get('[data-action="clone"]').trigger('click')
  expect(confirmation().content).toBe('serverStr.confirmClone')
  expect(page.findComponent(ServerFormModal).exists()).toBe(false)
  await confirmation().onOk!()
  expect(page.getComponent(ServerFormModal).props()).toMatchObject({ open: true, mode: 'clone', id: 'a' })
})

it('columns in legacy order', async () => {
  const page = await show()
  expect(page.findAll('thead th').map(th => th.text()).filter(Boolean)).toEqual([
    'serverStr.transpondType', 'serverStr.listen', 'serverStr.serverName', 'serverStr.sslOption',
    'serverStr.proxyTarget', 'serverStr.status', 'serverStr.descr', 'commonStr.operation',
  ])
  expect(page.get('thead input').attributes('aria-label')).toBe('remoteStr.selectAll')
  expect(page.get('tbody input').attributes('aria-label')).toBe('serverStr.listen 443')
})

it('empty shows noData', async () => {
  vi.mocked(fetchPage).mockResolvedValueOnce(data([]))
  expect((await show()).text()).toContain('commonStr.noData')
})

it('read-only empty list shows noData', async () => {
  vi.mocked(fetchPage).mockResolvedValue({ ...data([]), superAdmin: false })
  const page = await show()
  expect(page.text()).toContain('commonStr.noData')
  expect(page.text()).toContain('spaStr.readOnly')
  for (const selector of ['[data-action="test-port"]', '#server-keywords', '[data-action="search"]']) {
    expect(page.find(selector).exists(), selector).toBe(true)
  }
  for (const action of ['add-server', 'import', 'del-all']) {
    expect(page.find('[data-action="' + action + '"]').exists(), action).toBe(false)
  }
})

it('listen invalid tag only on invalid row', async () => {
  const page = await show()
  expect(page.findAll('.listen-invalid')).toHaveLength(1)
  expect(page.get('[data-row-key="b"] .listen-invalid').text()).toBe('serverStr.listenInvalid')
})

it('server name link rules', async () => {
  const page = await show()
  expect(page.get('tbody a').attributes()).toMatchObject({ href: 'https://a.test:443', target: '_blank', rel: 'noopener noreferrer' })
  const invalid = page.get('[data-row-key="b"]')
  expect(invalid.find('a').exists()).toBe(false)
  expect(invalid.text()).toContain('*.b')
})

it('ssl cell texts', async () => {
  const page = await show()
  expect(page.text()).toContain('serverStr.ssl：commonStr.yes')
  expect(page.text()).toContain('serverStr.httpToHttps：commonStr.yes')
  expect(page.text()).toContain('serverStr.http2：commonStr.no')
})

it('enter in keywords searches page one', async () => {
  vi.mocked(fetchPage).mockResolvedValueOnce({ ...data([row]), curr: 2, count: 11 })
  const input = (await show()).get('#server-keywords')
  await input.setValue('abc')
  await input.trigger('keydown', { key: 'Enter', keyCode: 13 })
  expect(fetchPage).toHaveBeenLastCalledWith({ curr: 1, limit: 10 }, 'abc')
})

it('keywords sent untrimmed', async () => {
  const page = await show()
  await page.get('#server-keywords').setValue(' 8080 ')
  await page.get('[data-action="search"]').trigger('click')
  expect(fetchPage).toHaveBeenLastCalledWith({ curr: 1, limit: 10 }, ' 8080 ')
})

it('switch failure reverts and notifies', async () => {
  let fail!: (error: Error) => void
  vi.mocked(setEnable).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  const page = await show()
  await page.get('.ant-switch').trigger('click')
  expect(setEnable).toHaveBeenCalledWith('a', false)
  expect(page.get('.ant-switch').classes()).not.toContain('ant-switch-checked')
  fail(new Error())
  await flushPromises()
  expect(page.get('.ant-switch').classes()).toContain('ant-switch-checked')
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
})

it('delete confirm uses commonStr.confirmDel', async () => {
  const page = await show()
  await page.get('[data-action="del"]').trigger('click')
  expect(confirmation().content).toBe('commonStr.confirmDel')
  await confirmation().onOk!()
  expect(removeServers).toHaveBeenCalledWith(['a'])
  expect(fetchPage).toHaveBeenCalledTimes(2)
})

it('batch delete without selection warns unselected and no confirm', async () => {
  const page = await show()
  await page.get('[data-action="del-all"]').trigger('click')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
})

it('batch delete network error shows errorInfo', async () => {
  vi.mocked(removeServers).mockRejectedValueOnce(new Error())
  const page = await show()
  await page.get('thead input').setValue(true)
  await page.get('[data-action="del-all"]').trigger('click')
  await confirmation().onOk!()
  expect(removeServers).toHaveBeenCalledWith(['a', 'b'])
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
})

async function confirmTest() {
  const page = await show()
  await page.get('[data-action="test-port"]').trigger('click')
  expect(confirmation().content).toBe('serverStr.testAllPort')
  await confirmation().onOk!()
}

it('test port no conflict shows noPortUsed', async () => {
  vi.mocked(testPorts).mockResolvedValueOnce({ success: true, status: '200' })
  await confirmTest()
  expect(message.success).toHaveBeenCalledWith('serverStr.noPortUsed')
})

it('test port conflict shows msg in modal', async () => {
  vi.mocked(testPorts).mockResolvedValueOnce({ success: false, status: '400', msg: '<b>443</b>' })
  await confirmTest()
  expect(Modal.warning).toHaveBeenCalledWith({ content: '<b>443</b>' })
})

it('test port network error shows errorInfo', async () => {
  vi.mocked(testPorts).mockRejectedValueOnce(new Error())
  await confirmTest()
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
})

it('descr button shows text with pre-wrap', async () => {
  const page = await show()
  const button = page.get('[data-action="descr"]')
  expect(button.text()).toBe('a\nb')
  expect(button.attributes('style')).toContain('white-space: pre-wrap')
  await button.trigger('click')
  const descr = page.getComponent(DescrModal)
  expect(descr.props()).toMatchObject({ id: 'a', titleKey: 'serverStr.descr', waitForRead: true })
  descr.vm.$emit('saved', 'edited')
  await flushPromises()
  expect(button.text()).toBe('edited')
  expect(fetchPage).toHaveBeenCalledTimes(1)
})

it('location descr opens DescrModal with custom actions', async () => {
  const page = await show()
  await page.get('.location-item button').trigger('click')
  const descr = page.getComponent(DescrModal)
  expect(descr.props()).toMatchObject({ id: 'l', waitForRead: true, readAction: 'getLocationDescr', writeAction: 'setLocationDescr' })
  descr.vm.$emit('saved', 'changed')
  await flushPromises()
  expect(fetchPage).toHaveBeenCalledTimes(2)
})

function fakeLocation() {
  const replace = vi.fn()
  vi.stubGlobal('window', Object.create(window, { location: { value: { pathname: '/adminPage/server', search: '?curr=2', replace } } }))
  return replace
}

it('pageData 404 on a remote node shows node outdated', async () => {
  const replace = fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
  vi.mocked(fetchPage).mockRejectedValueOnce(new ApiError('', 404))
  const page = await show()
  expect(page.get('.ant-alert-error').text()).toContain('OUTDATED')
  expect(page.get('.ant-alert-error button').text()).toBe('spaStr.reload')
  expect(page.text()).not.toContain('spaStr.loadFailed')
  expect(replace).not.toHaveBeenCalled()
  expect(fetchPage).toHaveBeenCalledTimes(1)
  await page.get('.ant-alert-error button').trigger('click')
  await flushPromises()
  expect(fetchPage).toHaveBeenCalledTimes(2)
  expect(page.text()).not.toContain('OUTDATED')
  expect(page.get('tbody').text()).toContain('a.test')
})

it('pageData 404 on local shows load error', async () => {
  const replace = fakeLocation()
  vi.mocked(nodeOutdatedMessage).mockResolvedValue(null)
  vi.mocked(fetchPage).mockRejectedValueOnce(new ApiError('', 404))
  const page = await show()
  expect(page.get('.ant-alert-error').text()).toContain('spaStr.loadFailed')
  expect(page.get('.ant-alert-error button').text()).toBe('spaStr.reload')
  expect(replace).not.toHaveBeenCalled()
})

it('stale 404 shows no notice', async () => {
  vi.mocked(nodeOutdatedMessage).mockResolvedValue('OUTDATED')
  const old = deferred<Awaited<ReturnType<typeof fetchPage>>>()
  vi.mocked(fetchPage).mockReturnValueOnce(old.promise)
  const page = await show()
  await page.get('[data-action="search"]').trigger('click')
  await flushPromises()
  old.reject(new ApiError('', 404))
  await flushPromises()
  expect(fetchPage).toHaveBeenCalledTimes(2)
  expect(nodeOutdatedMessage).not.toHaveBeenCalled()
  expect(page.text()).not.toContain('OUTDATED')
  expect(page.get('tbody').text()).toContain('a.test')
})

it('404 overtaken while asking the node shows no notice', async () => {
  const asked = deferred<string | null>()
  const newer = deferred<Awaited<ReturnType<typeof fetchPage>>>()
  vi.mocked(nodeOutdatedMessage).mockReturnValueOnce(asked.promise)
  vi.mocked(fetchPage).mockRejectedValueOnce(new ApiError('', 404)).mockReturnValueOnce(newer.promise)
  const page = await show()
  await page.get('[data-action="search"]').trigger('click')
  asked.resolve('OUTDATED')
  await flushPromises()
  newer.reject(new ApiError('', 500))
  await flushPromises()
  expect(nodeOutdatedMessage).toHaveBeenCalledTimes(1)
  expect(page.get('.ant-alert-error').text()).toContain('spaStr.loadFailed')
  expect(page.text()).not.toContain('OUTDATED')
})

it('pageData 500 shows load error and reload recovers', async () => {
  vi.mocked(fetchPage).mockRejectedValueOnce(new ApiError('', 500))
  const page = await show()
  expect(page.text()).toContain('spaStr.loadFailed')
  await page.get('.ant-alert button').trigger('click')
  await flushPromises()
  expect(page.text()).not.toContain('spaStr.loadFailed')
  expect(page.get('tbody').text()).toContain('a.test')
})

it('keeps every action tied to its server even when names are missing', async () => {
  vi.mocked(fetchPage).mockResolvedValueOnce(data([{ ...row, serverName: null, descr: null }]))
  const page = await show()
  expect(page.get('tbody').text()).toContain('serverStr.all')
  expect(page.get('[data-action="descr"]').text()).toBe('commonStr.edit')
  expect(page.findAll('.actions button').map(button => button.attributes('data-row-id'))).toEqual(Array(6).fill('a'))
  await page.get('[data-action="preview"]').trigger('click')
  expect(page.getComponent({ name: 'PreviewModal' }).props()).toMatchObject({ open: true, type: 'server', id: 'a' })
})

it.each([
  ['a.example.com', 'a.example.com'], ['  a.example.com ', 'a.example.com'], ['', undefined], ['  ', undefined], [null, undefined],
])('server preview shows trimmed server name subtitle (%j)', async (serverName, subtitle) => {
  // 目標放第二列，確認副標取自按下的那一列
  vi.mocked(fetchPage).mockResolvedValueOnce(data([{ ...row, id: 'other', serverName: 'other.test' }, { ...row, serverName }]))
  const page = await show()
  await page.get('[data-row-key="a"] [data-action="preview"]').trigger('click')
  const preview = page.getComponent(PreviewModal)
  expect(preview.props()).toMatchObject({ open: true, type: 'server', id: 'a' })
  expect(preview.props('subtitle')).toBe(subtitle)
  preview.vm.$emit('close')
  await flushPromises()
  expect(page.findComponent(PreviewModal).exists()).toBe(false)
})

it('import keeps the active search and page', async () => {
  const page = await show()
  vi.mocked(fetchPage).mockResolvedValueOnce({ ...data([row]), count: 11, curr: 2 })
  await page.get('#server-keywords').setValue(' 443 ')
  await page.get('[data-action="search"]').trigger('click')
  await flushPromises()
  await page.get('#server-keywords').setValue('pending')
  await page.get('[data-action="import"]').trigger('click')
  const dialog = page.getComponent({ name: 'ImportModal' })
  expect(dialog.props('open')).toBe(true)
  dialog.vm.$emit('imported')
  expect(fetchPage).toHaveBeenLastCalledWith({ curr: 2, limit: 10 }, ' 443 ')
})

it('ignores a late 404 after a newer search has succeeded', async () => {
  const replace = vi.fn()
  const location = { pathname: '/adminPage/server', search: '?curr=2', replace }
  vi.stubGlobal('window', Object.create(window, { location: { value: location } }))
  let rejectOld!: (error: Error) => void
  vi.mocked(fetchPage).mockReturnValueOnce(new Promise((_, reject) => { rejectOld = reject }))
  const page = await show()
  await page.get('#server-keywords').setValue('a.test')
  await page.get('[data-action="search"]').trigger('click')
  await flushPromises()
  expect(page.get('tbody').text()).toContain('a.test')
  rejectOld(new ApiError('', 404))
  await flushPromises()
  expect(replace).not.toHaveBeenCalled()
  expect(page.text()).not.toContain('spaStr.loadFailed')
})

// 兩列都帶描述，才能確認唯讀時描述改以文字留在畫面上。
const described: ServerRow[] = ['a', 'b'].map(id => ({
  ...row, id, descr: 'server descr', locations: [{ id: 'l' + id, type: 0, path: '/', descr: 'location descr' }],
}))
type Page = Awaited<ReturnType<typeof show>>

function controlCounts(page: Page) {
  const actions = ['add-server', 'import', 'del-all', 'edit', 'clone', 'del', 'descr']
  const labelled = (text: string) => page.findAll('button').filter(button => button.text() === text).length
  return {
    ...Object.fromEntries(actions.map(name => [name, page.findAll(`[data-action="${name}"]`).length])),
    checkbox: page.findAll('input[type="checkbox"]').length,
    up: labelled('commonStr.up'),
    down: labelled('commonStr.down'),
    locationDescr: page.findAll('.location-item button').length,
  }
}
const switchesDisabled = (page: Page) => page.findAll('.ant-switch').map(item => (item.element as HTMLButtonElement).disabled)

function expectWritable(page: Page) {
  expect(page.findAll('tbody tr[data-row-key]')).toHaveLength(2)
  expect(page.text()).not.toContain('spaStr.readOnly')
  expect(controlCounts(page)).toEqual({
    'add-server': 1, import: 1, 'del-all': 1, edit: 2, clone: 2, del: 2, descr: 2,
    checkbox: 3, up: 2, down: 2, locationDescr: 2,
  })
  expect(switchesDisabled(page)).toEqual([false, false])
}

function expectReadOnly(page: Page) {
  // 先確認資料列與唯讀提示都在，載入中的數量 0 不算數。
  expect(page.findAll('tbody tr[data-row-key]')).toHaveLength(2)
  expect(page.text()).toContain('spaStr.readOnly')
  expect(controlCounts(page)).toEqual({
    'add-server': 0, import: 0, 'del-all': 0, edit: 0, clone: 0, del: 0, descr: 0,
    checkbox: 0, up: 0, down: 0, locationDescr: 0,
  })
  expect(page.findAll('thead th')).toHaveLength(8)
  expect(switchesDisabled(page)).toEqual([true, true])
  for (const id of ['a', 'b']) {
    const text = page.get(`[data-row-key="${id}"]`).text()
    expect(text).toContain('server descr')
    expect(text).toContain('location descr')
  }
}

it('shows write controls only when both flags are true', async () => {
  vi.mocked(fetchPage).mockResolvedValue(data(described))
  expectWritable(await show())
  for (const [node, local] of [[true, false], [false, true], [false, false]]) {
    vi.mocked(fetchPage).mockResolvedValue({ ...data(described), superAdmin: node })
    vi.mocked(fetchLocalSuperAdmin).mockResolvedValue(local)
    expectReadOnly(await show())
  }
})

it('missing superAdmin field is read only', async () => {
  const { superAdmin: _, ...missing } = data(described)
  vi.mocked(fetchPage).mockResolvedValue(missing)
  expectReadOnly(await show())
})

it('local role failure is read only', async () => {
  vi.mocked(fetchPage).mockResolvedValue(data(described))
  vi.mocked(fetchLocalSuperAdmin).mockRejectedValue(new ApiError('', 500))
  expectReadOnly(await show())
  expect(message.error).not.toHaveBeenCalled()
})

it('stays read only while the local role is pending', async () => {
  vi.mocked(fetchPage).mockResolvedValue(data(described))
  for (const superAdmin of [true, false]) {
    const local = deferred<boolean>()
    vi.mocked(fetchLocalSuperAdmin).mockReturnValue(local.promise)
    const page = await show()
    expectNoWriteControls(page)
    local.resolve(superAdmin)
    await flushPromises()
    if (superAdmin) expectWritable(page)
    else expectReadOnly(page)
  }
  // 相反順序：本機先回、節點未回。首次載入還沒有資料列，以工具列確認畫面已畫出來。
  for (const superAdmin of [true, false]) {
    const node = deferred<ReturnType<typeof data>>()
    vi.mocked(fetchPage).mockReturnValue(node.promise)
    vi.mocked(fetchLocalSuperAdmin).mockResolvedValue(superAdmin)
    const page = await show()
    expect(page.findAll('.spa-toolbar [data-action="test-port"]')).toHaveLength(1)
    expect(page.text()).not.toContain('spaStr.readOnly')
    expect(Object.entries(controlCounts(page)).filter(([, count]) => count > 0)).toEqual([])
    node.resolve(data(described))
    await flushPromises()
    if (superAdmin) expectWritable(page)
    else expectReadOnly(page)
  }
})

it('read only keeps search preview and test port', async () => {
  vi.mocked(fetchPage).mockResolvedValue({ ...data(described), superAdmin: false })
  vi.mocked(testPorts).mockResolvedValueOnce({ success: true, status: '200' })
  const page = await show()
  expectReadOnly(page)
  expect(page.findAll('.spa-toolbar button').map(b => b.attributes('data-action'))).toEqual(['test-port', 'search'])
  expect(page.findAll('.actions button').map(b => b.attributes('data-action'))).toEqual(['preview', 'preview'])
  expect(page.findAll('.actions').map(cell => cell.findAll('button').length)).toEqual([1, 1])
  await page.get('[data-row-key="b"] [data-action="preview"]').trigger('click')
  expect(page.getComponent({ name: 'PreviewModal' }).props()).toMatchObject({ open: true, type: 'server', id: 'b' })
  await page.get('[data-action="test-port"]').trigger('click')
  await confirmation().onOk!()
  expect(message.success).toHaveBeenCalledWith('serverStr.noPortUsed')
  await page.get('#server-keywords').setValue('abc')
  await page.get('[data-action="search"]').trigger('click')
  expect(fetchPage).toHaveBeenLastCalledWith({ curr: 1, limit: 10 }, 'abc')
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

// 搜尋失敗後按重新載入，節點與本機角色都停在未回應。
async function failThenReload(page: Page) {
  const node = deferred<ReturnType<typeof data>>()
  const local = deferred<boolean>()
  vi.mocked(fetchPage).mockRejectedValueOnce(new ApiError('', 500)).mockReturnValueOnce(node.promise)
  vi.mocked(fetchLocalSuperAdmin).mockReturnValueOnce(local.promise)
  await page.get('[data-action="search"]').trigger('click')
  await flushPromises()
  expect(page.text()).toContain('spaStr.loadFailed')
  await page.get('.ant-alert button').trigger('click')
  await flushPromises()
  return { node: () => node.resolve(data(described)), local: (superAdmin: boolean) => local.resolve(superAdmin) }
}

async function showWritable() {
  vi.mocked(fetchPage).mockResolvedValue(data(described))
  const page = await show()
  expectWritable(page)
  return page
}

function expectNoWriteControls(page: Page) {
  // 兩個請求都結束前沒有唯讀提示，改以工具列與資料列確認畫面已畫出來。
  expect(page.findAll('.spa-toolbar [data-action="test-port"]')).toHaveLength(1)
  expect(page.findAll('tbody tr[data-row-key]')).toHaveLength(2)
  expect(page.text()).not.toContain('spaStr.readOnly')
  expect(Object.entries(controlCounts(page)).filter(([, count]) => count > 0)).toEqual([])
  expect(page.findAll('thead th')).toHaveLength(8)
  expect(switchesDisabled(page)).toEqual([true, true])
  for (const id of ['a', 'b']) {
    const text = page.get(`[data-row-key="${id}"]`).text()
    expect(text).toContain('server descr')
    expect(text).toContain('location descr')
  }
}

it('hides write controls while a reload after a failure is pending', async () => {
  const page = await showWritable()
  await failThenReload(page)
  expect(fetchLocalSuperAdmin).toHaveBeenCalledTimes(2)
  expectNoWriteControls(page)
})

it.each(['node', 'local'] as const)('stays read only after a reload when only the %s role has answered', async first => {
  const page = await showWritable()
  const { node, local } = await failThenReload(page)
  const answers = first === 'node' ? [node, () => local(true)] : [() => local(true), node]
  answers[0]()
  await flushPromises()
  expectNoWriteControls(page)
  answers[1]()
  await flushPromises()
  expectWritable(page)
})

it.each([[true, false], [false, true]])('ignores a late local role of %s after a newer reload answered %s', async (late, newest) => {
  const page = await showWritable()
  const old = await failThenReload(page)
  const current = await failThenReload(page)
  expectNoWriteControls(page)
  const expectNewest = newest ? expectWritable : expectReadOnly
  current.node()
  current.local(newest)
  await flushPromises()
  expectNewest(page)
  old.local(late)
  await flushPromises()
  expectNewest(page)
})
