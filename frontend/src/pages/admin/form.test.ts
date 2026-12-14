import { expect, it } from 'vitest'
import { toTreeData, validateAdmin } from './form'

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
