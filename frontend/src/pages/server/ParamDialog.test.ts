import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import BatchInputModal from '../../shared/components/BatchInputModal.vue'
import FormModal from '../../shared/components/FormModal.vue'
import TemplatePicker from '../../shared/components/TemplatePicker.vue'
import { fetchTemplateParams, type TemplateParam } from '../../shared/templates'
import ParamDialog from './ParamDialog.vue'

vi.mock('../../shared/templates', async original => ({
  ...await original<typeof import('../../shared/templates')>(),
  fetchTemplateParams: vi.fn(),
}))
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => style(element))
})
afterEach(() => { vi.unstubAllGlobals() })
function open(paramJson = '[]') {
  return mount(ParamDialog, {
    props: { open: true, paramJson },
    global: { stubs: { FormModal: { props: ['title'], template: '<div><slot/></div>' }, BatchInputModal: true, TemplatePicker: true } },
  })
}

it('tools and columns', () => {
  const page = open()
  expect(page.getComponent(FormModal).props('title')).toBe('serverStr.extParm')
  expect(page.findAll('.param-toolbar button').map(b => b.text())).toEqual(['serverStr.addParm', 'serverStr.addTemplate', 'serverStr.addTemplateAsParam', 'serverStr.batchInput'])
  expect(page.findAll('th').map(th => th.text())).toEqual(['commonStr.name', 'commonStr.value', 'serverStr.paramPosition', 'commonStr.operation'])
})
it('submit writes back', async () => {
  const page = open()
  await page.get('.param-toolbar button').trigger('click')
  await page.get('textarea').setValue('foo')
  page.getComponent(FormModal).vm.$emit('submit')
  expect(page.emitted('update:paramJson')).toEqual([['[{"name":"foo","value":"","position":0}]']])
  expect(page.emitted('close')).toHaveLength(1)
})
it('close discards', async () => {
  const page = open()
  await page.get('.param-toolbar button').trigger('click')
  page.getComponent(FormModal).vm.$emit('cancel')
  expect(page.emitted('update:paramJson')).toBeUndefined()
  expect(page.emitted('close')).toHaveLength(1)
})
it('close after batch input discards rows', async () => {
  const page = open('[{"name":"old"}]')
  await page.get('[data-action="batch-input"]').trigger('click')
  page.getComponent(BatchInputModal).vm.$emit('apply', [{ name: 'a', value: '1' }, { name: 'b', value: '2' }])
  await flushPromises()
  expect(page.findAll('tbody tr.ant-table-row')).toHaveLength(3)
  page.getComponent(FormModal).vm.$emit('cancel')
  expect(page.emitted('update:paramJson')).toBeUndefined()
  await page.setProps({ open: false })
  await page.setProps({ open: true })
  expect(page.findAll('tbody tr.ant-table-row')).toHaveLength(1)
})
it('template name rendered as text', () => {
  const templateName = '<img src=x onerror=alert(1)>'
  const page = open(JSON.stringify([{ templateValue: '1', templateName }]))
  expect(page.get('strong').text()).toBe(templateName)
  expect(page.find('img').exists()).toBe(false)
})
async function startExpansion(page: ReturnType<typeof open>) {
  let resolve!: (params: TemplateParam[]) => void
  vi.mocked(fetchTemplateParams).mockReturnValueOnce(new Promise(done => { resolve = done }))
  await page.findAll('.param-toolbar button')[2].trigger('click')
  page.getComponent(TemplatePicker).vm.$emit('select', { id: 't', name: 'test' })
  return resolve
}
it('waits for template expansion before committing rows', async () => {
  const page = open()
  const resolve = await startExpansion(page)
  page.getComponent(FormModal).vm.$emit('submit')
  expect(page.emitted('update:paramJson')).toBeUndefined()
  expect(page.emitted('close')).toBeUndefined()
  resolve([{ name: 'a', value: '1' }])
  await flushPromises()
  page.getComponent(FormModal).vm.$emit('submit')
  expect(page.emitted('update:paramJson')).toEqual([['[{"name":"a","value":"1","position":0}]']])
})
it('discards late template expansion after cancel and reopen', async () => {
  const page = open()
  const resolve = await startExpansion(page)
  page.getComponent(FormModal).vm.$emit('cancel')
  await page.setProps({ open: false })
  await page.setProps({ open: true })
  resolve([{ name: 'stale', value: '1' }])
  await flushPromises()
  page.getComponent(FormModal).vm.$emit('submit')
  expect(page.emitted('update:paramJson')).toEqual([['[]']])
})
it('serializes template expansion so responses cannot reorder directives', async () => {
  const page = open()
  const expandButton = () => page.findAll('.param-toolbar button')[2]
  const resolve = await startExpansion(page)
  expect(expandButton().attributes('disabled')).toBeDefined()
  resolve([{ name: 'first', value: '1' }])
  await flushPromises()
  expect(expandButton().attributes('disabled')).toBeUndefined()
  const resolveNext = await startExpansion(page)
  resolveNext([{ name: 'second', value: '2' }])
  await flushPromises()
  page.getComponent(FormModal).vm.$emit('submit')
  const saved = page.emitted<[string]>('update:paramJson')![0][0]
  expect(JSON.parse(saved).map((item: TemplateParam) => item.name)).toEqual(['first', 'second'])
})
