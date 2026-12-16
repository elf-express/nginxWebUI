import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { notifyError } from '../notify'
import type { ParamRow } from '../params'
import { fetchTemplateParams } from '../templates'
import ParamListEditor from './ParamListEditor.vue'

vi.mock('../templates', async importOriginal => ({
  ...await importOriginal<typeof import('../templates')>(),
  fetchTemplateParams: vi.fn(),
}))
vi.mock('../notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)

const PickerStub = defineComponent({ name: 'TemplatePicker', props: { open: Boolean }, emits: ['select', 'close'], template: '<div class="picker-stub" :data-open="String(open)" />' })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function row(name: string, value = '', extra: Partial<ParamRow> = {}): ParamRow {
  return { key: `k-${name}`, name, value, position: 0, ...extra }
}

function mountEditor(rows: ParamRow[], props: Record<string, unknown> = {}) {
  const model = ref(rows)
  const wrapper = mount(ParamListEditor, {
    props: { modelValue: model.value, 'onUpdate:modelValue': (v: ParamRow[]) => { model.value = v; wrapper.setProps({ modelValue: v }) }, ...props },
    global: { stubs: { TemplatePicker: PickerStub } },
  })
  return { wrapper, model }
}

const names = (rows: ParamRow[]) => rows.map(r => r.templateValue ? r.templateName : r.name)
const toolbar = (w: ReturnType<typeof mount>) => w.findAll('.param-toolbar button').map(b => b.text())
const rowButton = (w: ReturnType<typeof mount>, index: number, label: string) =>
  w.findAll('tbody tr.ant-table-row')[index].findAll('button').find(b => b.text() === label)!

it('add delete and reorder rows', async () => {
  const { wrapper, model } = mountEditor([row('a', '1'), row('b', '2')])
  expect(wrapper.findAll('thead th').map(th => th.text())).toEqual(['commonStr.name', 'commonStr.value', 'commonStr.operation'])
  const textareas = wrapper.findAll('textarea')
  expect(textareas.map(t => t.attributes('aria-label'))).toEqual(['commonStr.name', 'commonStr.value', 'commonStr.name', 'commonStr.value'])
  await wrapper.findAll('.param-toolbar button')[0].trigger('click')
  expect(model.value).toHaveLength(3)
  expect(model.value[2]).toMatchObject({ name: '', value: '', position: 0 })
  await rowButton(wrapper, 0, 'commonStr.down').trigger('click')
  expect(names(model.value)).toEqual(['b', 'a', ''])
  await rowButton(wrapper, 0, 'commonStr.up').trigger('click')
  expect(names(model.value)).toEqual(['b', 'a', ''])
  await rowButton(wrapper, 2, 'commonStr.del').trigger('click')
  expect(names(model.value)).toEqual(['b', 'a'])
  await wrapper.findAll('textarea')[1].setValue('changed')
  expect(model.value[0].value).toBe('changed')
  expect(model.value[1].value).toBe('1')
})

it('template buttons hidden by default', () => {
  const { wrapper } = mountEditor([row('a')])
  expect(toolbar(wrapper)).toEqual(['templateStr.addParam'])
  expect(wrapper.text()).not.toContain('serverStr.paramPosition')
  expect(wrapper.find('.picker-stub').exists()).toBe(false)
})

it('position column and custom add label', async () => {
  const { wrapper, model } = mountEditor([row('a', '', { position: 1 })], { showPosition: true, showTemplateButtons: true, addLabelKey: 'upstreamStr.addParam' })
  expect(toolbar(wrapper)).toEqual(['upstreamStr.addParam', 'upstreamStr.selectTemplate', 'upstreamStr.selectTemplateAsParam'])
  expect(wrapper.findAll('thead th').map(th => th.text())).toEqual(['commonStr.name', 'commonStr.value', 'serverStr.paramPosition', 'commonStr.operation'])
  expect(wrapper.find('.ant-select-selection-item').text()).toBe('serverStr.paramPrepend')
  const select = wrapper.findComponent({ name: 'ASelect' })
  select.vm.$emit('update:value', 0)
  await flushPromises()
  expect(model.value[0].position).toBe(0)
})

it('select template inserts ref row', async () => {
  const { wrapper, model } = mountEditor([row('a')], { showTemplateButtons: true })
  const picker = () => wrapper.findComponent(PickerStub)
  expect(picker().props('open')).toBe(false)
  await wrapper.findAll('.param-toolbar button')[1].trigger('click')
  expect(picker().props('open')).toBe(true)
  picker().vm.$emit('select', { id: 'T1', name: 'gzip' })
  picker().vm.$emit('close')
  await flushPromises()
  expect(picker().props('open')).toBe(false)
  expect(model.value).toHaveLength(2)
  expect(model.value[1]).toMatchObject({ templateValue: 'T1', templateName: 'gzip', position: 0 })
  expect(fetchTemplateParams).not.toHaveBeenCalled()
  const refRow = wrapper.findAll('tbody tr.ant-table-row')[1]
  expect(refRow.text()).toContain('templateStr.template')
  expect(refRow.text()).toContain('gzip')
  expect(refRow.findAll('textarea')).toHaveLength(0)
})

it('expand template appends params', async () => {
  vi.mocked(fetchTemplateParams).mockResolvedValue([{ name: 'gzip', value: 'on' }, { name: 'gzip_types', value: 'text/css' }])
  const { wrapper, model } = mountEditor([row('a')], { showTemplateButtons: true })
  await wrapper.findAll('.param-toolbar button')[2].trigger('click')
  wrapper.findComponent(PickerStub).vm.$emit('select', { id: 'T2', name: 'gz' })
  await flushPromises()
  expect(fetchTemplateParams).toHaveBeenCalledWith('T2')
  expect(model.value.map(r => [r.name, r.value, r.templateValue])).toEqual([['a', '', undefined], ['gzip', 'on', undefined], ['gzip_types', 'text/css', undefined]])
})

it('expand failure notifies', async () => {
  const err = new Error('x')
  vi.mocked(fetchTemplateParams).mockRejectedValue(err)
  const { wrapper, model } = mountEditor([], { showTemplateButtons: true })
  await wrapper.findAll('.param-toolbar button')[2].trigger('click')
  wrapper.findComponent(PickerStub).vm.$emit('select', { id: 'T2', name: 'gz' })
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(err)
  expect(model.value).toEqual([])
})

it('value with html stays literal', () => {
  const html = '</textarea><b>x</b>'
  const { wrapper } = mountEditor([row('a', html)])
  expect(wrapper.find('b').exists()).toBe(false)
  expect((wrapper.findAll('textarea')[1].element as HTMLTextAreaElement).value).toBe(html)
})

it('emits debounced names', async () => {
  vi.useFakeTimers()
  const { wrapper } = mountEditor([row('a'), row('', '', { templateValue: 'T', templateName: 'tpl' })])
  await wrapper.findAll('textarea')[0].setValue('gzip')
  vi.advanceTimersByTime(199)
  expect(wrapper.emitted('namesChanged')).toBeUndefined()
  await wrapper.findAll('textarea')[0].setValue('gzip_types')
  vi.advanceTimersByTime(199)
  expect(wrapper.emitted('namesChanged')).toBeUndefined()
  vi.advanceTimersByTime(1)
  expect(wrapper.emitted('namesChanged')).toEqual([[['gzip_types']]])
})

it('no batch button by default', () => {
  const { wrapper } = mountEditor([])
  expect(wrapper.find('[data-action=batch-input]').exists()).toBe(false)
})

it('batch button appends rows with append position', async () => {
  const { wrapper, model } = mountEditor([row('first')], { batchInput: 'append' })
  expect(toolbar(wrapper)).toEqual(['templateStr.addParam', 'serverStr.batchInput'])
  await wrapper.get('[data-action=batch-input]').trigger('click')
  const modal = wrapper.getComponent({ name: 'BatchInputModal' })
  expect(modal.props()).toMatchObject({ open: true, unbalancedMode: 'append' })
  const items = [{ name: 'gzip', value: 'on' }, { name: 'gzip_types', value: 'text/css' }]
  modal.vm.$emit('apply', items)
  modal.vm.$emit('close')
  await flushPromises()
  expect(modal.props('open')).toBe(false)
  expect(model.value).toMatchObject([row('first'), ...items.map(item => ({ ...item, position: 0 }))])
  expect(new Set(model.value.map(r => r.key)).size).toBe(3)
})

it('custom template label keys', () => {
  const { wrapper } = mountEditor([], {
    showTemplateButtons: true,
    templateLabelKey: 'serverStr.addTemplate',
    templateAsParamLabelKey: 'serverStr.addTemplateAsParam',
  })
  expect(toolbar(wrapper)).toEqual(['templateStr.addParam', 'serverStr.addTemplate', 'serverStr.addTemplateAsParam'])
})
