import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages } from '../../shared/i18n'
import { loadLoginPage, loginState } from '../login/state'
import NoServerPage from './NoServerPage.vue'

const { bootstrap } = vi.hoisted(() => ({ bootstrap: vi.fn() }))
vi.mock('../../shared/bootstrap', () => ({ bootstrap }))

const messages = {
  'commonStr.error': '錯誤', 'loginStr.remoteError': '無法連線到遠端服務',
  'shellStr.backToLocal': '切回本機', 'commonStr.exit': '登出', 'commonStr.errorInfo': '出錯了',
}
const LOCAL = '[data-no-server-local]'
const LOGOUT = '[data-no-server-logout]'
// http.ts 以目前網址解析轉址結果，要用完整網址
const NO_SERVER = 'http://localhost/adminPage/login/noServer'
const location = { href: NO_SERVER, pathname: '/adminPage/login/noServer' }
const fetcher = vi.fn()

enableAutoUnmount(afterEach)

beforeEach(() => {
  setMessages(messages)
  loginState.data = { initialized: true, lang: 'zh_TW', ssoConfigured: false, messages }
  location.href = NO_SERVER
  fetcher.mockReset()
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('window', Object.create(window, { location: { value: location } }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  setMessages({})
  loginState.data = null
})

function reply(body: object) {
  return new Response(JSON.stringify(body))
}
/** 伺服器回 302，fetch 跟著轉到登入頁後的回應 */
function loginRedirect() {
  return { ok: true, status: 200, redirected: true, url: 'http://localhost/adminPage/login' }
}

it('renders two buttons', () => {
  const wrapper = mount(NoServerPage)

  const result = wrapper.get('.ant-result.ant-result-warning')
  expect(result.get('h1').text()).toBe('錯誤')
  expect(result.text()).toContain('無法連線到遠端服務')
  expect(result.findAll('.ant-result-extra button').map(button => button.text())).toEqual(['切回本機', '登出'])
  expect(wrapper.findAll('button')).toHaveLength(2)
  expect(wrapper.findAll('a')).toHaveLength(0)
  expect(wrapper.find('.ant-alert').exists()).toBe(false)
})

it('back to local opens the monitor page', async () => {
  fetcher.mockResolvedValue(reply({ success: true }))
  const wrapper = mount(NoServerPage)

  await wrapper.get(LOCAL).trigger('click')
  await flushPromises()

  expect(fetcher.mock.calls.map(call => call[0])).toEqual(['/adminPage/remote/change'])
  expect(location.href).toBe('/adminPage/monitor')
})

it('logout opens the login page', async () => {
  fetcher.mockResolvedValue(loginRedirect())
  const wrapper = mount(NoServerPage)

  await wrapper.get(LOGOUT).trigger('click')
  await flushPromises()

  expect(fetcher.mock.calls.map(call => call[0])).toEqual(['/adminPage/login/loginOut'])
  expect(location.href).toBe('/adminPage/login')
  expect(wrapper.find('.ant-alert').exists()).toBe(false)
})

it('logout failure shows the error and can retry', async () => {
  fetcher.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(loginRedirect())
  const wrapper = mount(NoServerPage)

  await wrapper.get(LOGOUT).trigger('click')
  await flushPromises()

  expect(wrapper.findAll('.ant-alert-error').map(alert => alert.text())).toEqual(['出錯了'])
  expect(location.href).toBe(NO_SERVER)
  expect(wrapper.get(LOCAL).attributes('disabled')).toBeUndefined()
  expect(wrapper.get(LOGOUT).attributes('disabled')).toBeUndefined()

  await wrapper.get(LOGOUT).trigger('click')
  await flushPromises()

  expect(fetcher.mock.calls.length).toBe(2)
  expect(location.href).toBe('/adminPage/login')
  expect(wrapper.find('.ant-alert').exists()).toBe(false)
})

it.each([
  ['server message', '切換失敗', '切換失敗'],
  ['empty message', '', '出錯了'],
])('back to local failure shows the error and can retry: %s', async (_name, msg, shown) => {
  fetcher.mockResolvedValueOnce(reply({ success: false, msg })).mockResolvedValueOnce(reply({ success: true }))
  const wrapper = mount(NoServerPage)

  await wrapper.get(LOCAL).trigger('click')
  await flushPromises()

  expect(wrapper.get('.ant-alert-error').text()).toBe(shown)
  expect(location.href).toBe(NO_SERVER)
  expect(wrapper.get(LOGOUT).attributes('disabled')).toBeUndefined()

  await wrapper.get(LOCAL).trigger('click')
  await flushPromises()

  expect(fetcher.mock.calls.length).toBe(2)
  expect(location.href).toBe('/adminPage/monitor')
  expect(wrapper.find('.ant-alert').exists()).toBe(false)
})

it('expired session on back to local leaves without an error', async () => {
  fetcher.mockResolvedValue(loginRedirect())
  const wrapper = mount(NoServerPage)

  await wrapper.get(LOCAL).trigger('click')
  await flushPromises()

  expect(location.href).toBe('/adminPage/login')
  expect(wrapper.find('.ant-alert').exists()).toBe(false)
})

it.each([
  ['back to local', LOCAL, LOGOUT, '/adminPage/remote/change'],
  ['logout', LOGOUT, LOCAL, '/adminPage/login/loginOut'],
])('buttons send once while busy: %s', async (_name, pressed, other, url) => {
  fetcher.mockReturnValue(new Promise(() => {}))
  const wrapper = mount(NoServerPage)

  // 同一輪連按兩下（畫面還沒更新），更新後兩個按鈕再各按一次
  void wrapper.get(pressed).trigger('click')
  await wrapper.get(pressed).trigger('click')
  await wrapper.get(pressed).trigger('click')
  await wrapper.get(other).trigger('click')

  expect(fetcher.mock.calls.map(call => call[0])).toEqual([url])
  expect(wrapper.get(pressed).classes()).toContain('ant-btn-loading')
  expect(wrapper.get(other).attributes('disabled')).toBeDefined()
})

it('buttons stay busy while the browser leaves the page', async () => {
  fetcher.mockResolvedValue(reply({ success: true }))
  const wrapper = mount(NoServerPage)

  await wrapper.get(LOCAL).trigger('click')
  await flushPromises()
  await wrapper.get(LOCAL).trigger('click')
  await wrapper.get(LOGOUT).trigger('click')

  expect(fetcher.mock.calls.length).toBe(1)
})

it('entry mounts the page with the page data loader', async () => {
  await import('./main')

  expect(bootstrap.mock.calls).toEqual([[NoServerPage, '#app', undefined, loadLoginPage]])
})
