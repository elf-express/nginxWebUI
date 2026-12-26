import type { LangCode } from '../../shared/components/languageDialog'
import { setMessages } from '../../shared/i18n'
import { fetchLoginPageData } from './api'
import type { LoginPageData } from './types'

const HTML_LANG: Record<LangCode, string> = { zh: 'zh-CN', zh_TW: 'zh-TW', en_US: 'en' }

/** 掛載前由 loadLoginPage 填好，元件直接讀 */
export const loginState: { data: LoginPageData | null } = { data: null }

/** 未登入時不能打 /adminPage/i18n，字典隨 pageData 一起取得；失敗往外丟，由 bootstrap 回舊頁 */
export async function loadLoginPage(): Promise<void> {
  const data = await fetchLoginPageData()
  setMessages(data.messages)
  document.documentElement.lang = HTML_LANG[data.lang]
  loginState.data = data
}
