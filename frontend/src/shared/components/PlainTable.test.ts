import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { h } from 'vue'
import PlainTable from './PlainTable.vue'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
})
afterEach(() => vi.unstubAllGlobals())

const columns = [{ title: 'Name', dataIndex: 'name' }]

it('shows noData when empty', () => {
  const wrapper = mount(PlainTable, { props: { columns, records: [] } })
  expect(wrapper.text()).toContain('commonStr.noData')
  expect(wrapper.find('input[type=checkbox]').exists()).toBe(false)
  wrapper.unmount()
})

it('has no pagination', () => {
  const records = Array.from({ length: 30 }, (_, i) => ({ id: String(i), name: `n${i}` }))
  const wrapper = mount(PlainTable, { props: { columns, records } })
  expect(wrapper.find('.ant-pagination').exists()).toBe(false)
  expect(wrapper.findAll('tbody tr.ant-table-row')).toHaveLength(30)
  wrapper.unmount()
})

it('updates selected', async () => {
  const wrapper = mount(PlainTable, {
    props: { columns, records: [{ uid: 'k7', name: 'x' }], selectable: true, selected: [], rowKey: 'uid' },
    slots: { bodyCell: ({ record }) => h('strong', record.name) },
  })
  expect(wrapper.get('strong').text()).toBe('x')
  await wrapper.get('tbody input[type=checkbox]').setValue(true)
  expect(wrapper.emitted('update:selected')).toEqual([[['k7']]])
  wrapper.unmount()
})

it('shows loading', () => {
  const wrapper = mount(PlainTable, { props: { columns, records: [], loading: true } })
  expect(wrapper.find('.ant-spin-spinning').exists()).toBe(true)
  wrapper.unmount()
})
