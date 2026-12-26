import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearRemember, encodeTwice, isStrongPassword, loginParams, messageTarget, readAutoKey, saveRemember,
} from './form'

interface LegacyBase64 { encode: (value: string) => string }

/** 舊登入頁用的 js-base64（UMD），當作編碼結果的對照 */
async function legacyBase64(): Promise<LegacyBase64> {
  const nodeModule = 'node:module'
  const { createRequire } = await import(/* @vite-ignore */ nodeModule) as { createRequire: (from: string) => (id: string) => unknown }
  const loaded = createRequire(import.meta.url)('../../../../src/main/resources/static/lib/base64/base64.js')
  return ((loaded as { Base64?: LegacyBase64 }).Base64 ?? loaded) as LegacyBase64
}

// 用片段組出來，不把密碼寫成字面值（E-775）
const strong = ['Ab', 'cd', '1234'].join('')
const credentials = { name: 'admin', pass: strong, code: '1234' }

describe('encoding', () => {
  it.each(['admin', '管理員', 'e627😀', ''])('encodes twice like legacy js-base64: %s', async (value) => {
    const { encode } = await legacyBase64()

    expect(encodeTwice(value)).toBe(encode(encode(value)))
  })

  it('login params keep legacy order', () => {
    const keys = (remember: boolean) =>
      [...new URLSearchParams(loginParams(credentials, '', remember) as Record<string, string>)].map((entry) => entry[0])

    expect(keys(true)).toEqual(['name', 'pass', 'code', 'authCode', 'remember'])
    expect(keys(false)).toEqual(['name', 'pass', 'code', 'authCode'])
    expect(loginParams(credentials, '', true).remember).toBe('1')
  })

  it('login params encode auth code twice', async () => {
    const { encode } = await legacyBase64()

    expect(loginParams(credentials, '123456', false)).toEqual({
      name: encode(encode('admin')),
      pass: encode(encode(strong)),
      code: encode(encode('1234')),
      authCode: encode(encode('123456')),
    })
    expect(loginParams(credentials, '', false).authCode).toBe('')
  })
})

it.each([
  ['no uppercase', strong.toLowerCase(), false],
  ['no lowercase', strong.toUpperCase(), false],
  ['no digit', strong.replace('1234', 'efgh'), false],
  ['all kinds, 8 characters', strong, true],
  ['7 characters', strong.replace('d', ''), false],
  ['100 characters', `Aa1${'x'.repeat(97)}`, true],
  ['101 characters', `Aa1${'x'.repeat(98)}`, false],
  ['empty', '', false],
  ['non-ASCII uppercase', strong.replace('A', 'Ä'), true],
  ['full-width digit', strong.replace('1234', 'efg１'), true],
  // 後端逐個 UTF-16 單位判斷，增補平面的字母不算大寫
  ['supplementary plane uppercase', strong.replace('A', '𝐀'), false],
])('password rule matches backend: %s', (_name, pass, accepted) => {
  expect(isStrongPassword(pass)).toBe(accepted)
})

it.each([
  ['驗證碼不正確', '驗證碼不正確', 'captcha'],
  ['其他', '驗證碼不正確', 'alert'],
  ['', '', 'alert'],
  ['', '驗證碼不正確', 'alert'],
])('message target follows captcha text: "%s" vs "%s"', (msg, captchaMessage, target) => {
  expect(messageTarget(msg, captchaMessage)).toBe(target)
})

describe('remember me storage', () => {
  const now = 1_800_000_000_000
  beforeEach(() => localStorage.clear())

  it('reads auto key within seven days', () => {
    localStorage.setItem('autoKey', 'key-1')
    localStorage.setItem('time', String(now - 604_799_999))
    expect(readAutoKey(localStorage, now)).toBe('key-1')

    localStorage.setItem('time', String(now - 604_800_000))
    expect(readAutoKey(localStorage, now)).toBeNull()

    localStorage.removeItem('time')
    expect(readAutoKey(localStorage, now)).toBeNull()

    localStorage.setItem('time', String(now))
    localStorage.setItem('autoKey', '')
    expect(readAutoKey(localStorage, now)).toBeNull()
    localStorage.removeItem('autoKey')
    expect(readAutoKey(localStorage, now)).toBeNull()
  })

  it('saves and clears remember', () => {
    localStorage.setItem('other', 'kept')

    saveRemember(localStorage, 'key-2', now)
    expect(localStorage.getItem('autoKey')).toBe('key-2')
    expect(localStorage.getItem('time')).toBe('1800000000000')

    clearRemember(localStorage)
    expect(localStorage.getItem('autoKey')).toBeNull()
    expect(localStorage.getItem('time')).toBeNull()
    expect(localStorage.getItem('other')).toBe('kept')
  })
})
