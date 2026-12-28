import { createApp, h, type App, type Component } from 'vue'
import { ConfigProvider } from 'ant-design-vue'
import { antLocaleOf } from '../shared/antLocale'
import { SessionExpiredError } from '../shared/http'
import { showLoadFailure } from '../shared/loadFailure'
import { fetchShellBootstrap, type ShellBootstrap } from '../shared/shellBootstrap'
import AdminShell from './AdminShell.vue'
import { setShellMessages } from './i18n'
import { safeUpdate } from './seed'
import type { ShellData } from './types'

type ShellWindow = Window & { __adminShellBooted?: boolean; spaStr?: { reload?: string } }

const ROOT_ID = 'adminShellApp'
const LOGIN_PATH = '/adminPage/login'
const CSS_VARIABLES = ['--admin-shell-top', '--admin-shell-left', '--admin-shell-right']
const FAILURE_KEY = 'shellStr.shellLoadFailed'
const BUILT_IN_FAILURE = { message: 'Failed to load the menu and header.', reload: 'Reload' }

let app: App | null = null

export interface ShellDependencies {
  fetchBootstrap: () => Promise<ShellBootstrap>
  loadStylesheet: (href: string) => Promise<void>
}

/** 登入／初始化家族（含 /adminPage/login/noServer）不掛外框。 */
export function isShellPage(pathname: string): boolean {
  if (pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`)) return false
  return pathname.startsWith('/adminPage/')
}

/** 載入外框樣式；同一個 href 只建一個 link，失敗時移除該 link 並 reject。 */
export function loadStylesheet(href: string): Promise<void> {
  const existing = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[data-admin-shell-css]'))
    .find(link => link.getAttribute('href') === href)
  if (existing?.dataset.loaded === 'true') return Promise.resolve()
  const link = existing ?? document.createElement('link')
  return new Promise((resolve, reject) => {
    link.addEventListener('load', () => { link.dataset.loaded = 'true'; resolve() }, { once: true })
    link.addEventListener('error', () => { link.remove(); reject(new Error(`Admin shell stylesheet failed: ${href}`)) }, { once: true })
    if (!existing) {
      link.rel = 'stylesheet'
      link.href = href
      link.dataset.adminShellCss = ''
      document.head.append(link)
    }
  })
}

function activate(root: HTMLElement): void {
  root.hidden = false
  document.body.dataset.adminShell = 'active'
  ;(window as ShellWindow).__adminShellBooted = true
}

/** 卸載外框並還原內容區定位；可重複呼叫。 */
export function resetAdminShell(): void {
  const mounted = app
  app = null
  try {
    mounted?.unmount()
  } catch (error) {
    console.error(error)
  }
  const root = document.getElementById(ROOT_ID)
  if (root) {
    root.replaceChildren()
    root.hidden = true
    delete root.dataset.shellFailed
  }
  delete document.body.dataset.adminShell
  for (const name of CSS_VARIABLES) document.body.style.removeProperty(name)
  delete (window as ShellWindow).__adminShellBooted
}

/**
 * 在外框的位置顯示失敗訊息與重新載入鈕，不動頁面內容。
 * messages 只能是主控端的字典：遠端模式下頁面 HTML 的字典來自節點，舊節點沒有這個鍵。
 */
export function showShellFailure(root: HTMLElement, messages?: Record<string, string>): void {
  resetAdminShell()
  const message = messages?.[FAILURE_KEY]
  const reload = (window as ShellWindow).spaStr?.reload || BUILT_IN_FAILURE.reload
  showLoadFailure(root, message ? { message, reload } : BUILT_IN_FAILURE)
  root.dataset.shellFailed = ''
  root.hidden = false
}

/** 掛載外框；首次掛載完成前的任何錯誤都 reject，成功才啟用。 */
export async function mountAdminShell(root: HTMLElement, data: ShellData, shell: Component = AdminShell): Promise<void> {
  if (app) return
  let active = false
  let failure: unknown = null
  const instance = createApp({
    render: () => h(ConfigProvider, { locale: antLocaleOf(data.lang) }, () => h(shell, { data })),
  })
  instance.config.errorHandler = (error) => {
    if (active) console.error(error)
    else failure ??= error
  }
  try {
    instance.mount(root)
  } catch (error) {
    failure ??= error
  }
  if (failure !== null) {
    try { instance.unmount() } catch { /* 卸載錯誤時略過 */ }
    root.replaceChildren()
    throw failure
  }
  app = instance
  active = true
  activate(root)
  // 內容區寬度到這裡才變成外框的版面；先畫好的圖表只聽 window resize，補發一次讓它們重算
  window.dispatchEvent(new Event('resize'))
}

/** 同源才載入；一律回 promise，失敗也能等字典到了再決定訊息。 */
async function loadShellStyle(css: string | undefined, load: ShellDependencies['loadStylesheet']): Promise<void> {
  if (!css) return
  if (new URL(css, window.location.href).origin !== window.location.origin) throw new Error('Admin shell stylesheet must be same-origin')
  await load(css)
}

/** 由 adminShell 入口呼叫：取得外框資料與樣式後掛載；失敗只在外框的位置顯示訊息，不重載頁面（登入失效例外：不顯示）。 */
export async function startAdminShell(
  deps: ShellDependencies = { fetchBootstrap: fetchShellBootstrap, loadStylesheet },
): Promise<boolean> {
  if ((window as ShellWindow).__adminShellBooted) return true
  const root = document.getElementById(ROOT_ID)
  if (!root || !isShellPage(window.location.pathname)) return false
  let messages: Record<string, string> | undefined
  try {
    // 樣式先失敗時也要等字典，訊息才有翻譯
    const [boot, style] = await Promise.allSettled([deps.fetchBootstrap(), loadShellStyle(root.dataset.css, deps.loadStylesheet)])
    if (boot.status === 'rejected') throw boot.reason
    messages = boot.value.messages
    if (style.status === 'rejected') throw style.reason
    if (!boot.value.menu.groups.some(group => group.items.length > 0)) throw new Error('Admin shell navigation has no usable links')
    setShellMessages(messages)
    await mountAdminShell(root, { ...boot.value, update: safeUpdate(boot.value.update) })
    return true
  } catch (error) {
    // 登入失效時 http 層已把瀏覽器轉到登入頁，這不是外框載入失敗
    if (error instanceof SessionExpiredError) return false
    console.error(error)
    showShellFailure(root, messages)
    return false
  }
}
