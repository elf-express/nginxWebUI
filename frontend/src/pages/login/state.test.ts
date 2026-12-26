import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages, t } from '../../shared/i18n'
import { fetchLoginPageData } from './api'
import { loadLoginPage, loginState } from './state'
import type { LoginPageData } from './types'

vi.mock('./api', () => ({ fetchLoginPageData: vi.fn() }))

const pageData = (lang: LoginPageData['lang']): LoginPageData =>
  ({ initialized: true, lang, ssoConfigured: false, messages: { 'loginStr.name': '帳號' } })

beforeEach(() => {
  vi.resetAllMocks()
  setMessages({})
  loginState.data = null
})
afterEach(() => document.documentElement.removeAttribute('lang'))

it.each([
  ['zh', 'zh-CN'],
  ['zh_TW', 'zh-TW'],
  ['en_US', 'en'],
] as const)('load sets messages and html lang: %s', async (lang, htmlLang) => {
  vi.mocked(fetchLoginPageData).mockResolvedValue(pageData(lang))

  await loadLoginPage()

  expect(t('loginStr.name')).toBe('帳號')
  expect(document.documentElement.lang).toBe(htmlLang)
  expect(loginState.data).toEqual(pageData(lang))
})

it('load failure is rethrown', async () => {
  vi.mocked(fetchLoginPageData).mockRejectedValue(new Error('down'))

  await expect(loadLoginPage()).rejects.toThrow('down')

  expect(loginState.data).toBeNull()
})
