import { get, post } from '../../shared/http'
import { credentialParams, loginParams } from './form'
import type { Credentials, LoginPageData } from './types'

const BASE = '/adminPage/login/'

export function fetchLoginPageData(): Promise<LoginPageData> {
  return get<LoginPageData>(BASE + 'pageData')
}

/** 檢查驗證碼與帳密，回傳這個帳號要不要兩步驟驗證 */
export function getAuth(c: Credentials): Promise<{ auth: boolean }> {
  return post<{ auth: boolean }>(BASE + 'getAuth', credentialParams(c))
}

/** 沒勾記住我時回應可能沒有 obj */
export async function submitLogin(c: Credentials, authCode: string, remember: boolean): Promise<{ autoKey?: string }> {
  return (await post<{ autoKey?: string } | undefined>(BASE + 'login', loginParams(c, authCode, remember))) ?? {}
}

export function autoLogin(autoKey: string): Promise<void> {
  return post(BASE + 'autoLogin', { autoKey })
}

/** 初始化送原值，不編碼 */
export function addAdmin(name: string, pass: string, code: string): Promise<void> {
  return post(BASE + 'addAdmin', { name, pass, code })
}

/** 伺服器只記最後一次 getCode 的答案，每要一次圖，前一張就失效 */
export function captchaUrl(now = Date.now()): string {
  return `${BASE}getCode?t=${now}`
}
