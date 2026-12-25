import { afterEach, expect, it, vi } from 'vitest'
import * as api from './api'
import { ApiError } from '../../shared/http'

function respond(obj?: unknown, success = true) {
  return vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success, obj, msg: 'oldest' })))
}
afterEach(() => vi.unstubAllGlobals())

it('saveCmd sends three fields as strings', async () => {
  respond({})
  const paths = { nginxPath: '/tmp/nginx.conf', nginxExe: 'nginx', nginxDir: '' }
  await api.saveCmd(paths)
  const [url, init] = vi.mocked(fetch).mock.calls[0]
  expect(url).toBe('/adminPage/conf/saveCmd')
  expect(init?.method).toBe('POST')
  expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual(paths)
})
function stubJson(body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)))
}
const sent = { nginxPath: '/a.conf', nginxExe: '/bin/sh', nginxDir: '/etc/nginx' }
it('saveCmd returns obj on partial failure', async () => {
  stubJson({ success: false, status: '500', msg: 'bad', obj: { nginxDir: '/etc/nginx' } })
  expect(await api.saveCmd(sent)).toEqual({ nginxDir: '/etc/nginx' })
})
it('saveCmd returns empty object when success has no obj', async () => {
  stubJson({ success: true, status: '200' })
  expect(await api.saveCmd(sent)).toEqual({})
})
it('saveCmd rejects with msg when status is 401', async () => {
  stubJson({ success: false, status: '401', msg: 'X', obj: {} })
  await expect(api.saveCmd(sent)).rejects.toThrow('X')
})
it.each([
  ['missing', undefined],
  ['an array', ['nginxDir']],
  ['a string', 'nginxDir'],
])('saveCmd rejects when failure has %s obj', async (_name, obj) => {
  stubJson({ success: false, status: '500', msg: 'msg', obj })
  await expect(api.saveCmd(sent)).rejects.toThrow('msg')
})
it('saveCmd rejects on HTTP error', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
  await expect(api.saveCmd(sent)).rejects.toBeInstanceOf(ApiError)
})
it('fetchBakContent undefined when obj missing', async () => {
  respond()
  expect(await api.fetchBakContent('a')).toBeUndefined()
  expect(fetch).toHaveBeenCalledWith('/adminPage/bak/content?id=a', expect.objectContaining({ method: 'GET' }))
})
it('fetchBakCompare rejects with backend msg', async () => {
  respond(undefined, false)
  await expect(api.fetchBakCompare('a')).rejects.toThrow('oldest')
})
it('restoreBak returns the skipped notice', async () => {
  respond('skipped')
  expect(await api.restoreBak('a')).toBe('skipped')
  respond()
  expect(await api.restoreBak('a')).toBeUndefined()
})
it('uses the conf and backup endpoints', async () => {
  respond({})
  await api.fetchPageData()
  await api.loadOrg('nginx.conf')
  await api.fetchBakPage({ curr: 2, limit: 10 })
  await api.restoreBak('a')
  await api.removeBak('a')
  await api.clearBaks()
  expect(vi.mocked(fetch).mock.calls.map(([url, init]) => [url, init?.method, init?.body?.toString()])).toEqual([
    ['/adminPage/conf/pageData', 'GET', undefined],
    ['/adminPage/conf/loadOrg', 'POST', 'nginxPath=nginx.conf'],
    ['/adminPage/bak/pageData?curr=2&limit=10', 'GET', undefined],
    ['/adminPage/bak/replace', 'POST', 'id=a'],
    ['/adminPage/bak/del', 'POST', 'id=a'],
    ['/adminPage/bak/delAll', 'POST', ''],
  ])
})

it('rejects an empty HTTP response when fetching content', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('')))
  await expect(api.fetchBakContent('a')).rejects.toThrow()
})

it('loadConf preserves the envelope and setDecompose posts a string', async () => {
  respond({ conf: 'generated', fileList: [] })
  expect(await api.loadConf()).toMatchObject({ success: true, obj: { conf: 'generated' } })
  await api.setDecompose(true)
  await api.setDecompose(false)
  expect(vi.mocked(fetch).mock.calls.map(([url, init]) => [url, init?.body?.toString()])).toEqual([
    ['/adminPage/conf/loadConf', ''], ['/adminPage/conf/decompose', 'decompose=true'], ['/adminPage/conf/decompose', 'decompose=false'],
  ])
})

it('posts the action parameters and preserves response envelopes', async () => {
  respond('ok')
  const paths = { nginxPath: '/tmp/test.conf', nginxExe: 'nginx', nginxDir: '' }
  const json = { nginxPath: paths.nginxPath, nginxContent: '', subContent: [], subName: [] }
  const responses = await Promise.all([
    api.checkDetail(paths, json), api.checkLegacy(paths, json), api.replaceConf(json),
    api.reloadNginx(paths), api.testConnectivity(),
  ])
  for (const response of responses) expect(response).toEqual({ success: true, obj: 'ok', msg: 'oldest' })
  expect(vi.mocked(fetch).mock.calls.map(([url, init]) => [url, Object.fromEntries(init?.body as URLSearchParams)])).toEqual([
    ['/adminPage/conf/checkDetail', { ...paths, json: JSON.stringify(json) }],
    ['/adminPage/conf/check', { ...paths, json: JSON.stringify(json) }],
    ['/adminPage/conf/replace', { json: JSON.stringify(json) }],
    ['/adminPage/conf/reload', paths],
    ['/adminPage/conf/testConnectivity', {}],
  ])
})

it('loads nginx status and posts the selected command and type', async () => {
  respond('ok')
  expect(await api.nginxStatus()).toBe('ok')
  expect(await api.getLastCmd('cmdStop')).toMatchObject({ obj: 'ok' })
  expect(await api.runCmd('stopNormal', 'cmdStop')).toMatchObject({ obj: 'ok' })
  expect(vi.mocked(fetch).mock.calls.map(([url, init]) => [url, Object.fromEntries(init?.body as URLSearchParams)])).toEqual([
    ['/adminPage/conf/nginxStatus', {}], ['/adminPage/conf/getLastCmd', { type: 'cmdStop' }],
    ['/adminPage/conf/runCmd', { cmd: 'stopNormal', type: 'cmdStop' }],
  ])
})
