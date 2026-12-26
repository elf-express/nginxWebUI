import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ConfigProvider } from 'ant-design-vue'
import zhTW from 'ant-design-vue/es/locale/zh_TW'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { autoLogin } from './api'
import LoginPage from './LoginPage.vue'
import { loadLoginPage, loginState } from './state'

const { bootstrap } = vi.hoisted(() => ({ bootstrap: vi.fn() }))
vi.mock('../../shared/bootstrap', () => ({ bootstrap }))
vi.mock('./api', () => ({
  getAuth: vi.fn(), submitLogin: vi.fn(), autoLogin: vi.fn(), addAdmin: vi.fn(), fetchLoginPageData: vi.fn(),
  captchaUrl: () => '/adminPage/login/getCode?t=1',
}))

const location = { href: '' }
let wrapper: VueWrapper

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  location.href = ''
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.stubGlobal('window', Object.create(window, { location: { value: location } }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  loginState.data = null
})

async function render(initialized: boolean) {
  loginState.data = { initialized, lang: 'zh_TW', ssoConfigured: true, messages: {} }
  wrapper = mount(LoginPage, { attachTo: document.body })
  await flushPromises()
}
function storeKey() {
  localStorage.setItem('autoKey', 'key-1')
  localStorage.setItem('time', String(Date.now() - 1000))
}

it('entry mounts the page with the page data loader', async () => {
  await import('./main')

  expect(bootstrap.mock.calls).toEqual([[LoginPage, '#app', undefined, loadLoginPage]])
})

it('initialized shows login form', async () => {
  await render(true)

  expect(wrapper.find('#name').exists()).toBe(true)
  expect(wrapper.find('#adminName').exists()).toBe(false)
  expect(wrapper.find('a[href="/adminPage/sso/redirect"]').exists()).toBe(true)
  expect(wrapper.getComponent(ConfigProvider).props('locale')).toBe(zhTW)
  expect(autoLogin).not.toHaveBeenCalled()
})

it('uninitialized shows init form', async () => {
  storeKey()

  await render(false)

  expect(wrapper.find('#adminName').exists()).toBe(true)
  expect(wrapper.find('#name').exists()).toBe(false)
  expect(autoLogin).not.toHaveBeenCalled()
})

it('auto login shows only spinner', async () => {
  storeKey()
  vi.mocked(autoLogin).mockReturnValue(new Promise(() => {}))

  await render(true)

  expect(autoLogin).toHaveBeenCalledExactlyOnceWith('key-1')
  expect(wrapper.find('.ant-spin').exists()).toBe(true)
  expect(wrapper.find('#name').exists()).toBe(false)
  expect(wrapper.find('img').exists()).toBe(false)
})

it('auto login success renews the time and opens the monitor page', async () => {
  storeKey()
  const start = Date.now()
  vi.mocked(autoLogin).mockResolvedValue()

  await render(true)

  expect(location.href).toBe('/adminPage/monitor')
  expect(localStorage.getItem('autoKey')).toBe('key-1')
  expect(Number(localStorage.getItem('time'))).toBeGreaterThanOrEqual(start)
  expect(wrapper.find('#name').exists()).toBe(false)
})

it.each([new ApiError(''), new TypeError('Failed to fetch')])('auto login failure clears storage: %o', async (error) => {
  storeKey()
  vi.mocked(autoLogin).mockRejectedValue(error)

  await render(true)

  expect(wrapper.find('#name').exists()).toBe(true)
  expect(wrapper.find('.ant-alert').exists()).toBe(false)
  expect(localStorage.getItem('autoKey')).toBeNull()
  expect(localStorage.getItem('time')).toBeNull()
  expect(location.href).toBe('')
})

it.each([true, false])('only the visible form requests a captcha: initialized=%s', async (initialized) => {
  await render(initialized)

  expect(document.querySelectorAll('img[src*="getCode"]')).toHaveLength(1)
})
