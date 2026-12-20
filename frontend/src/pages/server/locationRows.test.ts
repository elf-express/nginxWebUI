import { expect, it } from 'vitest'
import { LOCATION_JSON_FIELDS } from './locations'
import { newLocationRow, rowFromDetail, toLocationJson, validateLocations } from './locationRows'

it('newLocationRow defaults', () => {
  expect(newLocationRow()).toMatchObject({
    enable: 1, path: '/', type: 0, rootType: 'root', upstreamType: 'http', header: 1,
    headerHost: '$host', returnPath: 0, websocket: 0, cros: 0, paramJson: '[]',
  })
  expect(newLocationRow().key).not.toBe(newLocationRow().key)
})

it('rowFromDetail keeps websocket and cros', () => {
  const row = rowFromDetail({ websocket: 1, cros: 1, locationParamJson: '[{"id":"old","name":"a","value":"b"}]' })
  row.path = '/new'
  row.type = 3
  expect(JSON.parse(toLocationJson([row]))[0]).toMatchObject({
    path: '/new', type: 3, websocket: 1, cros: 1, locationParamJson: '[{"name":"a","value":"b","position":0}]',
  })
})

it('rowFromDetail missing keys', () => {
  expect(rowFromDetail({ path: null })).toEqual({ ...newLocationRow(), key: expect.any(String) })
})

it('toLocationJson keeps detail id in row order', () => {
  const rows = ['/b', '/a'].map(path => rowFromDetail({ path, id: 'old', descr: 'old' }))
  const items = JSON.parse(toLocationJson(rows))
  expect(items.map((item: { path: string }) => item.path)).toEqual(['/b', '/a'])
  for (const item of items) {
    expect(Object.keys(item).sort()).toEqual([...LOCATION_JSON_FIELDS, 'id'].sort())
    expect(item.id).toBe('old')
    expect(item).not.toHaveProperty('descr')
  }
})

it('new row has no id', () => {
  const [item] = JSON.parse(toLocationJson([newLocationRow()]))
  expect(Object.keys(item).sort()).toEqual([...LOCATION_JSON_FIELDS].sort())
})

const upstreams = [{ id: 'u', name: 'pool' }]
const warning = 'serverStr.noFill'
it('validateLocations per type', () => {
  for (const type of [0, 1, 2, 4]) {
    const row = rowFromDetail({ type, value: ' ', rootPath: ' ', returnUrl: ' ' })
    expect(validateLocations([row], upstreams, true)).toBe(warning)
    expect(validateLocations([row], [], false)).toBeNull()
  }
  const rows = [0, 1, 2, 3, 4].map(type => rowFromDetail({
    type, value: 'http://local', rootPath: '/www', upstreamId: 'u', returnUrl: 'https://example.org',
  }))
  expect(validateLocations(rows, upstreams, true)).toBeNull()
  rows[3].path = ' '
  expect(validateLocations(rows, upstreams, true)).toBe(warning)
  expect(validateLocations(rows, upstreams, false)).toBe(warning)
})

it('hidden type fields do not block', () => {
  expect(validateLocations([rowFromDetail({ value: 'http://local' })], [], true)).toBeNull()
})
it('deleted upstream counts as empty', () => {
  expect(validateLocations([rowFromDetail({ type: 2, upstreamId: 'gone' })], upstreams, true)).toBe(warning)
})
it('return url required', () => {
  expect(validateLocations([rowFromDetail({ type: 4 })], [], true)).toBe(warning)
})
