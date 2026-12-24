import type { LangCode } from './components/languageDialog'
import { get } from './http'

/** 0＝超級管理員，1＝受限帳號 */
export type AdminType = 0 | 1

export interface ShellMenuItem {
  key: string
  labelKey: string
  path: string
  icon: string
  target: '_blank' | null
  activePaths: string[]
}

export interface ShellMenuGroup {
  key: string
  labelKey: string
  icon: string
  items: ShellMenuItem[]
}

/** 首頁在所有群組之上，群組依序為設定、安全與資源、觀測與資料、系統管理 */
export interface ShellMenuData {
  home: ShellMenuItem
  groups: ShellMenuGroup[]
}

export interface ShellBootstrap {
  projectName: string
  currentVersion: string
  brand: { hasLogo: boolean; logoUrl: string | null }
  lang: LangCode
  messages: Record<string, string>
  admin: { name: string; type: AdminType }
  node: { kind: 'local' | 'remote'; label: string }
  update: { version: string; url: string } | null
  menu: ShellMenuData
}

/** 同一個文件內多個入口同時啟動時共用一次請求 */
let loading: Promise<ShellBootstrap> | null = null

/** 外框資料一律由主控端產生；失敗時錯誤原樣丟出 */
export function fetchShellBootstrap(): Promise<ShellBootstrap> {
  if (!loading) {
    loading = get<ShellBootstrap>('/adminPage/shell/bootstrap')
      .then((data) => ({
        ...data,
        brand: { ...data.brand, logoUrl: data.brand.logoUrl ?? null },
        update: data.update ?? null,
      }))
      .finally(() => {
        loading = null
      })
  }
  return loading
}
