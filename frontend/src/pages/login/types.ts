import type { LangCode } from '../../shared/components/languageDialog'

/** GET /adminPage/login/pageData 的內容：登入頁與 noServer 頁共用 */
export interface LoginPageData {
  initialized: boolean
  lang: LangCode
  ssoConfigured: boolean
  messages: Record<string, string>
}

export interface Credentials {
  name: string
  pass: string
  code: string
}
