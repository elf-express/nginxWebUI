import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Select } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import FormModal from '../../shared/components/FormModal.vue'
import { fromParamJson, toParamJson } from '../../shared/params'
import { fetchDetail, saveServer } from './api'
import { formFromDetail, newServerForm, toServerJson } from './form'
import { toLocationJsonItem } from './locations'
import { EMPTY_OPTIONS, type ServerDetail } from './types'
import ServerFormModal from './ServerFormModal.vue'
import SslSection from './SslSection.vue'

vi.mock('./api', () => ({ fetchDetail: vi.fn(), saveServer: vi.fn() }))
enableAutoUnmount(afterEach)
const detail = {
  server: { id: '1', listen: '[::1]:8443', ssl: 1, rewriteListen: '1.2.3.4:8080', def: 1, proxyProtocol: 1, ipv6: 1 },
  locationList: ['/', '/foo', '/bar'].map(path => ({
    path, id: path, enable: 1, type: 0, value: 'http://localhost', upstreamType: 'http',
    upstreamId: '', upstreamPath: '', rootPath: '', rootPage: '', rootType: 'root',
    header: 1, headerHost: '$host', websocket: 1, cros: 0, returnUrl: '', returnPath: 0,
  })),
  paramJson: '[{"name":"foo","value":"bar","id":"old"}]',
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(fetchDetail).mockResolvedValue(detail)
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function open(mode: 'add' | 'edit' | 'clone' = 'add', options = EMPTY_OPTIONS) {
  const page = mount(ServerFormModal, {
    props: { open: true, mode, options, id: mode === 'add' ? undefined : '1' },
    global: { stubs: { FormModal: { props: ['title'], template: '<div><slot/></div>' } } },
  })
  await flushPromises()
  const modal = () => page.getComponent(FormModal)
  const form = () => page.getComponent(SslSection).props('form')
  const select = (id: string) => page.findAllComponents(Select).find(s => s.props('id') === id)!
  async function choose(id: string, value: number) {
    select('server-' + id).vm.$emit('update:value', value)
    await flushPromises()
  }
  async function submit() {
    modal().vm.$emit('submit')
    await flushPromises()
  }
  return { page, modal, form, select, choose, submit }
}

it('add title and defaults', async () => {
  const { modal, form } = await open()
  expect(modal().props('title')).toBe('serverStr.add')
  expect(form()).toEqual(newServerForm(EMPTY_OPTIONS))
})
it('edit title and fills fields', async () => {
  const { modal, page } = await open('edit')
  expect(modal().props('title')).toBe('serverStr.edit')
  expect(page.get<HTMLInputElement>('#server-ip').element.value).toBe('::1')
  expect(page.get<HTMLInputElement>('#server-port').element.value).toBe('8443')
})
it('clone title edit and empty id', async () => {
  const { modal, submit } = await open('clone')
  expect(modal().props('title')).toBe('serverStr.edit')
  await submit()
  expect(JSON.parse(vi.mocked(saveServer).mock.calls[0][0]).id).toBe('')
})
it('proxy type toggles fields and keeps values', async () => {
  const { page, choose } = await open()
  await page.get('#server-serverName').setValue('foo')
  await choose('proxyType', 1)
  expect(page.find('#server-serverName').exists()).toBe(false)
  expect(page.find('#server-proxyUpstreamId').exists()).toBe(true)
  expect(page.find('#server-ssl').exists()).toBe(true)
  await choose('proxyType', 0)
  expect(page.get<HTMLInputElement>('#server-serverName').element.value).toBe('foo')
})
it('placeholders and options', async () => {
  const { page, select, choose } = await open()
  expect(page.get('#server-ip').attributes('placeholder')).toBe('serverStr.ipDefault')
  expect(page.get('#server-port').attributes('placeholder')).toBe('serverStr.port')
  expect(page.get('#server-serverName').attributes('placeholder')).toBe('serverStr.example: www.baidu.com')
  expect(select('server-proxyType').props('options')!.map(o => o.label)).toEqual(['http/https', 'TCP', 'UDP'])
  expect(select('server-passwordId').props('options')![0].label).toBe('--serverStr.noPass--')
  await choose('proxyType', 1)
  expect(select('server-proxyUpstreamId').props('options')).toEqual([{ label: 'serverStr.noUpstream', value: '' }])
})
it('three checkboxes default off and load back', async () => {
  const { page } = await open()
  const values = () => ['def','proxyProtocol','ipv6'].map(key => page.get<HTMLInputElement>('#server-' + key).element.checked)
  expect(values()).toEqual([false, false, false])
  await page.setProps({ mode: 'edit', id: '1' })
  await flushPromises()
  expect(values()).toEqual([true, true, true])
})
it('submit blocked with message', async () => {
  const { page, submit, choose } = await open()
  async function blocked(key: string) {
    await submit()
    expect(message.warning).toHaveBeenLastCalledWith('serverStr.' + key)
    expect(saveServer).not.toHaveBeenCalled()
  }
  await blocked('noPort')
  await page.get('#server-port').setValue('abc')
  await blocked('listenInvalid')
  await page.get('#server-port').setValue('443')
  await choose('ssl', 1)
  await page.get('#server-rewritePort').setValue('abc')
  await blocked('listenInvalid')
  await choose('proxyType', 1)
  await blocked('noTcpUpstream')
  expect(message.warning).toHaveBeenCalledTimes(4)
})
const sentLocations = () => JSON.parse(vi.mocked(saveServer).mock.calls[0][2]) as Record<string, unknown>[]
it('edit submit sends location ids', async () => {
  await (await open('edit')).submit()
  expect(saveServer).toHaveBeenCalledWith(toServerJson(formFromDetail(detail, 'edit')), expect.any(String), expect.any(String))
  const items = sentLocations()
  expect(items.map(l => l.id)).toEqual(['/', '/foo', '/bar'])
  expect(items).toEqual(detail.locationList.map(toLocationJsonItem))
  for (const item of items) {
    expect(item).not.toHaveProperty('serverId')
    expect(item).not.toHaveProperty('descr')
  }
})
it('clone submit sends no location ids', async () => {
  await (await open('clone')).submit()
  const items = sentLocations()
  expect(items).toHaveLength(3)
  for (const item of items) expect(item).not.toHaveProperty('id')
})
it('added row is sent without id', async () => {
  const { page, submit } = await open('edit')
  await page.get('[data-action=add-location]').trigger('click')
  await page.findAll('[data-location-row]')[3].get('input[placeholder*="127.0.0.1"]').setValue('http://local')
  await submit()
  const items = sentLocations()
  expect(items).toHaveLength(4)
  expect(items.filter(l => 'id' in l)).toHaveLength(3)
})
it('new http server sends empty locations', async () => {
  const { page, submit } = await open()
  await page.get('#server-port').setValue('80')
  await submit()
  expect(saveServer).toHaveBeenCalledWith(expect.any(String), '[]', '[]')
  expect(page.emitted('saved')).toHaveLength(1)
})
it('params passthrough when dialog not opened', async () => {
  await (await open('edit')).submit()
  expect(vi.mocked(saveServer).mock.calls[0][1]).toBe(toParamJson(fromParamJson(detail.paramJson), true))
})
it('double submit saves once', async () => {
  const { modal } = await open('edit')
  modal().vm.$emit('submit')
  modal().vm.$emit('submit')
  expect(saveServer).toHaveBeenCalledTimes(1)
})
it('stale detail response ignored', async () => {
  let resolve!: (data: ServerDetail) => void
  vi.mocked(fetchDetail).mockReturnValueOnce(new Promise(done => { resolve = done }))
  const { page, form, choose } = await open('edit')
  await page.setProps({ open: false })
  await page.setProps({ open: true, mode: 'add', id: undefined })
  resolve(detail)
  await flushPromises()
  expect(form()).toEqual(newServerForm(EMPTY_OPTIONS))
  await choose('ssl', 1)
  expect(page.get<HTMLInputElement>('#server-rewriteIp').element.value).toBe('')
})
it('option labels rendered as text', async () => {
  const name = '<img src=x onerror=window.__x=1>'
  const list = [{ id: 'x', name }]
  const { page, select, choose } = await open('add', { ...EMPTY_OPTIONS, upstreamTcpList: list, passwordList: list, certList: [{ id: 'x', domain: name }] })
  select('server-passwordId').vm.$emit('update:value', 'x')
  await flushPromises()
  expect(page.text()).toContain(name)
  expect(page.find('img').exists()).toBe(false)
  await choose('proxyType', 1)
  await choose('ssl', 1)
  await page.get('[data-action="select-cert"]').trigger('click')
  select('cert-select').vm.$emit('update:value', 'x')
  await flushPromises()
  expect(page.text().split(name)).toHaveLength(3)
  expect(page.find('img').exists()).toBe(false)
})
it('reset after edit clears rewrite ip', async () => {
  const { page, choose } = await open('edit')
  const rewrite = () => ['Ip','Port'].map(key => page.get<HTMLInputElement>('#server-rewrite' + key).element.value)
  expect(rewrite()).toEqual(['1.2.3.4', '8080'])
  await page.setProps({ open: false })
  await page.setProps({ open: true, mode: 'add', id: undefined })
  await choose('ssl', 1)
  expect(rewrite()).toEqual(['', '80'])
})
it('detail failure reports error and closes', async () => {
  vi.mocked(fetchDetail).mockRejectedValueOnce(new Error())
  const { page } = await open('edit')
  expect(message.error).toHaveBeenCalledWith('commonStr.errorInfo')
  expect(page.emitted('close')).toHaveLength(1)
})
it('save failure keeps form open and allows retry', async () => {
  vi.mocked(saveServer).mockRejectedValueOnce(new ApiError('serverStr.listenInvalid'))
  const { page, submit } = await open('edit')
  await submit()
  expect(message.error).toHaveBeenCalledWith('serverStr.listenInvalid')
  expect(page.emitted('saved')).toBeUndefined()
  expect(page.emitted('close')).toBeUndefined()
  await submit()
  expect(page.emitted('saved')).toHaveLength(1)
})

it('location area only for http', async () => {
  const { page, choose } = await open()
  expect(page.find('[data-action=add-location]').exists()).toBe(true)
  for (const type of [1, 2]) {
    await choose('proxyType', type)
    expect(page.find('[data-action=add-location]').exists()).toBe(false)
  }
})
it('submit uses editor location json', async () => {
  const { page, submit } = await open()
  await page.get('#server-port').setValue('80')
  await page.get('[data-action=add-location]').trigger('click')
  await page.get('[data-location-row] input[placeholder*="127.0.0.1"]').setValue('http://local')
  await submit()
  expect(JSON.parse(vi.mocked(saveServer).mock.calls[0][2])).toMatchObject([{ path: '/', value: 'http://local' }])
})
it('location noFill blocks submit', async () => {
  const { page, submit } = await open('clone')
  await page.get('[data-action=add-location]').trigger('click')
  await submit()
  expect(message.warning).toHaveBeenCalledWith('serverStr.noFill')
  expect(saveServer).not.toHaveBeenCalled()
})
it('tcp submit still sends location data', async () => {
  const { page, choose, submit, select } = await open('edit', {
    ...EMPTY_OPTIONS, upstreamTcpList: [{ id: 'u', name: 'pool' }],
  })
  await page.get('[data-action=add-location]').trigger('click')
  await choose('proxyType', 1)
  select('server-proxyUpstreamId').vm.$emit('update:value', 'u')
  await submit()
  const rows = JSON.parse(vi.mocked(saveServer).mock.calls[0][2])
  expect(rows).toHaveLength(4)
  expect(rows[1]).toMatchObject({ path: '/foo', websocket: 1 })
})

it('keeps the edit dialog closed until detail succeeds', async () => {
  let reject!: (error: Error) => void
  vi.mocked(fetchDetail).mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
  const { modal } = await open('edit')
  expect(modal().attributes('open')).toBe('false')
  reject(new Error())
  await flushPromises()
  expect(modal().attributes('open')).toBe('false')
})

it('blocks cancellation only while a certificate upload is pending', async () => {
  const { page, modal } = await open('edit')
  const ssl = page.getComponent(SslSection)
  ssl.vm.$emit('uploading', true)
  modal().vm.$emit('cancel')
  expect(page.emitted('close')).toBeUndefined()
  ssl.vm.$emit('uploading', false)
  modal().vm.$emit('cancel')
  expect(page.emitted('close')).toHaveLength(1)
})
