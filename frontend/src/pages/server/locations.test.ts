import { expect, it } from 'vitest'
import { LOCATION_JSON_FIELDS, passthroughLocationJson, toLocationJsonItem } from './locations'

it('toLocationJsonItem keeps legacy fields plus id', () => {
  const loc = { id: 'l', serverId: 's', descr: 'note', createTime: 1, path: '/', enable: 0, type: 2, upstreamId: 'u' }
  expect(toLocationJsonItem(loc)).toStrictEqual({
    enable: 0, path: '/', type: 2, value: null, upstreamType: null, upstreamId: 'u', upstreamPath: null,
    rootPath: null, rootPage: null, rootType: null, header: null, headerHost: null, websocket: 0, cros: 0,
    returnUrl: null, returnPath: null, locationParamJson: '[]', id: 'l',
  })
})

it('toLocationJsonItem omits empty id', () => {
  for (const id of [undefined, '']) {
    expect(Object.keys(toLocationJsonItem({ id, path: '/' }))).toStrictEqual([...LOCATION_JSON_FIELDS])
  }
})

it('missing websocket and cros become 0', () => {
  for (const value of [undefined, null, 0, 1]) {
    expect(toLocationJsonItem({ websocket: value, cros: value })).toMatchObject({
      websocket: value ?? 0, cros: value ?? 0,
    })
  }
})

it('order follows detail', () => {
  const list = [{ path: '/z' }, { path: '/a' }, { path: '/b' }]
  expect(JSON.parse(passthroughLocationJson(list))).toEqual(list.map(toLocationJsonItem))
  expect(passthroughLocationJson(null)).toBe('[]')
  expect(passthroughLocationJson(undefined)).toBe('[]')
})

it('param json normalized without ids', () => {
  const metadata = { id: 'p', locationId: 'l', createTime: 1 }
  const locationParamJson = JSON.stringify([
    { ...metadata, name: 'foo', value: 'bar', position: 1 },
    { ...metadata, templateValue: 't', templateName: 'sample' },
  ])
  expect(JSON.parse(String(toLocationJsonItem({ locationParamJson }).locationParamJson))).toStrictEqual([
    { name: 'foo', value: 'bar', position: 1 },
    { templateValue: 't', templateName: 'sample', position: 0 },
  ])
})
