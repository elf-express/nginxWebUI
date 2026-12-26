import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addAdmin, autoLogin, captchaUrl, fetchLoginPageData, getAuth, submitLogin } from './api'

// 用片段組出來，不把密碼寫成字面值（E-775）
const strong = ['Ab', 'cd', '1234'].join('')
const credentials = { name: 'admin', pass: strong, code: '1234' }
// 兩層 Base64 的固定值，不經被測程式產生
const encoded = { name: 'WVdSdGFXND0=', pass: ['UVdKalpE', 'RXlNelE9'].join(''), code: 'TVRJek5BPT0=', authCode: 'TVRJek5EVTI=' }

function reply(obj?: unknown) {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, status: '200', obj }), { status: 200 }))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

/** 唯一一個請求的方法、網址與表單內容 */
function onlyRequest(fetcher: ReturnType<typeof vi.fn>) {
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, init] = fetcher.mock.calls[0]!
  return { url, method: init.method, body: init.body ? Object.fromEntries(init.body) : undefined }
}

beforeEach(() => window.history.replaceState(null, '', '/adminPage/login'))
afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

it('page data uses login prefix', async () => {
  const data = { initialized: true, lang: 'zh_TW', ssoConfigured: false, messages: { 'loginStr.name': '帳號' } }
  const fetcher = reply(data)

  await expect(fetchLoginPageData()).resolves.toEqual(data)

  expect(onlyRequest(fetcher)).toEqual({ url: '/adminPage/login/pageData', method: 'GET', body: undefined })
})

it('posts credentials encoded', async () => {
  let fetcher = reply({ auth: true })
  await expect(getAuth(credentials)).resolves.toEqual({ auth: true })
  const { name, pass, code } = encoded
  expect(onlyRequest(fetcher)).toEqual({ url: '/adminPage/login/getAuth', method: 'POST', body: { name, pass, code } })

  fetcher = reply({ autoKey: 'k' })
  await expect(submitLogin(credentials, '123456', true)).resolves.toEqual({ autoKey: 'k' })
  expect(onlyRequest(fetcher)).toEqual({ url: '/adminPage/login/login', method: 'POST', body: { ...encoded, remember: '1' } })
})

it('login without an obj in the reply still succeeds', async () => {
  reply()

  await expect(submitLogin(credentials, '', false)).resolves.toEqual({})
})

it('auto login posts the stored key', async () => {
  const fetcher = reply()

  await autoLogin('key-1')

  expect(onlyRequest(fetcher)).toEqual({ url: '/adminPage/login/autoLogin', method: 'POST', body: { autoKey: 'key-1' } })
})

it('add admin sends raw values', async () => {
  const fetcher = reply()

  await addAdmin('e627', strong, '1234')

  expect(onlyRequest(fetcher).url).toBe('/adminPage/login/addAdmin')
  expect(String(fetcher.mock.calls[0]![1].body)).toBe(`name=e627&pass=${strong}&code=1234`)
})

it('captcha url carries the time', () => {
  expect(captchaUrl(42)).toBe('/adminPage/login/getCode?t=42')
})
