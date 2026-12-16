import { expect, it } from 'vitest'
import { GUIDE_ROWS, guideJson, defaultGuideForm, guidePayload } from './guide'

const types =
  'application/javascript application/x-javascript text/javascript text/css application/json application/xml '
const names = [
  'keepalive_timeout',
  'gzip',
  'gzip_min_length',
  'gzip_comp_level',
  'client_max_body_size',
  'client_header_buffer_size',
  'client_body_buffer_size',
  'server_names_hash_bucket_size',
  'proxy_headers_hash_max_size',
  'proxy_headers_hash_bucket_size',
]
const values = ['75', 'on', '4', '4', '1024', '32', '8', '512', '51200', '6400']
const units = ['s', '', 'k', '', 'm', 'k', 'm', '', '', '']
it('fields order defaults and units', () => {
  const f = defaultGuideForm()
  expect(GUIDE_ROWS.map((r) => r.name)).toEqual([
    'mimeTypes',
    ...names.slice(0, 4),
    'gzipTypes',
    ...names.slice(4),
    'logStatus',
    'webSocket',
  ])
  expect(f).toEqual({
    mimeTypes: true,
    ...Object.fromEntries(names.map((n, i) => [n, values[i]])),
    gzip: true,
    gzipTypes: { js: true, css: true, json: true, xml: true },
    logStatus: false,
    webSocket: false,
  })
})
it('default json matches legacy order and units', () => {
  const rows = names.map((name, i) => ({ name, value: values[i], unit: units[i] }))
  expect(guideJson(defaultGuideForm())).toBe(
    JSON.stringify([...rows, { name: 'gzip_types', value: types, unit: '' }]),
  )
})
it('gzip types trailing space', () => {
  const f = defaultGuideForm()
  expect(JSON.parse(guideJson(f)).at(-1).value).toBe(types)
  f.gzipTypes = { js: false, css: true, json: false, xml: false }
  expect(JSON.parse(guideJson(f)).at(-1).value).toBe('text/css ')
})
it('no gzip types when none checked', () => {
  expect(
    guideJson({ ...defaultGuideForm(), gzipTypes: { js: false, css: false, json: false, xml: false } }),
  ).not.toContain('gzip_types')
})
it('gzip off when unchecked', () => {
  expect(JSON.parse(guideJson({ ...defaultGuideForm(), gzip: false }))[1].value).toBe('off')
})
it('numbers not validated', () => {
  expect(JSON.parse(guideJson({ ...defaultGuideForm(), keepalive_timeout: ' abc ' }))[0].value).toBe(' abc ')
})
it('payload always has three flags', () => {
  expect(guidePayload(defaultGuideForm())).toMatchObject({
    mimeTypes: 'true',
    logStatus: 'false',
    webSocket: 'false',
  })
})
