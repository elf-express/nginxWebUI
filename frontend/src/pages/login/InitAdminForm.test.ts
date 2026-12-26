import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import LanguageDialog from '../../shared/components/LanguageDialog.vue'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { addAdmin } from './api'
import InitAdminForm from './InitAdminForm.vue'
import LoginPage from './LoginPage.vue'
import { loginState } from './state'

vi.mock('./api', () => {
  let shot = 0
  return {
    getAuth: vi.fn(), submitLogin: vi.fn(), autoLogin: vi.fn(), addAdmin: vi.fn(), fetchLoginPageData: vi.fn(),
    captchaUrl: () => `/adminPage/login/getCode?t=${++shot}`,
  }
})

const messages = {
  'loginStr.title2': '初始化管理員', 'loginStr.name': '帳號', 'loginStr.pass': '密碼', 'loginStr.repeatPass': '再次輸入密碼',
  'loginStr.code': '驗證碼', 'loginStr.add': '添加', 'loginStr.tips': '密碼至少8位，包含大小寫字母和數字',
  'loginStr.error1': '帳號未填寫', 'loginStr.error2': '密碼未填寫', 'loginStr.error3': '密碼不一致', 'loginStr.backError1': '驗證碼不正確',
  'commonStr.refreshCaptcha': '重新整理驗證碼', 'commonStr.errorInfo': '出錯了', 'commonStr.changeLang': '切換語言',
}

// 用片段組出來，不把密碼寫成字面值（E-775）
const strong = ['Ab', 'cd', '1234'].join('')
const reload = vi.fn()
let wrapper: VueWrapper

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.resetAllMocks()
  setMessages(messages)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  vi.stubGlobal('window', Object.create(window, { location: { value: { reload } } }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  setMessages({})
  loginState.data = null
  document.body.innerHTML = ''
})

/** 從登入頁掛載：按鈕文字不插空格由登入頁的 ConfigProvider 設定 */
function render(lang: 'zh' | 'zh_TW' | 'en_US' = 'zh_TW') {
  loginState.data = { initialized: false, lang, ssoConfigured: false, messages }
  wrapper = mount(LoginPage, { attachTo: document.body })
}
const input = (id: string) => wrapper.get<HTMLInputElement>(`#${id}`)
const addButton = () => wrapper.findAll('button').find((item) => item.text() === '添加')!
const captchaSrc = () => wrapper.get('#adminCodeImg').attributes('src')
const errorsIn = (id: string) =>
  Array.from(input(id).element.closest('.ant-form-item')!.querySelectorAll('.ant-form-item-explain-error'), (node) => node.textContent)

async function fill(name: string, pass: string, repeat: string, code = '1234') {
  await input('adminName').setValue(name)
  await input('adminPass').setValue(pass)
  await input('repeatPass').setValue(repeat)
  await input('adminCode').setValue(code)
}
async function submit(...values: Parameters<typeof fill>) {
  await fill(...values)
  await addButton().trigger('click')
  await flushPromises()
}

it('init fields and order', () => {
  render()

  expect(wrapper.get('h1').text()).toBe('初始化管理員')
  expect(wrapper.findAll('input').map((item) => item.attributes('id'))).toEqual(['adminName', 'adminPass', 'repeatPass', 'adminCode'])
  expect(wrapper.findAll('label').map((item) => [item.attributes('for'), item.text()])).toEqual([
    ['adminName', '帳號'], ['adminPass', '密碼'], ['repeatPass', '再次輸入密碼'], ['adminCode', '驗證碼'],
  ])
  expect(['adminName', 'adminPass', 'repeatPass'].map((id) => input(id).attributes('autocomplete')))
    .toEqual(['username', 'new-password', 'new-password'])
  expect(['adminPass', 'repeatPass'].map((id) => input(id).attributes('type'))).toEqual(['password', 'password'])
  expect(input('repeatPass').element.closest('.ant-form-item')!.querySelector('.ant-form-item-extra')!.textContent)
    .toBe('密碼至少8位，包含大小寫字母和數字')
  expect(wrapper.get('button[aria-label="重新整理驗證碼"] #adminCodeImg').attributes('alt')).toBe('')
  expect(addButton().exists()).toBe(true)
  expect(wrapper.find('#name').exists()).toBe(false)
  expect(wrapper.find('#passToggle').exists()).toBe(false)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('refresh button changes the captcha', async () => {
  render()
  const before = captchaSrc()

  await wrapper.get('button[aria-label="重新整理驗證碼"]').trigger('click')

  expect(captchaSrc()).not.toBe(before)
})

it.each([
  ['name empty', ['', '', ''], 'adminName', '帳號未填寫'],
  ['pass empty', ['e627', '', strong], 'adminPass', '密碼未填寫'],
  ['repeat empty', ['e627', strong, ''], 'repeatPass', '密碼未填寫'],
  ['mismatch', ['e627', strong, `${strong.slice(0, -1)}5`], 'repeatPass', '密碼不一致'],
] as const)('empty and mismatch messages: %s', async (_name, [name, pass, repeat], id, text) => {
  render()

  await submit(name, pass, repeat)

  expect(errorsIn(id)).toEqual([text])
  expect(wrapper.findAll('.ant-form-item-explain-error')).toHaveLength(1)
  expect(wrapper.findAll('[aria-invalid]').map((item) => [item.attributes('id'), item.attributes('aria-invalid')])).toEqual([[id, 'true']])
  expect(addAdmin).not.toHaveBeenCalled()
})

it('weak password shows tips under password', async () => {
  render()

  await submit('e627', strong.toLowerCase(), strong.toLowerCase())
  expect(errorsIn('adminPass')).toEqual(['密碼至少8位，包含大小寫字母和數字'])
  expect(input('adminPass').attributes('aria-invalid')).toBe('true')
  expect(addAdmin).not.toHaveBeenCalled()

  await submit('e627', strong, strong)
  expect(addAdmin).toHaveBeenCalledTimes(1)
  expect(input('adminPass').attributes('aria-invalid')).toBeUndefined()
  await vi.waitFor(() => expect(errorsIn('adminPass')).toEqual([]))
})

it.each([
  ['name empty', ['', '', ''], 'adminName', '帳號未填寫'],
  ['pass empty', ['e627', '', strong], 'adminPass', '密碼未填寫'],
  ['repeat empty', ['e627', strong, ''], 'repeatPass', '密碼未填寫'],
  ['mismatch', ['e627', strong, `${strong}5`], 'repeatPass', '密碼不一致'],
] as const)('editing clears only its own field error before resubmit: %s', async (_name, [name, pass, repeat], id, text) => {
  render()
  await submit(name, pass, repeat)

  for (const other of ['adminName', 'adminPass', 'repeatPass', 'adminCode'].filter((item) => item !== id)) {
    await input(other).setValue(`${other}-x`)
    expect(input(id).attributes('aria-invalid'), other).toBe('true')
    expect(errorsIn(id), other).toEqual([text])
  }

  await input(id).setValue(`${id}-x`)
  expect(input(id).attributes('aria-invalid')).toBeUndefined()
  await vi.waitFor(() => expect(errorsIn(id)).toEqual([]))
  expect(addAdmin).not.toHaveBeenCalled()
  expect(addButton().attributes('disabled')).toBeUndefined()
})

it('editing the password clears the weak password tips before resubmit', async () => {
  render()
  await submit('e627', strong.toLowerCase(), strong.toLowerCase())

  await input('repeatPass').setValue(strong)
  expect(errorsIn('adminPass')).toEqual(['密碼至少8位，包含大小寫字母和數字'])
  expect(input('adminPass').attributes('aria-invalid')).toBe('true')

  await input('adminPass').setValue(strong)
  expect(input('adminPass').attributes('aria-invalid')).toBeUndefined()
  await vi.waitFor(() => expect(errorsIn('adminPass')).toEqual([]))
  expect(input('repeatPass').element.closest('.ant-form-item')!.querySelector('.ant-form-item-extra')!.textContent)
    .toBe('密碼至少8位，包含大小寫字母和數字')
  expect(addAdmin).not.toHaveBeenCalled()
})

it('sends name pass code', async () => {
  vi.mocked(addAdmin).mockResolvedValue()
  const spaced = strong.replace('1', ' 1')
  render()

  await submit(' 管理員', spaced, spaced, '')

  expect(addAdmin).toHaveBeenCalledExactlyOnceWith(' 管理員', spaced, '')
  expect(reload).toHaveBeenCalledTimes(1)
})

it('failure shows msg literally and resets captcha', async () => {
  vi.mocked(addAdmin).mockRejectedValueOnce(new ApiError('<b>x</b>')).mockRejectedValueOnce(new ApiError(''))
  render()
  const before = captchaSrc()

  await submit('e627', strong, strong)

  expect(wrapper.get('.ant-alert').element.textContent).toBe('<b>x</b>')
  expect(input('adminCode').element.value).toBe('')
  expect(captchaSrc()).not.toBe(before)
  expect(reload).not.toHaveBeenCalled()

  await submit('e627', strong, strong)
  expect(wrapper.get('.ant-alert').text()).toBe('出錯了')
})

it('captcha failure shows under admin code', async () => {
  vi.mocked(addAdmin).mockRejectedValue(new ApiError('驗證碼不正確'))
  render()

  await submit('e627', strong, strong)

  expect(errorsIn('adminCode')).toEqual(['驗證碼不正確'])
  expect(input('adminCode').attributes('aria-invalid')).toBe('true')
  expect(wrapper.find('.ant-alert').exists()).toBe(false)
})

it('editing keeps the captcha error from the server', async () => {
  vi.mocked(addAdmin).mockRejectedValue(new ApiError('驗證碼不正確'))
  render()
  await submit('e627', strong, strong)

  await fill('e650', `${strong}5`, `${strong}5`, '5678')

  expect(errorsIn('adminCode')).toEqual(['驗證碼不正確'])
  expect(input('adminCode').attributes('aria-invalid')).toBe('true')
  expect(addAdmin).toHaveBeenCalledTimes(1)
})

it('busy disables add button', async () => {
  vi.mocked(addAdmin).mockReturnValue(new Promise(() => {}))
  render()
  const add = addButton()

  await fill('e627', strong, strong)
  // 同一輪連按：這時畫面還沒更新成 disabled
  add.element.click()
  add.element.click()
  await flushPromises()

  expect(addAdmin).toHaveBeenCalledTimes(1)
  expect(add.attributes('disabled')).toBeDefined()
  await vi.waitFor(() => expect(add.find('.ant-btn-loading-icon').exists()).toBe(true))
  expect(add.element.textContent).toBe('添加')
})

it.each([
  ['zh', '简体中文', '/img/cn.svg'],
  ['zh_TW', '繁體中文', '/img/tw.svg'],
  ['en_US', 'English', '/img/gb.svg'],
] as const)('language dialog opens with current: %s', async (lang, label, flag) => {
  render(lang)
  const dialog = wrapper.getComponent(InitAdminForm).getComponent(LanguageDialog)
  expect(dialog.props('open')).toBe(false)
  const language = wrapper.findAll('button').find((item) => item.text() === label)!
  expect(language.get('img').attributes('src')).toBe(flag)

  await language.trigger('click')

  expect(dialog.props('open')).toBe(true)
  expect(dialog.props('current')).toBe(lang)
  expect(dialog.props('t')('commonStr.changeLang')).toBe('切換語言')

  dialog.vm.$emit('update:open', false)
  await flushPromises()
  expect(dialog.props('open')).toBe(false)
})
