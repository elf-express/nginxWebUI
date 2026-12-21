import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { h, reactive } from 'vue'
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

const records = [{ id: 'g', name: 'group', children: [{ id: 'a', name: 'child' }] }]

it('tree expands all rows by default', async () => {
  const wrapper = mount(PlainTable, { props: { columns, records, tree: true, expandAll: true } })
  expect(wrapper.text()).toContain('child')
  await wrapper.get('.ant-table-row-expand-icon').trigger('click')
  expect(wrapper.text()).not.toContain('child')
  wrapper.unmount()
})

it('tree expandAll re-expands after records change', async () => {
  const wrapper = mount(PlainTable, { props: { columns, records: [], tree: true, expandAll: true } })
  await wrapper.setProps({ records })
  expect(wrapper.text()).toContain('child')
  await wrapper.get('.ant-table-row-expand-icon').trigger('click')
  await wrapper.setProps({ records: [...records] })
  expect(wrapper.text()).toContain('child')
  wrapper.unmount()
})

it('non tree keeps previous props', () => {
  const wrapper = mount(PlainTable, { props: { columns, records: [] } })
  expect(wrapper.getComponent({ name: 'ATable' }).props('expandedRowKeys')).toBeUndefined()
  wrapper.unmount()
})

it('expands groups inserted into reactive records in place', async () => {
  const groups = reactive<typeof records>([])
  const wrapper = mount(PlainTable, { props: { columns, records: groups, tree: true, expandAll: true } })
  groups.push(...records)
  await wrapper.vm.$nextTick()
  expect(wrapper.text()).toContain('child')
  wrapper.unmount()
})

it('selection labels on header and rows', async () => {
  const rows = [{ id: '7', name: 'x' }]
  const labelled = mount(PlainTable, { props: {
    columns, records: rows, selectable: true, selected: [], selectionLabels: { all: 'all rows', row: (r: { name: string }) => 'row ' + r.name },
  } })
  const all = labelled.get('thead input[type=checkbox]')
  expect(all.attributes('aria-label')).toBe('all rows')
  expect(labelled.get('tbody input[type=checkbox]').attributes('aria-label')).toBe('row x')
  await all.setValue(true)
  expect(labelled.emitted('update:selected')).toEqual([[['7']]])
  labelled.unmount()

  const plain = mount(PlainTable, { props: { columns, records: rows, selectable: true } })
  expect(plain.getComponent({ name: 'ATable' }).props('rowSelection')).toStrictEqual({
    selectedRowKeys: [], onChange: expect.any(Function),
  })
  // 表頭是 antd 內建的英文，資料列沒有名稱
  expect(plain.get('thead input[type=checkbox]').attributes('aria-label')).toBe('Select all')
  expect(plain.get('tbody input[type=checkbox]').attributes('aria-label') ?? '').toBe('')
  plain.unmount()
})
