import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message, Modal } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { fetchCanWrite } from '../../shared/role'
import { addFromTemplate, fetchDetail, fetchStreams, removeStreams, type StreamRow } from './api'
import StreamPage from './StreamPage.vue'

vi.mock('./api', () => ({ fetchStreams: vi.fn(), fetchDetail: vi.fn(), removeStreams: vi.fn(), addFromTemplate: vi.fn() }))
vi.mock('../../shared/role', () => ({ fetchCanWrite: vi.fn() }))
enableAutoUnmount(afterEach)

function row(id: string, extra: Partial<StreamRow> = {}): StreamRow {
  return { id, name: `name-${id}`, value: `value-${id}`, configMode: 'legacy', rawContent: null, ...extra }
}

const stubs = { BlockEditorModal: true, DirectiveModal: true, GuideModal: true, TemplatePicker: true, PreviewModal: true }

async function mountPage() {
  const page = mount(StreamPage, { global: { stubs } })
  await flushPromises()
  return page
}

type Page = Awaited<ReturnType<typeof mountPage>>
const button = (page: Page, label: string) => page.findAll('button').find(b => b.text() === label)!
const lastConfirm = () => vi.mocked(Modal.confirm).mock.calls.at(-1)![0]

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(fetchCanWrite).mockResolvedValue(true)
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.mocked(fetchStreams).mockResolvedValue([row('a'), row('b')])
  vi.mocked(removeStreams).mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('toolbar and columns', async () => {
  const page = await mountPage()
  expect(page.get('h1').text()).toBe('menuStr.stream')
  const toolbar = page.get('.spa-toolbar').findAll('button').map(b => b.text())
  expect(toolbar).toEqual([
    'stream.add', 'blockEditorStr.addDirective', 'httpStr.guide', 'upstreamStr.selectTemplateAsParam', 'commonStr.preview', 'commonStr.delAll',
  ])
  expect(page.findAll('thead th').map(th => th.text()).filter(Boolean)).toEqual(['commonStr.name', 'commonStr.value', 'commonStr.operation'])
})

it('block rows show raw content literally', async () => {
  const raw = '# <b>bold</b>\n\tlisten 19562;\n' + 'x'.repeat(200)
  vi.mocked(fetchStreams).mockResolvedValue([row('a', { name: 'server', value: null, configMode: 'block', rawContent: raw })])
  const page = await mountPage()
  const pre = page.get('tbody pre')
  expect(pre.element.textContent).toBe(raw)
  expect(page.get('tbody').find('b').exists()).toBe(false)
  expect(pre.attributes('style')).toContain('white-space: pre')
  expect(pre.attributes('style')).not.toContain('pre-wrap')
  expect(pre.attributes('style')).toContain('overflow-x: auto')
  // 表格固定欄寬，長行不撐開欄位
  expect(page.get('table').attributes('style')).toContain('table-layout: fixed')
})

it('legacy rows show value', async () => {
  // value 缺鍵（後端省略 null）時不顯示 undefined
  vi.mocked(fetchStreams).mockResolvedValue([row('a', { name: 'proxy_timeout', value: '<i>10s</i>' }), { id: 'b', name: 'empty' } as StreamRow])
  const page = await mountPage()
  const rows = page.findAll('tbody tr')
  expect(rows[0].text()).toContain('proxy_timeout')
  expect(rows[0].text()).toContain('<i>10s</i>')
  expect(page.get('tbody').find('i').exists()).toBe(false)
  expect(page.get('tbody').find('pre').exists()).toBe(false)
  expect(rows[1].text()).not.toContain('undefined')
  expect(rows[1].text()).not.toContain('null')
})

it('empty shows noData', async () => {
  vi.mocked(fetchStreams).mockResolvedValue([])
  const page = await mountPage()
  expect(page.get('tbody').text()).toContain('commonStr.noData')
})

it('load failure shows error and reload recovers', async () => {
  vi.mocked(fetchStreams).mockRejectedValueOnce(new Error('x'))
  const page = await mountPage()
  expect(page.find('.ant-alert-error').exists()).toBe(true)
  expect(page.find('table').exists()).toBe(false)
  await button(page, 'spaStr.reload').trigger('click')
  await flushPromises()
  expect(page.find('.ant-alert-error').exists()).toBe(false)
  expect(page.findAll('tbody tr')).toHaveLength(2)
})

it('batch delete without selection warns', async () => {
  const page = await mountPage()
  await button(page, 'commonStr.delAll').trigger('click')
  expect(message.warning).toHaveBeenCalledWith('commonStr.unselected')
  expect(Modal.confirm).not.toHaveBeenCalled()
})

it('batch delete network error shows requestFailed', async () => {
  const page = await mountPage()
  await page.get('tbody input[type=checkbox]').setValue(true)
  await button(page, 'commonStr.delAll').trigger('click')
  vi.mocked(removeStreams).mockRejectedValue(new ApiError(''))
  await lastConfirm().onOk!()
  await flushPromises()
  expect(removeStreams).toHaveBeenCalledWith(['a'])
  expect(message.error).toHaveBeenCalledWith('commonStr.requestFailed')
})

it('order buttons use upCount -1', async () => {
  const page = await mountPage()
  const order = page.findAllComponents({ name: 'OrderButtons' })
  expect(order).toHaveLength(2)
  expect(order[0].props()).toEqual({ endpoint: '/adminPage/stream', id: 'a', upCount: -1 })
})

it('moved refetches streams', async () => {
  const page = await mountPage()
  expect(fetchStreams).toHaveBeenCalledTimes(1)
  page.findAllComponents({ name: 'OrderButtons' })[1].vm.$emit('moved')
  await flushPromises()
  expect(fetchStreams).toHaveBeenCalledTimes(2)
})

it('edit of block row opens block editor', async () => {
  vi.mocked(fetchStreams).mockResolvedValue([row('a', { name: 'server', configMode: 'block', rawContent: 'listen 1;' })])
  vi.mocked(fetchDetail).mockResolvedValue({ id: 'a', name: 'server', configMode: 'block', rawContent: 'listen 1;' } as StreamRow)
  const page = await mountPage()
  await button(page, 'commonStr.edit').trigger('click')
  await flushPromises()
  expect(fetchDetail).toHaveBeenCalledWith('a')
  const editor = page.findComponent({ name: 'BlockEditorModal' })
  expect(editor.props('open')).toBe(true)
  expect(editor.props('options')).toEqual({ kind: 'stream', id: 'a', header: 'server', body: 'listen 1;', context: 'stream-child' })
  expect(page.findComponent({ name: 'DirectiveModal' }).props('open')).toBe(false)
})

it('edit of legacy row opens directive modal', async () => {
  vi.mocked(fetchDetail).mockResolvedValue(row('a'))
  const page = await mountPage()
  await button(page, 'commonStr.edit').trigger('click')
  await flushPromises()
  const modal = page.findComponent({ name: 'DirectiveModal' })
  expect(modal.props('open')).toBe(true)
  expect(modal.props('row')).toEqual(row('a'))
  expect(page.findComponent({ name: 'BlockEditorModal' }).props('open')).toBe(false)
  modal.vm.$emit('saved')
  await flushPromises()
  expect(page.findComponent({ name: 'DirectiveModal' }).props('open')).toBe(false)
  expect(fetchStreams).toHaveBeenCalledTimes(2)
})

it('add buttons open editors', async () => {
  const page = await mountPage()
  await button(page, 'stream.add').trigger('click')
  const editor = page.findComponent({ name: 'BlockEditorModal' })
  expect(editor.props('open')).toBe(true)
  expect(editor.props('options')).toEqual({ kind: 'stream', context: 'stream-child' })
  await button(page, 'blockEditorStr.addDirective').trigger('click')
  const modal = page.findComponent({ name: 'DirectiveModal' })
  expect(modal.props('open')).toBe(true)
  expect(modal.props('row')).toBeUndefined()
})

it('toolbar opens guide, picker and whole-stream preview', async () => {
  const page = await mountPage()
  expect(page.findComponent({ name: 'GuideModal' }).props('open')).toBe(false)
  expect(page.findComponent({ name: 'PreviewModal' }).exists()).toBe(false)
  await button(page, 'httpStr.guide').trigger('click')
  expect(page.findComponent({ name: 'GuideModal' }).props('open')).toBe(true)
  await button(page, 'upstreamStr.selectTemplateAsParam').trigger('click')
  expect(page.findComponent({ name: 'TemplatePicker' }).props('open')).toBe(true)
  await button(page, 'commonStr.preview').trigger('click')
  const preview = page.findComponent({ name: 'PreviewModal' })
  expect(preview.props()).toMatchObject({ open: true, type: 'stream' })
  expect(preview.props('id')).toBeUndefined()
})

it('guide saved reloads list', async () => {
  const page = await mountPage()
  await button(page, 'httpStr.guide').trigger('click')
  page.findComponent({ name: 'GuideModal' }).vm.$emit('saved')
  await flushPromises()
  expect(fetchStreams).toHaveBeenCalledTimes(2)
  expect(page.findComponent({ name: 'GuideModal' }).props('open')).toBe(false)
})

it('picker select adds from template and reloads; failure notifies', async () => {
  vi.mocked(addFromTemplate).mockResolvedValue()
  const page = await mountPage()
  const picker = page.findComponent({ name: 'TemplatePicker' })
  picker.vm.$emit('select', { id: 't1', name: 'T' })
  await flushPromises()
  expect(addFromTemplate).toHaveBeenCalledWith('t1')
  expect(fetchStreams).toHaveBeenCalledTimes(2)

  vi.mocked(addFromTemplate).mockRejectedValue(new ApiError('boom'))
  picker.vm.$emit('select', { id: 't2', name: 'T2' })
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith('boom')
  expect(fetchStreams).toHaveBeenCalledTimes(2)

  vi.mocked(addFromTemplate).mockClear()
  picker.vm.$emit('close')
  await flushPromises()
  expect(addFromTemplate).not.toHaveBeenCalled()
})

it('name column has a fixed width', async () => {
  const page = await mountPage()
  const widths = page.findAll('colgroup col').map(col => col.attributes('style') ?? '')
  expect(widths.some(style => /width:\s*20%/.test(style))).toBe(true)
})
