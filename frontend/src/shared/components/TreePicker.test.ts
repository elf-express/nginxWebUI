import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { TreeSelect } from 'ant-design-vue'
import { afterEach, expect, it } from 'vitest'
import { toPickerNodes } from '../tree'
import TreePicker from './TreePicker.vue'

enableAutoUnmount(afterEach)
const server = (value: string) => ({ name: value, value })
const treeData = toPickerNodes([
  { name: 'G', value: 'G', children: [server('A'), server('B')] },
  { name: 'Empty', value: 'E', children: [] },
  server('C'), server('D'), server('<b>x</b>'),
], { groupSelectable: false })

async function openPicker(value?: string[], disabledValues?: string[], nodes = treeData) {
  const wrapper = mount(TreePicker, { props: { treeData: nodes, multiple: !!value, value, disabledValues } })
  await wrapper.get('.ant-select-selector').trigger('mousedown')
  await flushPromises()
  return wrapper
}

async function clickNode(label: string, checkbox = false) {
  const titles = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-tree-title'))
  const title = titles.find(el => el.textContent === label)!
  if (checkbox) title.closest('.ant-select-tree-treenode')!.querySelector<HTMLElement>('.ant-select-tree-checkbox')!.click()
  else title.click()
  await flushPromises()
}

it('single select emits value', async () => {
  const wrapper = await openPicker()
  await clickNode('A')
  expect(wrapper.emitted('update:value')).toEqual([['A']])
})

it('group not selectable in single mode', async () => {
  const wrapper = await openPicker()
  await clickNode('G')
  expect(wrapper.emitted('update:value')).toBeUndefined()
})

it('multiple emits only servers', async () => {
  const wrapper = await openPicker([])
  await clickNode('G', true)
  expect(wrapper.emitted('update:value')).toEqual([[['A', 'B']]])
})

it('multiple empty group emits empty', async () => {
  const wrapper = await openPicker([])
  await clickNode('Empty', true)
  expect(wrapper.emitted('update:value')).toEqual([[[]]])
})

it('disabled values cannot be chosen', async () => {
  const wrapper = await openPicker(undefined, ['A'])
  await clickNode('A')
  expect(wrapper.emitted('update:value')).toBeUndefined()
})

it('label rendered as text', async () => {
  await openPicker()
  const tree = document.querySelector('.ant-select-tree')!
  expect(tree.textContent).toContain('<b>x</b>')
  expect(tree.querySelector('b')).toBeNull()
})

it('reset to empty clears checks', async () => {
  const wrapper = await openPicker(['A'])
  await wrapper.setProps({ value: [] })
  expect(wrapper.getComponent(TreeSelect).props('value')).toEqual([])
})

it('value change to another list resyncs checks', async () => {
  const wrapper = await openPicker(['A', 'B'])
  await wrapper.setProps({ value: ['B', 'C'] })
  expect(wrapper.getComponent(TreeSelect).props('value')).toEqual(['B', 'C'])
  await clickNode('D', true)
  expect(wrapper.emitted('update:value')).toEqual([[['B', 'C', 'D']]])
})

it('checking a group skips disabled servers', async () => {
  const wrapper = await openPicker([], ['B'])
  await clickNode('G', true)
  expect(wrapper.emitted('update:value')).toEqual([[['A']]])
})

it('stops group checks at disabled subgroups but allows explicit server checks', async () => {
  const nodes = toPickerNodes([
    { name: 'G', value: 'G', children: [
      server('A'), { name: 'H', value: 'H', children: [server('B')] },
    ] },
  ], { groupSelectable: false })
  const wrapper = await openPicker([], ['H'], nodes)
  await clickNode('G', true)
  expect(wrapper.emitted('update:value')).toEqual([[['A']]])
  await clickNode('B', true)
  expect(wrapper.emitted('update:value')).toEqual([[['A']], [['A', 'B']]])
})
