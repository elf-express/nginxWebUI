import { expect, it } from 'vitest'
import { fromParamJson, moveRow, newParamRow, rowsFromTemplateParams, templateRefRow, toParamJson, type ParamRow } from './params'

const a: ParamRow = { key: 'a', name: 'a', value: '1', position: 0 }
const ref: ParamRow = templateRefRow({ id: 'T', name: 'tpl' })
const c: ParamRow = { key: 'c', name: 'c', value: '3', position: 1 }

it('newParamRow is blank with unique key', () => {
  const x = newParamRow()
  const y = newParamRow()
  expect(x).toMatchObject({ name: '', value: '', position: 0 })
  expect(x.templateValue).toBeUndefined()
  expect(x.key).not.toBe(y.key)
})

it('templateRefRow and rowsFromTemplateParams', () => {
  expect(ref).toMatchObject({ name: '', value: '', position: 0, templateValue: 'T', templateName: 'tpl' })
  const rows = rowsFromTemplateParams([{ name: 'x', value: 'y' }, { name: 'z', value: '' }])
  expect(rows.map(r => [r.name, r.value, r.position, r.templateValue])).toEqual([['x', 'y', 0, undefined], ['z', '', 0, undefined]])
  expect(new Set(rows.map(r => r.key)).size).toBe(2)
})

it('moveRow moves and keeps template refs', () => {
  const rows = [a, ref, c]
  const once = moveRow(rows, 2, -1)
  expect(once).not.toBe(rows)
  expect(rows).toEqual([a, ref, c])
  const twice = moveRow(once, 1, -1)
  expect(twice.map(r => r.key)).toEqual(['c', 'a', ref.key])
  expect(twice[2].templateValue).toBe('T')
  expect(twice[2].templateName).toBe('tpl')
  expect(moveRow(twice, 2, -1).map(r => r.key)).toEqual(['c', ref.key, 'a'])
})

it('moveRow out of range is no-op', () => {
  const rows = [a, ref, c]
  const up = moveRow(rows, 0, -1)
  expect(up).toEqual(rows)
  expect(up).not.toBe(rows)
  expect(moveRow(rows, 2, 1)).toEqual(rows)
  expect(moveRow(rows, 5, 1)).toEqual(rows)
  expect(moveRow(rows, -1, 1)).toEqual(rows)
  expect(moveRow([], 0, 1)).toEqual([])
})

it('toParamJson legacy shape', () => {
  expect(JSON.parse(toParamJson([a, ref, c], true))).toEqual([
    { name: 'a', value: '1', position: 0 },
    { templateValue: 'T', templateName: 'tpl', position: 0 },
    { name: 'c', value: '3', position: 1 },
  ])
  expect(toParamJson([a, ref, c], false)).toBe(JSON.stringify([
    { name: 'a', value: '1' },
    { templateValue: 'T', templateName: 'tpl' },
    { name: 'c', value: '3' },
  ]))
  expect(toParamJson([], false)).toBe('[]')
})

it('fromParamJson tolerates empty and missing position', () => {
  expect(fromParamJson('')).toEqual([])
  expect(fromParamJson(null)).toEqual([])
  expect(fromParamJson(undefined)).toEqual([])
  const rows = fromParamJson(JSON.stringify([
    { name: 'a', value: '1' },
    { templateValue: 'T', templateName: 'tpl', position: 1 },
    { name: 'b', value: null, position: '1' },
  ]))
  expect(rows.map(({ key: _key, ...r }) => r)).toEqual([
    { name: 'a', value: '1', position: 0 },
    { name: '', value: '', position: 1, templateValue: 'T', templateName: 'tpl' },
    { name: 'b', value: '', position: 1 },
  ])
  expect(new Set(rows.map(r => r.key)).size).toBe(3)
  // 來回序列化不變
  expect(fromParamJson(toParamJson([a, ref, c], true)).map(({ key: _key, ...r }) => r))
    .toEqual([a, ref, c].map(({ key: _key, ...r }) => r))
})
