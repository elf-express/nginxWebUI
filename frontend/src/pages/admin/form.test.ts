import { describe, expect, it } from 'vitest'
import { cascadeGroups, checkPasswords, toTreeData, validateAdmin } from './form'

it.each(['', '  '])('rejects a blank admin name %j', name => {
  expect(validateAdmin({ id: '', name, api: false, type: 0, parentId: [] })).toBe('loginStr.error1')
})

it('accepts a name with special characters', () => {
  expect(validateAdmin({ id: '', name: '<b>&#?', api: false, type: 0, parentId: [] })).toBeNull()
})

it.each([
  ['both are blank', '', '', { field: 'pass', key: 'loginStr.error2' }],
  ['only the repeat is filled in', '', 'Abcd1234', { field: 'pass', key: 'loginStr.error2' }],
  ['the repeat is blank', 'abcd', '', { field: 'repeat', key: 'loginStr.error2' }],
  ['they differ, before checking strength', 'abcd', 'abce', { field: 'repeat', key: 'loginStr.error3' }],
  ['they match but are weak', 'abcd', 'abcd', { field: 'pass', key: 'loginStr.tips' }],
])('rejects the passwords when %s', (_, pass, repeat, expected) => {
  expect(checkPasswords(pass, repeat)).toEqual(expected)
})

it('accepts two matching strong passwords', () => {
  expect(checkPasswords('Abcd1234', 'Abcd1234')).toBeNull()
})

it('maps group names, values and nested groups to TreeSelect nodes', () => {
  expect(toTreeData([{ name: 'Parent', value: 'parent', children: [{ name: 'Child', value: 'child' }] }]))
    .toEqual([{ title: 'Parent', value: 'parent', key: 'parent', children: [{ title: 'Child', value: 'child', key: 'child' }] }])
})

describe('cascadeGroups', () => {
  const node = (value: string, children?: ReturnType<typeof toTreeData>) => ({ title: value, value, key: value, children })
  const tree = [node('p', [node('c1', [node('g')]), node('c2')])]
  const all = ['p', 'c1', 'g', 'c2']

  it.each([
    ['p', ['c1', 'c2', 'g', 'p']],
    ['c1', ['c1', 'g']],
    ['c2', ['c2']],
  ])('checking %s adds all its descendants', (id, expected) => {
    expect(cascadeGroups(tree, [], [id]).sort()).toEqual(expected)
  })

  it.each([
    ['c1', ['c2', 'p']],
    ['p', []],
    ['c2', ['c1', 'g', 'p']],
  ])('removing %s removes all its descendants', (id, expected) => {
    expect(cascadeGroups(tree, all, all.filter(value => value !== id)).sort()).toEqual(expected)
  })

  it('removing a leaf keeps its ancestors', () => {
    expect(cascadeGroups(tree, all, ['p', 'c1', 'c2']).sort()).toEqual(['c1', 'c2', 'p'])
  })

  it('adds descendants without duplicates', () => {
    const groups = cascadeGroups(tree, ['g'], ['g', 'c1'])
    expect(groups).toHaveLength(2)
    expect(groups.sort()).toEqual(['c1', 'g'])
  })

  it('keeps ids that are not in the tree', () => {
    expect(cascadeGroups(tree, ['p', 'gone'], ['p', 'gone', 'c1']).sort()).toEqual(['c1', 'g', 'gone', 'p'])
    expect(cascadeGroups(tree, ['p', 'gone'], ['gone'])).toEqual(['gone'])
  })
})
