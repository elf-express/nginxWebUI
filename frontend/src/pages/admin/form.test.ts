import { describe, expect, it } from 'vitest'
import { cascadeGroups, toTreeData, validateAdmin } from './form'

it.each(['', '  '])('rejects a blank admin name %j', name => {
  expect(validateAdmin({ id: '', name, api: false, type: 0, parentId: [] })).toBe('loginStr.error1')
})

it('accepts a name with special characters', () => {
  expect(validateAdmin({ id: '', name: '<b>&#?', api: false, type: 0, parentId: [] })).toBeNull()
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
