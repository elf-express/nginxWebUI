import { t } from './i18n'

/** 舊頁「確定」按鈕文字；英文字典沿用排版用的 &nbsp;，只移除不渲染 HTML */
export function okLabel(): string {
  return t('commonStr.ok').replaceAll('&nbsp;', '').trim()
}
