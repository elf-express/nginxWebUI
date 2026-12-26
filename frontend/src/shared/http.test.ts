import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError, getJson, getText, get, post, setRedirect, fileForm, upload, postRaw } from './http'

function fakeResponse(body: unknown, init: Partial<Response> = {}): Response {
  return {
    ok: true,
    status: 200,
    redirected: false,
    url: 'http://localhost/adminPage/basic/pageData',
    json: async () => body,
    ...init,
  } as Response
}

afterEach(() => {
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

it('GET 把參數放進 query string 並回傳 obj', async () => {
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse({ success: true, status: '200', obj: { a: 1 } }))
  vi.stubGlobal('fetch', fetchMock)

  await expect(get('/adminPage/basic/detail', { id: '7' })).resolves.toEqual({ a: 1 })
  expect(fetchMock.mock.calls[0][0]).toBe('/adminPage/basic/detail?id=7')
  expect(fetchMock.mock.calls[0][1].method).toBe('GET')
})

it('POST 以表單編碼送出', async () => {
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse({ success: true, status: '200' }))
  vi.stubGlobal('fetch', fetchMock)

  await post('/adminPage/basic/del', { id: '1,2' })
  const init = fetchMock.mock.calls[0][1]
  expect(init.method).toBe('POST')
  expect(init.body).toBeInstanceOf(URLSearchParams)
  expect(init.body.toString()).toBe('id=1%2C2')
})

it('POST 從 NWUI_CSRF cookie 帶 X-CSRF-Token header，GET 不帶', async () => {
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse({ success: true, status: '200' }))
  vi.stubGlobal('fetch', fetchMock)
  document.cookie = 'NWUI_CSRF=tok%2D1; path=/'

  await post('/adminPage/basic/del', { id: '1' })
  await get('/adminPage/basic/pageData')

  expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'X-CSRF-Token': 'tok-1' })
  expect(fetchMock.mock.calls[1][1].headers).not.toHaveProperty('X-CSRF-Token')
  document.cookie = 'NWUI_CSRF=; path=/; max-age=0'
})

it('success=false 丟出帶後端訊息的 ApiError', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse({ success: false, status: '500', msg: '名稱重複' })))

  await expect(post('/adminPage/basic/addOver')).rejects.toEqual(new ApiError('名稱重複'))
})

it('HTTP 錯誤丟出空訊息的 ApiError', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse({}, { ok: false, status: 500 })))

  await expect(get('/adminPage/basic/pageData')).rejects.toEqual(new ApiError('', 500))
})

it.each([get, post])('forwards an optional abort signal while preserving same-origin credentials', async (send) => {
  const controller = new AbortController()
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse({ success: true, status: '200' }))
  vi.stubGlobal('fetch', fetchMock)

  await send('/adminPage/log/tailData', { id: '7' }, { signal: controller.signal })

  expect(fetchMock.mock.calls[0][1]).toMatchObject({ signal: controller.signal, credentials: 'same-origin' })
})

it('retains the HTTP status for distinguishing a missing endpoint', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse({}, { ok: false, status: 404 })))

  await expect(post('/adminPage/log/tailData')).rejects.toMatchObject({ message: '', status: 404 })
})

it('keeps aborted fetch failures identifiable', async () => {
  const aborted = new DOMException('cancelled', 'AbortError')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(aborted))

  await expect(get('/adminPage/log/tailData')).rejects.toBe(aborted)
})

it('keeps an aborted response body identifiable', async () => {
  const aborted = new DOMException('cancelled while reading', 'AbortError')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse(null, { json: async () => { throw aborted } })))

  await expect(post('/adminPage/log/tailData')).rejects.toBe(aborted)
})

it('回應不是 JSON 丟出空訊息的 ApiError', async () => {
  const notJson = fakeResponse(null, { json: async () => { throw new SyntaxError('bad') } })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(notJson))

  await expect(get('/adminPage/basic/pageData')).rejects.toEqual(new ApiError(''))
})

it('被導向登入頁時整頁跳轉並丟 SessionExpiredError', async () => {
  const redirect = vi.fn()
  setRedirect(redirect)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse(null, { redirected: true, url: 'http://localhost/adminPage/login' })))

  await expect(get('/adminPage/basic/pageData')).rejects.toBeInstanceOf(SessionExpiredError)
  expect(redirect).toHaveBeenCalledWith('/adminPage/login')
})

it('遠端節點連不上被導向 noServer 時跳轉到該頁', async () => {
  const redirect = vi.fn()
  setRedirect(redirect)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse(null, { redirected: true, url: 'http://localhost/adminPage/login/noServer' })))

  await expect(get('/adminPage/basic/pageData')).rejects.toBeInstanceOf(SessionExpiredError)
  expect(redirect).toHaveBeenCalledWith('/adminPage/login/noServer')
})

it('fileForm includes the file and optional fields', () => {
  const file = new File(['{}'], 'export.json')
  expect([...fileForm(file)]).toEqual([['file', file]])
  const form = fileForm(file, { format: 'json' })
  expect(form.get('file')).toBe(file)
  expect(form.get('format')).toBe('json')
})

it('upload sends multipart with csrf header and no content-type', async () => {
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse({ success: true, obj: 'saved' }))
  vi.stubGlobal('fetch', fetchMock)
  document.cookie = 'NWUI_CSRF=tok%2D1; path=/'
  const form = new FormData()
  const { signal } = new AbortController()
  await expect(upload('/upload', form, { signal })).resolves.toBe('saved')
  const init = fetchMock.mock.calls[0][1]
  expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', signal })
  expect(init.headers).toMatchObject({ 'X-CSRF-Token': 'tok-1', Accept: 'application/json' })
  expect(new Headers(init.headers).has('Content-Type')).toBe(false)
  expect(init.body).toBe(form)
  document.cookie = 'NWUI_CSRF=; path=/; max-age=0'
})

it('upload throws SessionExpiredError when redirected to login', async () => {
  const redirect = vi.fn()
  setRedirect(redirect)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse(null, { redirected: true, url: 'http://localhost/adminPage/login' })))
  await expect(upload('/upload', new FormData())).rejects.toBeInstanceOf(SessionExpiredError)
  expect(redirect).toHaveBeenCalledWith('/adminPage/login')
})

it('upload throws ApiError with backend msg', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse({ success: false, msg: 'bad file' })))
  await expect(upload('/upload', new FormData())).rejects.toEqual(new ApiError('bad file'))
})

it('postRaw returns whole body even without success field', async () => {
  const body = [{ id: '/a' }]
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse(body))
  vi.stubGlobal('fetch', fetchMock)
  document.cookie = 'NWUI_CSRF=token; path=/'
  await expect(postRaw('/files', { id: '/a' })).resolves.toEqual(body)
  const init = fetchMock.mock.calls[0][1]
  expect(init.method).toBe('POST')
  expect(init.headers['X-CSRF-Token']).toBe('token')
  expect(init.body).toBeInstanceOf(URLSearchParams)
  expect(init.body.toString()).toBe('id=%2Fa')
  document.cookie = 'NWUI_CSRF=; path=/; max-age=0'
})

it.each(['sso', 'admin'])('%s 設定頁只有 GET 字典指定本機', async page => {
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse({ success: true }))
  vi.stubGlobal('fetch', fetchMock)
  window.history.replaceState(null, '', `/adminPage/${page}/`)
  await get('/adminPage/i18n')
  await get('/adminPage/monitor/nginxInfo')
  window.history.replaceState(null, '', '/adminPage/basic')
  await get('/adminPage/i18n')
  expect(fetchMock.mock.calls.map(([, init]) => init.headers['X-SSO-Local'])).toEqual(['1', undefined, undefined])
})

it.each([
  ['sso', '/adminPage/sso/save'],
  ['admin', '/adminPage/ai/fixConf'],
])('%s 設定頁只有外框遠端狀態請求遇到 noServer 不跳轉，登入失效仍跳轉', async (page, action) => {
  const redirect = vi.fn()
  setRedirect(redirect)
  const offline = fakeResponse(null, { redirected: true, url: '/adminPage/login/noServer' })
  const fetchMock = vi.fn().mockResolvedValue(offline)
  vi.stubGlobal('fetch', fetchMock)
  window.history.replaceState(null, '', `/adminPage/${page}?legacy=1`)
  await expect(get('/adminPage/monitor/nginxInfo')).rejects.toBeInstanceOf(ApiError)
  await expect(post('/adminPage/ai/status')).rejects.toBeInstanceOf(ApiError)
  expect(redirect).not.toHaveBeenCalled()
  await expect(post(action)).rejects.toBeInstanceOf(SessionExpiredError)
  expect(redirect).toHaveBeenCalledWith('/adminPage/login/noServer')
  fetchMock.mockResolvedValueOnce(fakeResponse(null, { redirected: true, url: '/adminPage/login' }))
  await expect(post('/adminPage/ai/status')).rejects.toBeInstanceOf(SessionExpiredError)
  expect(redirect).toHaveBeenLastCalledWith('/adminPage/login')
})

function mockFetch(response = fakeResponse({ success: true })) {
  const fetchMock = vi.fn().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

it('post sends repeated keys for array values', async () => {
  const fetch = mockFetch()
  await post('/x', { a: ['1', '2'] })
  expect(fetch.mock.calls[0][1].body.toString()).toBe('a=1&a=2')
})

it('get sends repeated keys in query', async () => {
  const fetch = mockFetch()
  await get('/x', { a: ['1', 2], b: 'c' })
  expect(fetch.mock.calls[0][0]).toBe('/x?a=1&a=2&b=c')
})

it('empty array sends no key', async () => {
  const fetch = mockFetch()
  await get('/x', { a: [] })
  expect(fetch.mock.calls[0][0]).toBe('/x')
})

it('getJson returns whole body without success', async () => {
  const body = { code: 0, data: [1] }
  mockFetch(fakeResponse(body))
  await expect(getJson('/x')).resolves.toEqual(body)
})

it('getJson http error throws ApiError with status', async () => {
  mockFetch(fakeResponse(null, { ok: false, status: 503 }))
  await expect(getJson('/x')).rejects.toMatchObject({ message: '', status: 503 })
})

it('getJson rejects malformed JSON with status', async () => {
  mockFetch(new Response('invalid'))
  await expect(getJson('/x')).rejects.toMatchObject({ message: '', status: 200 })
})

it('getText returns plain text', async () => {
  const fetch = mockFetch(new Response('worker_processes 1;'))
  await expect(getText('/x')).resolves.toBe('worker_processes 1;')
  expect(fetch.mock.calls[0][1].headers.Accept).toBe('application/json')
})

it('getText http 500 throws ApiError', async () => {
  mockFetch(new Response('', { status: 500 }))
  await expect(getText('/x')).rejects.toMatchObject({ message: '', status: 500 })
})

async function dictionaryHeaders(path: string) {
  history.pushState(null, '', path)
  const fetch = mockFetch()
  await get('/adminPage/i18n')
  return fetch.mock.calls[0][1].headers
}

it('sso and admin pages still send X-SSO-Local only', async () => {
  for (const path of ['/adminPage/sso', '/adminPage/admin']) {
    expect(await dictionaryHeaders(path)).toEqual({ Accept: 'application/json', 'X-SSO-Local': '1' })
  }
})

it('remote page sends X-Local-Page only', async () => {
  expect(await dictionaryHeaders('/adminPage/remote')).toEqual({ Accept: 'application/json', 'X-Local-Page': 'remote' })
  const fetch = mockFetch()
  await get('/adminPage/remote/allTable')
  await post('/adminPage/i18n')
  for (const [, init] of fetch.mock.calls) expect(init.headers).not.toHaveProperty('X-Local-Page')
})

it('remote page header matches case-insensitively with trailing slash', async () => {
  expect(await dictionaryHeaders('/adminPage/Remote/')).toEqual({ Accept: 'application/json', 'X-Local-Page': 'remote' })
  for (const path of ['/adminPage/remote/x', '/adminPage/basic']) {
    expect(await dictionaryHeaders(path)).toEqual({ Accept: 'application/json' })
  }
})

it('remote page treats noServer of shell requests as failure', async () => {
  const redirect = vi.fn()
  setRedirect(redirect)
  mockFetch(fakeResponse({}, { redirected: true, url: '/adminPage/login/noServer' }))
  history.pushState(null, '', '/adminPage/remote')
  await expect(get('/adminPage/monitor/nginxInfo')).rejects.toBeInstanceOf(ApiError)
  await expect(post('/adminPage/ai/status')).rejects.toBeInstanceOf(ApiError)
  expect(redirect).not.toHaveBeenCalled()
  history.pushState(null, '', '/adminPage/basic')
  await expect(post('/adminPage/ai/status')).rejects.toBeInstanceOf(SessionExpiredError)
  expect(redirect).toHaveBeenCalledWith('/adminPage/login/noServer')
})

const GEOIP_VERSIONS = '/adminPage/geoip/versions'

it.each(['sso', 'admin', 'remote'])('geoip versions noServer fails alone on %s', async (page) => {
  const redirect = vi.fn()
  setRedirect(redirect)
  mockFetch(fakeResponse({}, { redirected: true, url: '/adminPage/login/noServer' }))
  history.pushState(null, '', `/adminPage/${page}`)
  await expect(get(GEOIP_VERSIONS)).rejects.toBeInstanceOf(ApiError)
  expect(redirect).not.toHaveBeenCalled()
})

it('geoip versions keeps other redirects', async () => {
  const cases: [string, typeof get | typeof post, string][] = [
    ['basic', get, '/adminPage/login/noServer'],
    ['monitor', get, '/adminPage/login/noServer'],
    ['admin', post, '/adminPage/login/noServer'],
    ['sso', get, '/adminPage/login'],
    ['admin', get, '/adminPage/login'],
    ['remote', get, '/adminPage/login'],
  ]
  for (const [page, send, target] of cases) {
    const redirect = vi.fn()
    setRedirect(redirect)
    mockFetch(fakeResponse({}, { redirected: true, url: target }))
    history.pushState(null, '', `/adminPage/${page}`)
    await expect(send(GEOIP_VERSIONS), `${page} ${target}`).rejects.toBeInstanceOf(SessionExpiredError)
    expect(redirect.mock.calls, `${page} ${target}`).toEqual([[target]])
  }
})

it('monitor page sends X-Local-Page monitor on dictionary only', async () => {
  for (const path of ['/adminPage/monitor', '/adminPage/monitor/', '/adminPage/Monitor', '/adminPage/monitor?legacy=1']) {
    expect(await dictionaryHeaders(path), path).toEqual({ Accept: 'application/json', 'X-Local-Page': 'monitor' })
  }
  history.pushState(null, '', '/adminPage/monitor')
  const fetch = mockFetch()
  await get('/adminPage/monitor/pageData')
  await post('/adminPage/monitor/load')
  await post('/adminPage/monitor/network')
  await post('/adminPage/i18n')
  await get('/adminPage/shell/bootstrap')
  for (const [url, init] of fetch.mock.calls) expect(init.headers, String(url)).not.toHaveProperty('X-Local-Page')
  for (const path of ['/adminPage/monitor/pageData', '/adminPage/monitorx', '/adminPage/basic']) {
    expect(await dictionaryHeaders(path), path).toEqual({ Accept: 'application/json' })
  }
})

it('monitor page noServer still redirects', async () => {
  const redirect = vi.fn()
  setRedirect(redirect)
  mockFetch(fakeResponse({}, { redirected: true, url: '/adminPage/login/noServer' }))
  history.pushState(null, '', '/adminPage/monitor')
  for (const [send, url] of [
    [get, '/adminPage/monitor/nginxInfo'],
    [post, '/adminPage/ai/status'],
    [get, GEOIP_VERSIONS],
    [post, '/adminPage/monitor/load'],
  ] as const) {
    redirect.mockClear()
    await expect(send(url), url).rejects.toBeInstanceOf(SessionExpiredError)
    expect(redirect.mock.calls, url).toEqual([['/adminPage/login/noServer']])
  }
})
