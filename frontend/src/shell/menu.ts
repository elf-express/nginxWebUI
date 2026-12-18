import type { ShellMenuGroup, ShellMenuItem } from '../shared/shellBootstrap'
import type { Translate } from './i18n'

/** 只取 pathname，轉小寫並去掉結尾的 /；網址解析失敗回空字串 */
export function normalizePath(path: string): string {
  try {
    return new URL(path, window.location.href).pathname.toLowerCase().replace(/\/+$/, '') || '/'
  } catch {
    return ''
  }
}

/** 目前頁等於項目的 path 或任一子頁才算，不比前綴 */
export function isActiveItem(item: Pick<ShellMenuItem, 'path' | 'activePaths'>, pathname: string): boolean {
  const current = normalizePath(pathname)
  return current !== '' && [item.path, ...item.activePaths].some(path => normalizePath(path) === current)
}

/** 標題是空字串時退回主導覽名稱，群組按鈕不會沒有名稱 */
export function groupTitle(group: ShellMenuGroup, nodeLabel: string, tr: Translate): string {
  const title = group.dynamic ? nodeLabel : group.labelKey ? tr(group.labelKey) : ''
  return title || tr('commonStr.mainNav')
}
