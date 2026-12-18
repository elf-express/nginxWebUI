import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { usePagedList } from '../list/usePagedList'
import PagedTable from './PagedTable.vue'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
})
afterEach(() => vi.unstubAllGlobals())

const columns = [{ title: 'Name', dataIndex: 'name' }]

it('shows commonStr.noData when empty', () => {
  const list = usePagedList(vi.fn())
  const wrapper = mount(PagedTable, { props: { list, columns } })
  expect(wrapper.text()).toContain('commonStr.noData')
  expect(wrapper.find('input[type=checkbox]').exists()).toBe(false)
  wrapper.unmount()
})

it('forwards bodyCell and updates selected when checked', async () => {
  const list = usePagedList(async () => ({ curr: 1, count: 1, limit: 10, records: [{ id: '7', name: 'x' }] }))
  await list.reload()
  const wrapper = mount(PagedTable, {
    props: { list, columns, selectable: true, selected: [] },
    slots: { bodyCell: ({ record }) => h('strong', record.name) },
  })
  expect(wrapper.get('strong').text()).toBe('x')
  await wrapper.get('tbody input[type=checkbox]').setValue(true)
  expect(wrapper.emitted('update:selected')).toEqual([[['7']]])
  wrapper.unmount()
})

it('selection labels give checkboxes accessible names', async () => {
  const list = usePagedList(async () => ({ curr: 1, count: 1, limit: 10, records: [{ id: '7', name: 'x' }] }))
  await list.reload()
  const wrapper = mount(PagedTable, { props: {
    list, columns, selectable: true, selectionLabels: { all: 'all rows', row: (r: { name: string }) => 'row ' + r.name },
  } })
  const all = wrapper.get('thead input[type=checkbox]')
  expect(all.attributes('aria-label')).toBe('all rows')
  expect(wrapper.get('tbody input[type=checkbox]').attributes('aria-label')).toBe('row x')
  await all.setValue(true)
  expect(wrapper.emitted('update:selected')).toEqual([[['7']]])
  wrapper.unmount()
})

it('no selection labels keeps previous props', () => {
  const list = usePagedList(vi.fn())
  const wrapper = mount(PagedTable, { props: { list, columns, selectable: true } })
  expect(wrapper.getComponent({ name: 'ATable' }).props('rowSelection')).toStrictEqual({
    selectedRowKeys: [], onChange: expect.any(Function),
  })
  wrapper.unmount()
})

it('forwards the optional scroll setting to the table', () => {
  const list = usePagedList(vi.fn())
  const wrapper = mount(PagedTable, { props: { list, columns, scroll: { y: 'calc(100vh - 360px)' } } })
  expect(wrapper.props('scroll')).toStrictEqual({ y: 'calc(100vh - 360px)' })
  expect(wrapper.getComponent({ name: 'ATable' }).props('scroll')).toStrictEqual({ y: 'calc(100vh - 360px)' })
  wrapper.unmount()
})

it('leaves the table without scroll when none is passed', () => {
  const list = usePagedList(vi.fn())
  const wrapper = mount(PagedTable, { props: { list, columns } })
  expect(wrapper.getComponent({ name: 'ATable' }).props('scroll')).toBeUndefined()
  wrapper.unmount()
})
