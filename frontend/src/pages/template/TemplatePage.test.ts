import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { Modal, message } from 'ant-design-vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { setMessages } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fetchCanWrite } from '../../shared/role'
import { fetchDetail, fetchPageData, removeTemplates, type TemplatePageData, type TemplateRow } from './api'
import TemplatePage from './TemplatePage.vue'

vi.mock('./api', () => ({ fetchPageData: vi.fn(), fetchDetail: vi.fn(), removeTemplates: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
vi.mock('../../shared/role', () => ({ fetchCanWrite: vi.fn() }))
enableAutoUnmount(afterEach)

const FormStub = defineComponent({
  name: 'TemplateFormModal',
  props: { detail: Object, groupOptions: Array },
  emits: ['saved', 'cancel'],
  template: '<div class="form-stub" />',
})

function row(id: string, extra: Partial<TemplateRow> = {}): TemplateRow {
  return { id, name: `name-${id}`, groupName: 'proxy', def: null, paramCount: 1, refCount: 0, ...extra }
}

function pageData(groups: TemplatePageData['groups']): TemplatePageData {
  return { groups, groupOptions: [{ key: 'proxy', label: 'Proxy', desc: 'd' }], groupI18n: { proxy: 'templateGroup.proxy' } }
}

const twoGroups = () => pageData([
  { groupName: 'proxy', displayName: 'Proxy', description: 'Proxy desc', templates: [row('a', { refCount: 1, def: 'http,server' }), row('b', { def: 'server; bogus' })] },
  { groupName: 'cors', displayName: 'CORS', description: 'CORS desc', templates: [row('c', { groupName: 'cors', refCount: 1, paramCount: 5 })] },
])

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(fetchCanWrite).mockResolvedValue(true)
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.mocked(fetchPageData).mockResolvedValue(twoGroups())
  vi.mocked(removeTemplates).mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mountPage() {
  const page = mount(TemplatePage, { global: { stubs: { TemplateFormModal: FormStub } } })
  await flushPromises()
  return page
}

type Page = Awaited<ReturnType<typeof mountPage>>
const button = (scope: Pick<ReturnType<Page['get']>, 'findAll'>, label: string) => scope.findAll('button').find(b => (b.attributes('aria-label') ?? b.text()) === label)!
const groupItems = (page: Page) => page.findAll('.ant-collapse-item')
// jsdom 不排版，寫在 <style> 的數值直接讀原始檔（工作目錄是 frontend）
const source = readFileSync(resolve(process.cwd(), 'src/pages/template/TemplatePage.vue'), 'utf8')
const lastConfirm = () => vi.mocked(Modal.confirm).mock.calls.at(-1)![0]

it('renders groups with counts and empty state', async () => {
  const page = await mountPage()
  expect(page.get('h1').text()).toBe('menuStr.template')
  expect(page.findAll('.spa-toolbar button').map(b => b.text())).toEqual(['templateStr.add', 'commonStr.delAll'])
  const items = groupItems(page)
  expect(items).toHaveLength(2)
  expect(items[0].get('.ant-collapse-header .ant-tag').text()).toBe('2')
  expect(items[0].get('.group-title').text()).toBe('Proxy')
  expect(items[0].get('.group-desc').text()).toBe('Proxy desc')
  expect(items[1].get('.ant-collapse-header .ant-tag').text()).toBe('1')
  // 預設全部展開
  expect(page.findAll('.ant-collapse-item-active')).toHaveLength(2)
  expect(items[0].findAll('thead th').map(th => th.text()).slice(1)).toEqual(['commonStr.name', 'templateStr.paramCount', 'templateStr.def', 'commonStr.operation'])
  const cells = items[0].findAll('tbody tr.ant-table-row')[0].findAll('td')
  expect(cells[1].get('span').attributes('title')).toBe('name-a')
  expect(cells[2].text()).toBe('1')
  expect(cells[3].findAll('.ant-tag').map(t => t.text())).toEqual(['templateStr.defHttpLabel', 'templateStr.defServerLabel'])
  const second = items[0].findAll('tbody tr.ant-table-row')[1].findAll('td')
  expect(second[3].findAll('.ant-tag').map(t => t.text())).toEqual(['templateStr.defServerLabel', 'bogus'])
  expect(items[1].findAll('tbody tr.ant-table-row')[0].findAll('td')[3].text()).toBe('templateStr.defNone')
  expect(page.find('.ant-empty').exists()).toBe(false)

  vi.mocked(fetchPageData).mockResolvedValue(pageData([]))
  const empty = await mountPage()
  expect(empty.find('.ant-collapse').exists()).toBe(false)
  expect(empty.get('.ant-empty').text()).toContain('commonStr.noData')
})

it('group header checkbox selects only that group', async () => {
  const page = await mountPage()
  await groupItems(page)[0].get('thead input[type=checkbox]').setValue(true)
  expect(groupItems(page)[0].findAll('tbody input[type=checkbox]').map(i => (i.element as HTMLInputElement).checked)).toEqual([true, true])
  expect((groupItems(page)[1].get('tbody input[type=checkbox]').element as HTMLInputElement).checked).toBe(false)
  await button(page.get('.spa-toolbar'), 'commonStr.delAll').trigger('click')
  await lastConfirm().onOk!()
  expect(removeTemplates).toHaveBeenCalledWith(['a', 'b'])
})

it('batch delete sums reference counts', async () => {
  setMessages({ 'templateStr.confirmDelWithRefs': 'Delete with {0} refs' })
  const page = await mountPage()
  for (const item of groupItems(page)) await item.get('thead input[type=checkbox]').setValue(true)
  await button(page.get('.spa-toolbar'), 'commonStr.delAll').trigger('click')
  expect(lastConfirm().content).toBe('Delete with 2 refs')
  expect(lastConfirm().okButtonProps).toEqual({ danger: true })
  await lastConfirm().onOk!()
  expect(removeTemplates).toHaveBeenCalledWith(['a', 'b', 'c'])
  // 成功後重新載入，勾選清空
  expect(fetchPageData).toHaveBeenCalledTimes(2)
  expect(page.findAll('tbody input[type=checkbox]').some(i => (i.element as HTMLInputElement).checked)).toBe(false)
})

it('batch delete without refs uses confirmDel and without selection warns', async () => {
  const page = await mountPage()
  await button(page.get('.spa-toolbar'), 'commonStr.delAll').trigger('click')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
  await groupItems(page)[0].findAll('tbody input[type=checkbox]')[1].setValue(true)
  await button(page.get('.spa-toolbar'), 'commonStr.delAll').trigger('click')
  expect(lastConfirm().content).toBe('commonStr.confirmDel')
})

it('single delete without refs uses confirmDel', async () => {
  setMessages({ 'templateStr.confirmDelWithRefs': 'Delete with {0} refs' })
  const page = await mountPage()
  const rows = page.findAll('tbody tr.ant-table-row')
  await button(rows[1], 'commonStr.del').trigger('click')
  expect(lastConfirm().content).toBe('commonStr.confirmDel')
  await lastConfirm().onOk!()
  expect(removeTemplates).toHaveBeenCalledWith(['b'])
  expect(fetchPageData).toHaveBeenCalledTimes(2)
  await button(page.findAll('tbody tr.ant-table-row')[0], 'commonStr.del').trigger('click')
  expect(lastConfirm().content).toBe('Delete with 1 refs')
  await lastConfirm().onOk!()
  expect(removeTemplates).toHaveBeenLastCalledWith(['a'])
})

it('batch delete network error shows requestFailed', async () => {
  const error = new Error('network')
  vi.mocked(removeTemplates).mockRejectedValueOnce(error)
  const page = await mountPage()
  await groupItems(page)[1].get('thead input[type=checkbox]').setValue(true)
  await button(page.get('.spa-toolbar'), 'commonStr.delAll').trigger('click')
  await expect(lastConfirm().onOk!()).resolves.toBeUndefined()
  expect(notifyError).toHaveBeenCalledWith(error, 'commonStr.requestFailed')
  expect(notifyError).toHaveBeenCalledTimes(1)
  expect(fetchPageData).toHaveBeenCalledTimes(1)
})

it('name renders as text', async () => {
  vi.mocked(fetchPageData).mockResolvedValue(pageData([
    { groupName: '_custom', displayName: 'Custom', description: '', templates: [row('x', { name: '<b>x</b>', def: '<i>y</i>' })] },
  ]))
  const page = await mountPage()
  expect(page.find('tbody b').exists()).toBe(false)
  expect(page.find('tbody i').exists()).toBe(false)
  expect(page.get('tbody').text()).toContain('<b>x</b>')
  expect(page.get('tbody').text()).toContain('<i>y</i>')
})

it('load failure sets loadError and reload refetches', async () => {
  vi.mocked(fetchPageData).mockRejectedValueOnce(new Error('boom'))
  const page = await mountPage()
  const frame = page.getComponent(PageFrame)
  expect(frame.props('loadError')).toBe(true)
  expect(page.find('.ant-collapse').exists()).toBe(false)
  expect(notifyError).not.toHaveBeenCalled()
  frame.vm.$emit('reload')
  await flushPromises()
  expect(fetchPageData).toHaveBeenCalledTimes(2)
  expect(frame.props('loadError')).toBe(false)
  expect(page.findAll('.ant-table')).toHaveLength(2)
})

it('add and edit open the form and saved reloads', async () => {
  const detail = { template: row('a'), paramList: [] }
  vi.mocked(fetchDetail).mockResolvedValue(detail)
  const page = await mountPage()
  expect(page.find('.form-stub').exists()).toBe(false)
  await button(page.get('.spa-toolbar'), 'templateStr.add').trigger('click')
  const form = page.getComponent(FormStub)
  expect(form.props('detail')).toBeUndefined()
  expect(form.props('groupOptions')).toEqual(twoGroups().groupOptions)
  form.vm.$emit('cancel')
  await flushPromises()
  expect(page.find('.form-stub').exists()).toBe(false)

  await button(page.findAll('tbody tr.ant-table-row')[0], 'commonStr.edit').trigger('click')
  await flushPromises()
  expect(fetchDetail).toHaveBeenCalledWith('a')
  expect(page.getComponent(FormStub).props('detail')).toEqual(detail)
  page.getComponent(FormStub).vm.$emit('saved')
  await flushPromises()
  expect(page.find('.form-stub').exists()).toBe(false)
  expect(fetchPageData).toHaveBeenCalledTimes(2)
})

it('edit detail failure reports and keeps form closed', async () => {
  const error = new Error('detail')
  vi.mocked(fetchDetail).mockRejectedValueOnce(error)
  const page = await mountPage()
  await button(page.findAll('tbody tr.ant-table-row')[0], 'commonStr.edit').trigger('click')
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(error)
  expect(page.find('.form-stub').exists()).toBe(false)
})

it('row actions are two icon buttons in a 96px column', async () => {
  const page = await mountPage()
  const rows = page.findAll('tbody tr.ant-table-row')
  expect(rows).toHaveLength(3)
  for (const tr of rows) {
    const buttons = tr.findAll('.actions button')
    expect(buttons.map(b => b.attributes('aria-label'))).toEqual(['commonStr.edit', 'commonStr.del'])
    expect(buttons.map(b => b.text())).toEqual(['', ''])
    expect(buttons.map(b => b.get('.anticon').classes()[1])).toEqual(['anticon-edit', 'anticon-delete'])
    expect(buttons.map(b => b.classes().includes('ant-btn-dangerous'))).toEqual([false, true])
    expect(buttons.some(b => b.attributes('title') !== undefined)).toBe(false)
  }
  const table = page.get('table')
  const index = table.findAll('thead th').findIndex(th => th.text() === 'commonStr.operation')
  expect(table.findAll('colgroup col')[index].attributes('style')).toBe('width: 96px;')
  expect(table.findAll('tbody tr.ant-table-row')[0].findAll('td')[index].attributes('style')).toContain('padding-inline: 12px')
  expect(source).toMatch(/\.actions \{[^}]*flex-wrap: nowrap;[^}]*gap: 4px;/)
})
