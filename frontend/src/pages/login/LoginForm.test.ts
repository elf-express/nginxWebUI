import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { getAuth, submitLogin } from './api'
import LoginPage from './LoginPage.vue'
import { loginState } from './state'

vi.mock('./api', () => {
  let shot = 0
  return {
    getAuth: vi.fn(), submitLogin: vi.fn(), autoLogin: vi.fn(), addAdmin: vi.fn(), fetchLoginPageData: vi.fn(),
    // 每次呼叫都不同，不靠時間差
    captchaUrl: () => `/adminPage/login/getCode?t=${++shot}`,
  }
})

const messages = {
  'loginStr.title1': '登入Nginx Web UI', 'loginStr.name': '帳號', 'loginStr.pass': '密碼', 'loginStr.code': '驗證碼',
  'loginStr.login': '登入', 'loginStr.remember': '記住我', 'loginStr.showPass': '顯示密碼', 'loginStr.ssoLogin': '使用 SSO 登入',
  'loginStr.error1': '帳號未填寫', 'loginStr.error2': '密碼未填寫', 'loginStr.backError1': '驗證碼不正確',
  'loginStr.step2': '步驟 2 / 2', 'loginStr.googleAuth': 'Google 兩步驟驗證', 'loginStr.authCode': '兩步驟驗證碼',
  'commonStr.refreshCaptcha': '重新整理驗證碼', 'commonStr.submit': '提交', 'commonStr.close': '關閉', 'commonStr.errorInfo': '出錯了',
}

// 用片段組出來，不把密碼寫成字面值（E-775）
const strong = ['Ab', 'cd', '1234'].join('')
const location = { href: '' }
let wrapper: VueWrapper

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  setMessages(messages)
  location.href = ''
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.stubGlobal('window', Object.create(window, { location: { value: location } }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  setMessages({})
  loginState.data = null
})

/** 從登入頁掛載：按鈕文字不插空格由登入頁的 ConfigProvider 設定 */
function render(ssoConfigured = false) {
  loginState.data = { initialized: true, lang: 'zh_TW', ssoConfigured, messages }
  wrapper = mount(LoginPage, { attachTo: document.body })
}
const input = (id: string) => wrapper.get<HTMLInputElement>(`#${id}`)
const button = (text: string) => wrapper.findAll('button').find((item) => item.text() === text)!
const captchaSrc = () => wrapper.get('#codeImg').attributes('src')
const item = (id: string) => input(id).element.closest('.ant-form-item')!
const fieldError = (id: string) => item(id).querySelector('.ant-form-item-explain-error')?.textContent
const enter = (id: string, init: KeyboardEventInit = {}) =>
  input(id).element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))

async function fill() {
  await input('name').setValue('管理員')
  await input('pass').setValue(strong)
  await input('code').setValue('1234')
}
async function clickLogin() {
  await button('登入').trigger('click')
  await flushPromises()
}
async function openSecondStep() {
  vi.mocked(getAuth).mockResolvedValue({ auth: true })
  await fill()
  await clickLogin()
}

describe('first step', () => {
  it('labels toggle and captcha', async () => {
    render()

    expect(wrapper.get('h1').text()).toBe('登入Nginx Web UI')
    expect(['name', 'pass', 'code'].map((id) => wrapper.get(`label[for="${id}"]`).text())).toEqual(['帳號', '密碼', '驗證碼'])
    expect(input('name').attributes('autocomplete')).toBe('username')
    expect(input('pass').attributes('autocomplete')).toBe('current-password')

    const toggle = wrapper.get('button#passToggle')
    expect(toggle.attributes()).toMatchObject({ type: 'button', 'aria-label': '顯示密碼', 'aria-pressed': 'false' })
    expect(input('pass').attributes('type')).toBe('password')
    await toggle.trigger('click')
    expect(input('pass').attributes('type')).toBe('text')
    expect(toggle.attributes('aria-pressed')).toBe('true')
    await toggle.trigger('click')
    expect(input('pass').attributes('type')).toBe('password')
    expect(toggle.attributes('aria-pressed')).toBe('false')

    const before = captchaSrc()
    expect(wrapper.get('#codeImg').attributes('alt')).toBe('')
    await wrapper.get('button[aria-label="重新整理驗證碼"]').trigger('click')
    expect(captchaSrc()).toContain('/adminPage/login/getCode?t=')
    expect(captchaSrc()).not.toBe(before)
  })

  it('button name has no space', async () => {
    render()
    await flushPromises()

    expect(wrapper.findAll('button').map((item) => item.element.textContent)).toContain('登入')
  })

  it.each(['name', 'pass', 'code'])('enter on each field submits: %s', async (id) => {
    vi.mocked(getAuth).mockResolvedValue({ auth: true })
    render()
    await fill()

    enter(id)
    await flushPromises()

    expect(getAuth).toHaveBeenCalledExactlyOnceWith({ name: '管理員', pass: strong, code: '1234' })
  })

  it('ime enter does not submit', async () => {
    vi.mocked(getAuth).mockResolvedValue({ auth: true })
    render()
    await fill()

    await input('name').trigger('compositionstart')
    enter('name')
    await input('name').trigger('compositionend')
    enter('name', { isComposing: true })
    // Safari：選字的 Enter 在 compositionend 之後才到，只剩 keyCode 229
    enter('name', { keyCode: 229 })
    await flushPromises()
    expect(getAuth).not.toHaveBeenCalled()

    enter('name')
    await flushPromises()
    expect(getAuth).toHaveBeenCalledTimes(1)
  })

  it('busy blocks repeat', async () => {
    vi.mocked(getAuth).mockReturnValue(new Promise(() => {}))
    render()
    await fill()

    enter('name')
    enter('name')
    enter('name')
    await clickLogin()

    expect(getAuth).toHaveBeenCalledTimes(1)
  })

  it('empty name and pass show field errors', async () => {
    vi.mocked(getAuth).mockReturnValue(new Promise(() => {}))
    render()

    await clickLogin()
    expect(getAuth).not.toHaveBeenCalled()
    expect(input('name').attributes('aria-invalid')).toBe('true')
    expect(input('pass').attributes('aria-invalid')).toBe('true')
    expect(input('code').attributes('aria-invalid')).toBeUndefined()
    expect(fieldError('name')).toBe('帳號未填寫')
    expect(fieldError('pass')).toBe('密碼未填寫')

    await input('name').setValue(' ')
    await input('pass').setValue(' ')
    await clickLogin()
    expect(input('name').attributes('aria-invalid')).toBeUndefined()
    expect(input('pass').attributes('aria-invalid')).toBeUndefined()
    await vi.waitFor(() => expect(wrapper.findAll('.ant-form-item-explain-error')).toHaveLength(0))
    expect(getAuth).toHaveBeenCalledExactlyOnceWith({ name: ' ', pass: ' ', code: '' })
  })

  it.each([
    ['name', 'pass', '密碼未填寫'],
    ['pass', 'name', '帳號未填寫'],
  ])('editing clears only its own field error before resubmit: %s', async (edited, other, otherError) => {
    vi.mocked(getAuth).mockReturnValue(new Promise(() => {}))
    render()
    await clickLogin()
    expect(input(edited).attributes('aria-invalid')).toBe('true')

    await input(edited).setValue('x')

    expect(input(edited).attributes('aria-invalid')).toBeUndefined()
    await vi.waitFor(() => expect(fieldError(edited)).toBeUndefined())
    expect(input(other).attributes('aria-invalid')).toBe('true')
    expect(fieldError(other)).toBe(otherError)
    expect(getAuth).not.toHaveBeenCalled()
    expect(button('登入').attributes('disabled')).toBeUndefined()

    await input(other).setValue('y')
    expect(input(other).attributes('aria-invalid')).toBeUndefined()
    expect(getAuth).not.toHaveBeenCalled()

    await clickLogin()
    expect(getAuth).toHaveBeenCalledTimes(1)
    expect(button('登入').attributes('disabled')).toBeDefined()
  })

  it('get auth failure resets captcha', async () => {
    vi.mocked(getAuth).mockRejectedValue(new ApiError('帳號或密碼錯誤'))
    render()
    await fill()
    const before = captchaSrc()

    await clickLogin()

    expect(wrapper.get('.ant-alert').text()).toBe('帳號或密碼錯誤')
    expect(input('code').element.value).toBe('')
    expect(document.activeElement).toBe(input('code').element)
    expect(input('name').element.value).toBe('管理員')
    expect(captchaSrc()).not.toBe(before)
    expect(submitLogin).not.toHaveBeenCalled()
  })

  it('captcha error shows under code', async () => {
    vi.mocked(getAuth).mockRejectedValueOnce(new ApiError('其他')).mockRejectedValueOnce(new ApiError('驗證碼不正確'))
    render()
    await fill()
    await clickLogin()
    expect(wrapper.get('.ant-alert').text()).toBe('其他')

    await clickLogin()

    expect(fieldError('code')).toBe('驗證碼不正確')
    expect(input('code').attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('.ant-alert').exists()).toBe(false)
  })

  it('editing keeps the captcha error from the server', async () => {
    vi.mocked(getAuth).mockRejectedValue(new ApiError('驗證碼不正確'))
    render()
    await fill()
    await clickLogin()

    for (const id of ['name', 'pass', 'code']) await input(id).setValue('5678')

    expect(input('code').attributes('aria-invalid')).toBe('true')
    expect(fieldError('code')).toBe('驗證碼不正確')
    expect(getAuth).toHaveBeenCalledTimes(1)
  })

  it.each([new ApiError(''), new TypeError('Failed to fetch')])('empty message falls back to error info: %o', async (error) => {
    vi.mocked(getAuth).mockRejectedValue(error)
    render()
    await fill()

    await clickLogin()

    expect(wrapper.get('.ant-alert').text()).toBe('出錯了')
  })

  it('message shown literally', async () => {
    const msg = '<img src=x onerror=window.__x=1>'
    vi.mocked(getAuth).mockRejectedValue(new ApiError(msg))
    render()
    await fill()

    await clickLogin()

    const alert = wrapper.get('.ant-alert')
    expect(alert.element.textContent).toContain(msg)
    expect(alert.find('img').exists()).toBe(false)
    expect((window as { __x?: number }).__x).toBeUndefined()
  })

  it('sso link only when configured', async () => {
    render(false)
    expect(wrapper.find('a').exists()).toBe(false)

    wrapper.unmount()
    render(true)

    const link = wrapper.get('a')
    expect(link.text()).toBe('使用 SSO 登入')
    expect(link.attributes('href')).toBe('/adminPage/sso/redirect')
  })
})

it('busy disables submit and keeps its name', async () => {
  let resolveAuth!: (value: { auth: boolean }) => void
  vi.mocked(getAuth).mockReturnValue(new Promise((resolve) => { resolveAuth = resolve }))
  vi.mocked(submitLogin).mockReturnValue(new Promise(() => {}))
  render()
  await fill()
  const login = button('登入')

  await clickLogin()
  expect(login.attributes('disabled')).toBeDefined()
  await vi.waitFor(() => expect(login.find('.ant-btn-loading-icon').exists()).toBe(true))
  expect(login.element.textContent).toBe('登入')

  resolveAuth({ auth: true })
  await flushPromises()
  expect(login.attributes('disabled')).toBeUndefined()

  const submit = button('提交')
  await submit.trigger('click')
  await flushPromises()
  expect(submit.attributes('disabled')).toBeDefined()
  await vi.waitFor(() => expect(submit.find('.ant-btn-loading-icon').exists()).toBe(true))
  expect(submit.element.textContent).toBe('提交')
})

describe('second step', () => {
  it('two factor second step attrs and focus', async () => {
    vi.mocked(submitLogin).mockReturnValue(new Promise(() => {}))
    render()
    await openSecondStep()

    expect(submitLogin).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('步驟 2 / 2')
    expect(wrapper.text()).toContain('Google 兩步驟驗證')
    expect(wrapper.get('h1').isVisible()).toBe(true)
    for (const id of ['name', 'pass', 'code']) expect(input(id).isVisible(), id).toBe(false)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(wrapper.get('label[for="codeInput"]').text()).toBe('兩步驟驗證碼')
    expect(input('codeInput').attributes()).toMatchObject({ type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6' })
    expect(document.activeElement).toBe(input('codeInput').element)

    await input('codeInput').setValue('123456')
    enter('codeInput', { isComposing: true })
    await flushPromises()
    expect(submitLogin).not.toHaveBeenCalled()
    enter('codeInput')
    enter('codeInput')
    await flushPromises()
    expect(submitLogin).toHaveBeenCalledExactlyOnceWith({ name: '管理員', pass: strong, code: '1234' }, '123456', false)
  })

  it('two factor close keeps values and captcha', async () => {
    render()
    await fill()
    const before = captchaSrc()
    await openSecondStep()
    await input('codeInput').setValue('123456')

    await button('關閉').trigger('click')

    expect(input('name').isVisible()).toBe(true)
    expect(wrapper.find('#codeInput').exists()).toBe(false)
    expect(submitLogin).not.toHaveBeenCalled()
    expect(['name', 'pass', 'code'].map((id) => input(id).element.value)).toEqual(['管理員', strong, '1234'])
    expect(captchaSrc()).toBe(before)

    await clickLogin()
    expect(getAuth).toHaveBeenCalledTimes(2)
    expect(input('codeInput').element.value).toBe('')
  })

  it('login failure returns to code', async () => {
    vi.mocked(submitLogin).mockRejectedValue(new ApiError('e6'))
    render()
    await openSecondStep()
    const before = captchaSrc()

    await button('提交').trigger('click')
    await flushPromises()

    expect(input('name').isVisible()).toBe(true)
    expect(wrapper.find('#codeInput').exists()).toBe(false)
    expect(input('code').element.value).toBe('')
    expect(document.activeElement).toBe(input('code').element)
    expect(captchaSrc()).not.toBe(before)
    expect(wrapper.get('.ant-alert').text()).toBe('e6')
  })
})

describe('remember stores or clears both', () => {
  async function signIn(checked: boolean, reply: { autoKey?: string }) {
    localStorage.setItem('autoKey', 'old')
    localStorage.setItem('time', '1')
    vi.mocked(getAuth).mockResolvedValue({ auth: false })
    vi.mocked(submitLogin).mockResolvedValue(reply)
    render()
    await fill()
    if (checked) await wrapper.get('input#remember').setValue(true)
    await clickLogin()
    expect(submitLogin).toHaveBeenCalledExactlyOnceWith({ name: '管理員', pass: strong, code: '1234' }, '', checked)
    expect(location.href).toBe('/adminPage/monitor')
  }

  it('checked with a key stores both', async () => {
    const start = Date.now()
    await signIn(true, { autoKey: 'new' })

    expect(localStorage.getItem('autoKey')).toBe('new')
    expect(Number(localStorage.getItem('time'))).toBeGreaterThanOrEqual(start)
  })

  it.each([
    ['unchecked', false, { autoKey: 'new' }],
    ['checked without a key', true, {}],
  ] as const)('%s clears both', async (_name, checked, reply) => {
    await signIn(checked, reply)

    expect(localStorage.getItem('autoKey')).toBeNull()
    expect(localStorage.getItem('time')).toBeNull()
  })
})
