import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { message } from 'ant-design-vue'
import { setMessages } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import type { ParamRow } from '../../shared/params'
import { fetchAllowedDefs, saveTemplate, type GroupOption, type TemplateDetail } from './api'
import TemplateFormModal from './TemplateFormModal.vue'

vi.mock('./api', () => ({ fetchAllowedDefs: vi.fn(), saveTemplate: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)

const ParamStub = defineComponent({
  name: 'ParamListEditor',
  props: { modelValue: Array, showPosition: Boolean, showTemplateButtons: Boolean },
  emits: ['update:modelValue', 'namesChanged'],
  template: '<div class="param-stub" />',
})

const groupOptions: GroupOption[] = [
  { key: 'proxy', label: 'Proxy', desc: 'Reverse proxy' },
  { key: 'cors', label: 'CORS', desc: '' },
]

function detail(extra: Partial<TemplateDetail['template']> = {}, paramList: TemplateDetail['paramList'] = [{ name: 'if', value: '($x) { return 403; }' }]): TemplateDetail {
  return { template: { id: 't1', name: 'T1', groupName: 'cors', def: 'http,server', paramCount: paramList.length, refCount: 0, ...extra }, paramList }
}

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.mocked(fetchAllowedDefs).mockResolvedValue(null)
  vi.mocked(saveTemplate).mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function mountForm(d?: TemplateDetail) {
  const wrapper = mount(TemplateFormModal, { props: { detail: d, groupOptions }, global: { stubs: { ParamListEditor: ParamStub } } })
  await flushPromises()
  return wrapper
}
type Form = Awaited<ReturnType<typeof mountForm>>

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const tagInput = (tag: string) => $<HTMLInputElement>(`#defTags input[name=defTag][value=${tag}]`)!
const tagOf = (tag: string) => tagInput(tag).closest<HTMLElement>('.ant-tag')!
const checked = () => [...document.querySelectorAll<HTMLInputElement>('#defTags input[name=defTag]')].filter(i => i.checked).map(i => i.value)
const disabled = () => [...document.querySelectorAll<HTMLInputElement>('#defTags input[name=defTag]')].filter(i => i.disabled).map(i => i.value)

async function selectGroup(wrapper: Form, value: string) {
  wrapper.findComponent({ name: 'ASelect' }).vm.$emit('update:value', value)
  await flushPromises()
}

async function typeInto(id: string, value: string) {
  const input = $<HTMLInputElement>(`#${id}`)!
  input.value = value
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}

async function submit() {
  $<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
}

async function emitNames(wrapper: Form, rows: Partial<ParamRow>[]) {
  const editor = wrapper.getComponent(ParamStub)
  const full = rows.map((r, i) => ({ key: `k${i}`, name: '', value: '', position: 0, ...r }))
  editor.vm.$emit('update:modelValue', full)
  await flushPromises()
  editor.vm.$emit('namesChanged', full.map(r => r.name))
  await flushPromises()
}

it('titles for add and edit', async () => {
  const add = await mountForm()
  expect($('.ant-modal-title')!.textContent).toBe('templateStr.add')
  expect($<HTMLInputElement>('#name')!.value).toBe('')
  expect(checked()).toEqual([])
  add.unmount()
  document.body.innerHTML = ''
  await mountForm(detail())
  expect($('.ant-modal-title')!.textContent).toBe('templateStr.edit')
  expect($<HTMLInputElement>('#name')!.value).toBe('T1')
  expect(checked()).toEqual(['http', 'server'])
})

it('shows labels, tips, legend and seven def tags', async () => {
  setMessages({ 'templateStr.defLegend': 'Why · <b>http server</b> = site' })
  const wrapper = await mountForm()
  expect(document.querySelectorAll('#defTags input[name=defTag]')).toHaveLength(7)
  expect(tagOf('server1').getAttribute('title')).toBe('templateStr.defServerTcpTip')
  expect(tagOf('server1').textContent).toContain('templateStr.defServer1Label')
  expect($('.def-legend strong')!.textContent).toBe('http server')
  expect($('.def-legend')!.textContent).toBe('Why · http server = site')
  const text = document.body.textContent!
  for (const key of ['templateStr.group', 'templateStr.groupTip', 'templateStr.name', 'templateStr.def', 'templateStr.defTip']) expect(text).toContain(key)
  const editor = wrapper.getComponent(ParamStub)
  expect(editor.props('showPosition')).toBe(false)
  expect(editor.props('showTemplateButtons')).toBe(false)
  expect($('#paramList .param-stub')).not.toBeNull()
  const select = wrapper.findComponent({ name: 'ASelect' })
  expect(select.props('options')).toEqual([
    { value: 'proxy', label: 'Proxy — Reverse proxy' },
    { value: 'cors', label: 'CORS' },
    { value: '_custom', label: 'templateGroup.custom' },
  ])
  // 新增預設第一個分組
  expect(select.props('value')).toBe('proxy')
})

it('custom group shows input and is required', async () => {
  const wrapper = await mountForm()
  expect($('#groupNameCustom')).toBeNull()
  await submit()
  expect(message.warning).toHaveBeenLastCalledWith('templateStr.noname')
  await typeInto('name', 'Mine')
  await selectGroup(wrapper, '_custom')
  expect($<HTMLInputElement>('#groupNameCustom')!.placeholder).toBe('templateStr.groupCustomPlaceholder')
  await typeInto('groupNameCustom', '   ')
  await submit()
  expect(message.warning).toHaveBeenLastCalledWith('templateStr.groupRequired')
  expect(saveTemplate).not.toHaveBeenCalled()
  await typeInto('groupNameCustom', ' myGroup ')
  await submit()
  expect(saveTemplate).toHaveBeenCalledWith({ id: '', name: 'Mine', groupName: 'myGroup', def: '', paramJson: '[]' })
  expect(wrapper.emitted('saved')).toHaveLength(1)
  // 切回內建分組時清空自訂值
  await selectGroup(wrapper, 'cors')
  expect($('#groupNameCustom')).toBeNull()
  await selectGroup(wrapper, '_custom')
  expect($<HTMLInputElement>('#groupNameCustom')!.value).toBe('')
})

it('edit with unknown group switches to custom', async () => {
  const wrapper = await mountForm(detail({ groupName: 'myGroup' }))
  expect(wrapper.findComponent({ name: 'ASelect' }).props('value')).toBe('_custom')
  expect($<HTMLInputElement>('#groupNameCustom')!.value).toBe('myGroup')
  wrapper.unmount()
  const known = await mountForm(detail({ groupName: 'cors' }))
  expect(known.findComponent({ name: 'ASelect' }).props('value')).toBe('cors')
  expect($('#groupNameCustom')).toBeNull()
  known.unmount()
  const blank = await mountForm(detail({ groupName: null }))
  expect(blank.findComponent({ name: 'ASelect' }).props('value')).toBe('proxy')
})

it('edit loads params and legacy def with semicolons', async () => {
  const wrapper = await mountForm(detail({ def: 'server; HTTP bogus' }, [{ name: 'a', value: '1' }, { name: 'b', value: '<b>x</b>' }]))
  expect(checked()).toEqual(['http', 'server'])
  const rows = wrapper.getComponent(ParamStub).props('modelValue') as ParamRow[]
  expect(rows.map(r => [r.name, r.value])).toEqual([['a', '1'], ['b', '<b>x</b>']])
  // 開啟編輯時自己依已載入的名稱算一次
  expect(fetchAllowedDefs).toHaveBeenCalledWith(['a', 'b'])
})

it('disables tags not allowed', async () => {
  vi.mocked(fetchAllowedDefs).mockResolvedValue(['http', 'server', 'server2', 'location', 'upstream'])
  await mountForm(detail({ def: 'http,stream,server1' }))
  expect(fetchAllowedDefs).toHaveBeenCalledWith(['if'])
  expect(disabled()).toEqual(['server1', 'stream'])
  expect(checked()).toEqual(['http'])
  expect(tagOf('stream').getAttribute('title')).toBe('templateStr.defDisabledTip')
  expect(tagOf('server1').getAttribute('title')).toBe('templateStr.defDisabledTip')
  expect(tagOf('server').getAttribute('title')).toBe('templateStr.defServerHttpTip')
  expect(tagOf('stream').classList).toContain('def-tag-disabled')
  // 停用的標籤點了不勾
  tagOf('stream').click()
  await flushPromises()
  expect(checked()).toEqual(['http'])
  // 可用的標籤可切換
  tagOf('location').click()
  await flushPromises()
  expect(checked()).toEqual(['http', 'location'])
  tagOf('http').click()
  await flushPromises()
  expect(checked()).toEqual(['location'])
})

it('names changed refreshes allowed tags and null enables all', async () => {
  vi.mocked(fetchAllowedDefs).mockResolvedValueOnce(null).mockResolvedValueOnce(['http']).mockResolvedValueOnce(null)
  const wrapper = await mountForm()
  expect(fetchAllowedDefs).toHaveBeenLastCalledWith([])
  expect(disabled()).toEqual([])
  await emitNames(wrapper, [{ name: ' if ' }, { name: '' }, { name: 'ref', templateValue: 'x', templateName: 'X' }])
  expect(fetchAllowedDefs).toHaveBeenLastCalledWith(['if'])
  expect(disabled()).toHaveLength(6)
  await emitNames(wrapper, [])
  expect(disabled()).toEqual([])
})

it('allowedDefs failure disables all only when params exist', async () => {
  vi.mocked(fetchAllowedDefs).mockRejectedValue(new Error('500'))
  const wrapper = await mountForm()
  expect(disabled()).toEqual([])
  await emitNames(wrapper, [{ name: 'if' }])
  expect(disabled()).toHaveLength(7)
  wrapper.unmount()
  await mountForm(detail())
  expect(disabled()).toHaveLength(7)
  expect(checked()).toEqual([])
})

it('ignores stale allowedDefs responses', async () => {
  let resolveFirst: (v: string[] | null) => void = () => {}
  vi.mocked(fetchAllowedDefs)
    .mockResolvedValueOnce(null)
    .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve }))
    .mockResolvedValueOnce(null)
  const wrapper = await mountForm()
  await emitNames(wrapper, [{ name: 'if' }])
  await emitNames(wrapper, [])
  resolveFirst([])
  await flushPromises()
  expect(disabled()).toEqual([])
})

it('submit realigns defs before save', async () => {
  const wrapper = await mountForm(detail({ def: 'server,http,stream' }, [{ name: 'add_header', value: 'X 1' }]))
  expect(checked()).toEqual(['http', 'server', 'stream'])
  vi.mocked(fetchAllowedDefs).mockResolvedValueOnce(['http', 'server'])
  await submit()
  expect(fetchAllowedDefs).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetchAllowedDefs).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(saveTemplate).mock.invocationCallOrder[0])
  expect(saveTemplate).toHaveBeenCalledWith({
    id: 't1', name: 'T1', groupName: 'cors', def: 'http,server', paramJson: JSON.stringify([{ name: 'add_header', value: 'X 1' }]),
  })
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('save error keeps the form open', async () => {
  const error = new Error('templateStr.sameName')
  vi.mocked(saveTemplate).mockRejectedValueOnce(error)
  const wrapper = await mountForm(detail())
  await submit()
  expect(notifyError).toHaveBeenCalledWith(error)
  expect(wrapper.emitted('saved')).toBeUndefined()
  expect($<HTMLInputElement>('#name')!.value).toBe('T1')
  $<HTMLButtonElement>('.ant-modal-close')!.click()
  await flushPromises()
  expect(wrapper.emitted('cancel')).toHaveLength(1)
})
