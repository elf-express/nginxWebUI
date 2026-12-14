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
