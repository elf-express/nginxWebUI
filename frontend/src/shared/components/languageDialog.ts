import { post } from '../http'

export type LangCode = 'zh' | 'zh_TW' | 'en_US'

/** 語言名稱一律用該語言自己的寫法，不進字典 */
export const LANG_OPTIONS: readonly { code: LangCode; label: string; flag: string }[] = [
  { code: 'zh', label: '简体中文', flag: 'cn' },
  { code: 'zh_TW', label: '繁體中文', flag: 'tw' },
  { code: 'en_US', label: 'English', flag: 'gb' },
]

export function flagOf(lang: LangCode): string {
  return LANG_OPTIONS.find(option => option.code === lang)!.flag
}

/** 語言是全站設定，成功後整頁重新載入；失敗時錯誤原樣丟出 */
export async function changeLanguage(lang: LangCode, reload: () => void = () => window.location.reload()): Promise<void> {
  await post('/adminPage/login/changeLang', { lang })
  reload()
}
