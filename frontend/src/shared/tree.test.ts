import { expect, it } from 'vitest'
import { buildTree, descendantIds, toPickerNodes, fromPickerValue, toPickerValue, collectServers, keepTickOrder, NO_GROUP_VALUE } from './tree'

const rows = [{ id: 'B', parentId: 'G' }, { id: 'G' }, { id: 'A', parentId: 'G' }, { id: 'C', parentId: 'A' }]
const cycle = [{ id: 'G3', parentId: 'G4' }, { id: 'G4', parentId: 'G3' }]

it('buildTree nests by parentId in input order', () => {
  expect(buildTree(rows)).toEqual([{ id: 'G', children: [rows[0], { ...rows[2], children: [rows[3]] }] }])
  expect(rows[1]).not.toHaveProperty('children')
})

it('buildTree puts cycle and orphan rows at top level', () => {
  const child = { id: 'A', parentId: 'G3' }
  const orphan = { id: 'B', parentId: 'X' }
  expect(buildTree([...cycle, child, orphan])).toEqual([{ ...cycle[0], children: [child] }, cycle[1], orphan])
})

it('buildTree omits empty children', () => {
  expect(buildTree([{ id: 'G' }])[0]).not.toHaveProperty('children')
})

it('descendantIds collects grandchildren', () => {
  expect(descendantIds(rows, 'G')).toEqual(new Set(['A', 'B', 'C']))
})

it('descendantIds stops on cycle', () => {
  expect(descendantIds(cycle, 'G3')).toEqual(new Set(['G4']))
})

const nodes = [
  { name: 'Group', value: 'G', children: [
    { name: '<b>x</b>', value: 'A' },
    { name: 'Nested', value: 'G2', children: [{ name: 'B', value: 'B', children: null }] },
  ] },
  { name: 'Empty', value: 'E', children: [] },
]
const picker = toPickerNodes(nodes, { groupSelectable: true })

it('toPickerNodes marks children array as group', () => {
  expect(picker.map(n => n.kind)).toEqual(['group', 'group'])
  expect(picker[0].children![0]).toMatchObject({ label: '<b>x</b>', kind: 'server' })
  expect(picker[0].children![1].children![0].kind).toBe('server')
})

it('toPickerNodes groups not selectable when groupSelectable false', () => {
  const [group] = toPickerNodes(nodes, { groupSelectable: false })
  expect(group.selectable).toBe(false)
  expect(group.children!.map(n => n.selectable)).toEqual([true, false])
})

it('toPickerNodes maps empty value to NO_GROUP_VALUE', () => {
  const [node] = toPickerNodes([{ name: 'none', value: '' }], { groupSelectable: true })
  expect(node.value).toBe(NO_GROUP_VALUE)
  expect(fromPickerValue(node.value)).toBe('')
})

it('fromPickerValue is null safe', () => {
  expect([null, undefined, NO_GROUP_VALUE, 'g1'].map(fromPickerValue)).toEqual(['', '', '', 'g1'])
})

it('toPickerValue maps empty parent', () => {
  for (const value of [null, undefined, '']) {
    expect(toPickerValue(value, true)).toBe(NO_GROUP_VALUE)
    expect(toPickerValue(value, false)).toBe('')
  }
  expect(toPickerValue('g1', true)).toBe('g1')
})

it('collectServers expands group to nested servers only', () => {
  expect(collectServers(['G'], picker)).toEqual(['A', 'B'])
})

it('collectServers empty group returns empty', () => {
  expect(collectServers(['E'], picker)).toEqual([])
})

it('collectServers dedupes', () => {
  expect(collectServers(['B', 'G', 'A', 'B'], picker)).toEqual(['A', 'B'])
})

it('keepTickOrder drops unticked servers', () => {
  expect(keepTickOrder(['B', 'local', 'A'], ['A', 'B'])).toEqual(['B', 'A'])
})

it('keepTickOrder re-tick moves to the end', () => {
  expect(keepTickOrder(keepTickOrder(['local', 'A'], ['A']), ['local', 'A'])).toEqual(['A', 'local'])
})

it('keepTickOrder keeps group servers in tree order', () => {
  expect(keepTickOrder(['A'], ['local', 'G1', 'G2', 'A'])).toEqual(['A', 'local', 'G1', 'G2'])
})
