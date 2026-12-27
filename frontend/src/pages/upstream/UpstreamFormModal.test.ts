import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { blockPreview, fetchDetail, saveLegacy } from './api'
import UpstreamFormModal from './UpstreamFormModal.vue'

vi.mock('./api', () => ({ fetchDetail: vi.fn(), saveLegacy: vi.fn(), blockPreview: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => { vi.unstubAllGlobals() })

const ParamStub = defineComponent({
  name: 'ParamListEditor',
  props: { modelValue: Array, showPosition: Boolean, showTemplateButtons: Boolean, addLabelKey: String },
  emits: ['update:modelValue'],
  template: '<div class="param-stub">{{ modelValue.length }}</div>',
})

const detail = {
  upstream: { id: 'u1', name: 'old', descr: null, proxyType: 0 as const, tactics: 'ip_hash', monitor: 0, configMode: null, rawContent: null },
  upstreamServerList: [{ server: '10.0.0.1', port: 80, weight: 2, failTimeout: null, maxFails: null, maxConns: null, status: 'down', param: null, monitorStatus: 1, enable: 1 }],
  paramJson: JSON.stringify([{ name: 'keepalive', value: '8' }]),
}

beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(message, 'error').mockImplementation(vi.fn() as never)
  vi.spyOn(message, 'warning').mockImplementation(vi.fn() as never)
  setMessages({
    'commonStr.ok': '確定', 'commonStr.close': '關閉', 'commonStr.submit': '提交', 'blockEditorStr.convert': 'CONVERT',
    'upstreamStr.noName': 'NONAME', 'upstreamStr.noFill': 'NOFILL', 'upstreamStr.proxyTips': 'PROXYTIPS',
    'upstreamStr.addServerBatch': 'BATCH', 'upstreamStr.extParam': 'EXTPARAM', 'upstreamStr.add': 'ADD', 'commonStr.edit': 'EDIT',
    'upstreamStr.loadTactics': 'TACTICS', 'upstreamStr.invalidPort': 'INVALIDPORT',
  })
  vi.mocked(fetchDetail).mockResolvedValue(detail)
  vi.mocked(saveLegacy).mockResolvedValue()
})

type Props = { open: boolean; mode: 'add' | 'edit' | 'clone'; id?: string }
async function mountForm(props: Props) {
  const wrapper = mount(UpstreamFormModal, { props, global: { stubs: { ParamListEditor: ParamStub } } })
  await flushPromises()
  return wrapper
}
const label = (el: Element) => el.textContent!.replace(/\s/g, '')
const nameInput = () => document.getElementById('name') as HTMLInputElement
const rowCount = () => document.querySelectorAll('.server-rows tbody tr.ant-table-row').length
const buttonOf = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal button')].find(b => label(b) === text)
async function click(text: string) {
  buttonOf(text)!.click()
  await flushPromises()
}
async function submit() {
  document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
}
async function typeName(value: string) {
  nameInput().value = value
  nameInput().dispatchEvent(new Event('input'))
  await flushPromises()
}
async function batch(text: string) {
  await click('BATCH')
  const areas = document.querySelectorAll<HTMLTextAreaElement>('textarea')
  const area = areas[areas.length - 1]
  area.value = text
  area.dispatchEvent(new Event('input'))
  await flushPromises()
  const footers = document.querySelectorAll('.ant-modal-footer')
  footers[footers.length - 1].querySelector<HTMLButtonElement>('.ant-btn-primary')!.click()
  await flushPromises()
}

it('opens blank after editing another upstream', async () => {
  const wrapper = await mountForm({ open: true, mode: 'edit', id: 'u1' })
  expect(nameInput().value).toBe('old')
  expect(rowCount()).toBe(1)
  expect(buttonOf('CONVERT')).toBeTruthy()
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true, mode: 'add', id: undefined })
  await flushPromises()
  expect(nameInput().value).toBe('')
  expect(rowCount()).toBe(0)
  expect(buttonOf('CONVERT')).toBeUndefined()
  await typeName('fresh')
  await submit()
  expect(saveLegacy).toHaveBeenCalledWith({ id: '', name: 'fresh', proxyType: 0, tactics: '' }, '[]', '[]')
})

it('edit loads detail and saves', async () => {
  const wrapper = await mountForm({ open: true, mode: 'edit', id: 'u1' })
  await submit()
  expect(saveLegacy).toHaveBeenCalledWith(
    { id: 'u1', name: 'old', proxyType: 0, tactics: 'ip_hash' },
    JSON.stringify([{ name: 'keepalive', value: '8', position: 0 }]),
    expect.any(String),
  )
  const servers = JSON.parse(vi.mocked(saveLegacy).mock.calls[0][2])
  expect(servers).toEqual([{ enable: 1, server: '10.0.0.1', port: '80', weight: '2', maxFails: '', maxConns: '', failTimeout: '', status: 'down', param: '' }])
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('validation failures warn and send nothing', async () => {
  await mountForm({ open: true, mode: 'add' })
  await submit()
  expect(message.warning).toHaveBeenCalledWith('NONAME')
  await typeName('x')
  await batch('10.0.0.4')
  await submit()
  expect(message.warning).toHaveBeenCalledWith('NOFILL')
  expect(saveLegacy).not.toHaveBeenCalled()
})

it('a batch row with a non-numeric port warns and sends nothing (E-581)', async () => {
  await mountForm({ open: true, mode: 'add' })
  await typeName('x')
  await batch('1.1.1.1:80abc')
  await submit()
  expect(message.warning).toHaveBeenCalledWith('INVALIDPORT')
  expect(saveLegacy).not.toHaveBeenCalled()
})

it('the port field shows exactly what was entered, never a look-alike number (E-581)', async () => {
  await mountForm({ open: true, mode: 'add' })
  await batch('1.1.1.1:1e3, 1.1.1.2:0x50, 1.1.1.3:80.5, 1.1.1.4:80abc, 1.1.1.5:8080')
  const ports = [...document.querySelectorAll<HTMLInputElement>('.server-rows input[aria-label="upstreamStr.port"]')]
    .map(input => input.value)
  expect(ports).toEqual(['1e3', '0x50', '80.5', '80abc', '8080'])
})

it('backend errors go through notifyError', async () => {
  vi.mocked(saveLegacy).mockRejectedValue(new ApiError('sameName'))
  const wrapper = await mountForm({ open: true, mode: 'add' })
  await typeName('x')
  await submit()
  expect(message.error).toHaveBeenCalledWith('sameName')
  expect(wrapper.emitted('saved')).toBeUndefined()
})

it('tcp hides tactics', async () => {
  const wrapper = await mountForm({ open: true, mode: 'add' })
  expect(document.querySelector('#upstream-tactics-row')).not.toBeNull()
  expect(document.querySelector('.ant-modal')!.textContent).toContain('PROXYTIPS')
  wrapper.findAllComponents({ name: 'ASelect' })[0].vm.$emit('update:value', 1)
  await flushPromises()
  expect(document.querySelector('#upstream-tactics-row')).toBeNull()
  expect(document.querySelector('.ant-modal')!.textContent).not.toContain('PROXYTIPS')
})

it('batch appends rows', async () => {
  await mountForm({ open: true, mode: 'edit', id: 'u1' })
  await batch('10.0.0.2:81, 10.0.0.3:82')
  expect(rowCount()).toBe(3)
  await submit()
  const servers = JSON.parse(vi.mocked(saveLegacy).mock.calls[0][2])
  expect(servers.map((s: { server: string; enable: number }) => [s.server, s.enable])).toEqual([['10.0.0.1', 1], ['10.0.0.2', 1], ['10.0.0.3', 1]])
})

it('ext params only written back on ok', async () => {
  const wrapper = await mountForm({ open: true, mode: 'edit', id: 'u1' })
  await click('EXTPARAM')
  const editor = wrapper.findComponent(ParamStub)
  const edited = [{ key: 'n1', name: 'least_time', value: 'header', position: 1 }]
  editor.vm.$emit('update:modelValue', edited)
  await flushPromises()
  // 關閉丟棄
  const closeBtn = () => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')].filter(b => label(b) === '關閉').pop()!
  closeBtn().click()
  await flushPromises()
  await submit()
  expect(vi.mocked(saveLegacy).mock.calls[0][1]).toBe(JSON.stringify([{ name: 'keepalive', value: '8', position: 0 }]))
  // 再開一次，確定才寫回
  await click('EXTPARAM')
  wrapper.findComponent(ParamStub).vm.$emit('update:modelValue', edited)
  await flushPromises()
  const footers = document.querySelectorAll('.ant-modal-footer')
  footers[footers.length - 1].querySelector<HTMLButtonElement>('.ant-btn-primary')!.click()
  await flushPromises()
  await submit()
  expect(vi.mocked(saveLegacy).mock.calls[1][1]).toBe(JSON.stringify([{ name: 'least_time', value: 'header', position: 1 }]))
})

it('clone hides convert and clears id', async () => {
  await mountForm({ open: true, mode: 'clone', id: 'u1' })
  expect(nameInput().value).toBe('old')
  expect(buttonOf('CONVERT')).toBeUndefined()
  await submit()
  expect(vi.mocked(saveLegacy).mock.calls[0][0].id).toBe('')
})

it('convert emits block options with convertLegacy', async () => {
  vi.mocked(blockPreview).mockResolvedValue({ header: 'upstream old', body: '\n    server 10.0.0.1:80;\n' })
  const wrapper = await mountForm({ open: true, mode: 'edit', id: 'u1' })
  expect(document.getElementById('convertBlock')).toBe(buttonOf('CONVERT'))
  await click('CONVERT')
  expect(blockPreview).toHaveBeenCalledWith('u1')
  expect(wrapper.emitted('convert')![0][0]).toEqual({
    kind: 'upstream', id: 'u1', header: 'upstream old', body: '\n    server 10.0.0.1:80;\n', context: 'http-upstream', convertLegacy: true,
  })
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('convert failure notifies and stays open', async () => {
  vi.mocked(blockPreview).mockRejectedValue(new ApiError('壞'))
  const wrapper = await mountForm({ open: true, mode: 'edit', id: 'u1' })
  await click('CONVERT')
  expect(message.error).toHaveBeenCalledWith('壞')
  expect(wrapper.emitted('convert')).toBeUndefined()
  expect(wrapper.emitted('close')).toBeUndefined()
})

type DetailUpstream = Awaited<ReturnType<typeof fetchDetail>>['upstream']
function mockProxyType(proxyType: DetailUpstream['proxyType']) {
  vi.mocked(fetchDetail).mockResolvedValue({ ...detail, upstream: { ...detail.upstream, proxyType } })
}
const typeSelect = (wrapper: Awaited<ReturnType<typeof mountForm>>) => wrapper.findAllComponents({ name: 'ASelect' })[0]
async function chooseType(wrapper: Awaited<ReturnType<typeof mountForm>>, value: 0 | 1) {
  typeSelect(wrapper).vm.$emit('update:value', value)
  await flushPromises()
}
const convertButton = () => document.getElementById('convertBlock') as HTMLButtonElement

it('invalid type must be chosen', async () => {
  mockProxyType(2)
  const wrapper = await mountForm({ open: true, mode: 'edit', id: 'u1' })
  expect(typeSelect(wrapper).props('value')).toBeUndefined()
  expect(document.querySelector('#upstream-tactics')).toBeNull()
  expect(convertButton().disabled).toBe(true)
  await submit()
  expect(message.warning).toHaveBeenCalledWith('upstreamStr.invalidProxyType')
  expect(saveLegacy).not.toHaveBeenCalled()
  await chooseType(wrapper, 0)
  expect(document.querySelector('#upstream-tactics')).not.toBeNull()
  await submit()
  expect(saveLegacy).toHaveBeenCalledTimes(1)
  expect(vi.mocked(saveLegacy).mock.calls[0][0]).toEqual({ id: 'u1', name: 'old', proxyType: 0, tactics: 'ip_hash' })
})

it('invalid type can convert once TCP/UDP is chosen', async () => {
  mockProxyType(2)
  vi.mocked(blockPreview).mockResolvedValue({ header: 'upstream old', body: '' })
  const wrapper = await mountForm({ open: true, mode: 'edit', id: 'u1' })
  expect(convertButton().disabled).toBe(true)
  await chooseType(wrapper, 1)
  expect(convertButton().disabled).toBe(false)
  await click('CONVERT')
  expect(wrapper.emitted('convert')![0][0]).toMatchObject({ id: 'u1', context: 'stream-upstream' })
})

it('clone with an invalid type', async () => {
  mockProxyType(2)
  const wrapper = await mountForm({ open: true, mode: 'clone', id: 'u1' })
  expect(typeSelect(wrapper).props('value')).toBeUndefined()
  expect(document.querySelector('#upstream-tactics')).toBeNull()
  await submit()
  expect(message.warning).toHaveBeenCalledWith('upstreamStr.invalidProxyType')
  expect(saveLegacy).not.toHaveBeenCalled()
  await chooseType(wrapper, 0)
  await submit()
  expect(vi.mocked(saveLegacy).mock.calls[0][0]).toMatchObject({ id: '', proxyType: 0 })
})

it.each([['null', null], ['missing', undefined]])('null type stays http (%s)', async (_, proxyType) => {
  mockProxyType(proxyType)
  const wrapper = await mountForm({ open: true, mode: 'edit', id: 'u1' })
  expect(typeSelect(wrapper).props('value')).toBe(0)
  expect(convertButton().disabled).toBe(false)
  await submit()
  expect(message.warning).not.toHaveBeenCalled()
  expect(vi.mocked(saveLegacy).mock.calls[0][0].proxyType).toBe(0)
})
