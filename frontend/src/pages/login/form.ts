import type { Params } from '../../shared/http'
import type { Credentials } from './types'

/** 記住我的期限：7 天 */
export const AUTO_LOGIN_MAX_AGE = 604_800_000

const KEY = 'autoKey'
const TIME = 'time'

// btoa 只吃 Latin-1，中文與 emoji 要先轉成 UTF-8 位元組
function encode(value: string): string {
  return btoa(Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(''))
}

/** 後端固定解兩層 Base64，結果與舊頁的 js-base64 相同 */
export function encodeTwice(value: string): string {
  return encode(encode(value))
}

/**
 * 與後端 addAdmin 相同：大寫、小寫、數字都要有，8–100 字。
 * 後端（PwdCheckUtil）逐個 char 判斷，所以拆成 UTF-16 單位再比對；整串比對會多收增補平面的字母。
 */
export function isStrongPassword(pass: string): boolean {
  const units = pass.split('')
  return [/\p{Uppercase}/u, /\p{Lowercase}/u, /\p{Nd}/u].every((kind) => units.some((unit) => kind.test(unit)))
    && pass.length >= 8 && pass.length <= 100
}

export function credentialParams({ name, pass, code }: Credentials): Params {
  return { name: encodeTwice(name), pass: encodeTwice(pass), code: encodeTwice(code) }
}

export function loginParams(credentials: Credentials, authCode: string, remember: boolean): Params {
  const params: Params = { ...credentialParams(credentials), authCode: encodeTwice(authCode) }
  if (remember) params.remember = '1'
  return params
}

/** 驗證碼錯誤顯示在驗證碼欄位下方，其餘後端訊息顯示在卡片頂部 */
export function messageTarget(msg: string, captchaMessage: string): 'captcha' | 'alert' {
  return msg !== '' && msg === captchaMessage ? 'captcha' : 'alert'
}

export function readAutoKey(storage: Storage, now: number): string | null {
  const autoKey = storage.getItem(KEY)
  return autoKey && now - Number(storage.getItem(TIME)) < AUTO_LOGIN_MAX_AGE ? autoKey : null
}

export function saveRemember(storage: Storage, autoKey: string, now: number): void {
  storage.setItem(KEY, autoKey)
  storage.setItem(TIME, String(now))
}

export function clearRemember(storage: Storage): void {
  storage.removeItem(KEY)
  storage.removeItem(TIME)
}
