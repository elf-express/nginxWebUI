import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, setRedirect } from '../../shared/http'
import { backToLocal, logout } from './api'

const redirect = vi.fn()

function cookieToken(): string {
  return decodeURIComponent(document.cookie.match(/(?:^|;\s*)NWUI_CSRF=([^;]*)/)?.[1] ?? '')
}

/** 唯一一個請求的方法、網址與 _csrf 以外的欄位；token 只比相等，失敗時不印出值 */
function onlyRequest(fetcher: ReturnType<typeof vi.fn>) {
  expect(fetcher.mock.calls.length).toBe(1)
  const [url, init] = fetcher.mock.calls[0]!
  const { _csrf, ...fields } = Object.fromEntries(init.body as URLSearchParams)
  const token = cookieToken()
  expect(token.length > 0).toBe(true)
  expect(_csrf === token).toBe(true)
  expect(init.headers['X-CSRF-Token'] === token).toBe(true)
  return { url, method: init.method, fields }
}

beforeEach(() => {
  redirect.mockReset()
  setRedirect(redirect)
  localStorage.clear()
  // 含編碼字元：表單要送解碼後的值
  document.cookie = 'NWUI_CSRF=test%2Dtoken; path=/'
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  document.cookie = 'NWUI_CSRF=; max-age=0; path=/'
})

it('backToLocal posts change with id local', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true })))
  vi.stubGlobal('fetch', fetcher)

  await backToLocal()

  expect(onlyRequest(fetcher)).toEqual({ url: '/adminPage/remote/change', method: 'POST', fields: { id: 'local' } })
})

it('backToLocal rejects with the server message', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: false, msg: '切換失敗' }))))

  await expect(backToLocal()).rejects.toThrow('切換失敗')
})

it.each([
  // 成功時伺服器回 302，fetch 跟著轉到登入頁
  ['redirect to the login page', () => Promise.resolve({ ok: true, status: 200, redirected: true, url: 'http://localhost/adminPage/login' })],
])('logout clears auto login keys, posts loginOut and opens the login page: %s', async (_name, answer) => {
  localStorage.setItem('autoKey', 'x')
  localStorage.setItem('time', '1')
  localStorage.setItem('other', 'keep')
  let keysAtRequest: string[] = []
  const fetcher = vi.fn(() => {
    keysAtRequest = Object.keys(localStorage)
    return answer()
  })
  vi.stubGlobal('fetch', fetcher)
  const navigate = vi.fn()

  await logout(navigate)

  expect(onlyRequest(fetcher)).toEqual({ url: '/adminPage/login/loginOut', method: 'POST', fields: {} })
  expect(keysAtRequest).toEqual(['other'])
  expect(navigate.mock.calls).toEqual([['/adminPage/login']])
})

it.each([
  ['network error', () => Promise.reject(new TypeError('Failed to fetch')), TypeError, {}],
  ['HTTP 500', () => Promise.resolve(new Response('', { status: 500 })), ApiError, { status: 500 }],
  ['HTTP 403', () => Promise.resolve(new Response('', { status: 403 })), ApiError, { status: 403 }],
  ['HTTP 200 without redirect', () => Promise.resolve(new Response(JSON.stringify({ success: true }))), ApiError, { message: '' }],
] as const)('logout clears auto login keys, posts loginOut and rejects: %s', async (_name, answer, type, expected) => {
  localStorage.setItem('autoKey', 'x')
  localStorage.setItem('time', '1')
  localStorage.setItem('other', 'keep')
  let keysAtRequest: string[] = []
  const fetcher = vi.fn(() => {
    keysAtRequest = Object.keys(localStorage)
    return answer()
  })
  vi.stubGlobal('fetch', fetcher)
  const navigate = vi.fn()

  const error = await logout(navigate).then(() => undefined, (reason: unknown) => reason)

  expect(error).toBeInstanceOf(type)
  expect(error).toMatchObject(expected)
  expect(onlyRequest(fetcher)).toEqual({ url: '/adminPage/login/loginOut', method: 'POST', fields: {} })
  expect(keysAtRequest).toEqual(['other'])
  expect(navigate.mock.calls).toEqual([])
})
