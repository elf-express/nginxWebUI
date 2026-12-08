import { createApp, h, type App, type Component } from 'vue'
import { ConfigProvider } from 'ant-design-vue'
import { antLocaleOf } from '../shared/antLocale'
import { getLang, loadMessages } from '../shared/i18n'
import AdminShell from './AdminShell.vue'
import { readShellData } from './seed'
import type { ShellBootData } from './types'

type ShellWindow = Window & { __adminShellBooted?: boolean; __adminShellPending?: boolean; loadLegacyNginxInfo?: () => void }

const ROOT_ID = 'adminShellApp'
const SEED_ID = 'adminShellSeed'
const LEGACY_SELECTORS = ['.layui-header', '.layui-side']
const LEGACY_MARK = 'adminShellHidden'
const CSS_VARIABLES = ['--admin-shell-top', '--admin-shell-left', '--admin-shell-right']

let app: App | null = null

export interface ShellDependencies {
  loadMessages: () => Promise<unknown>
  loadStylesheet: (href: string) => Promise<void>
}

/** ctx 可能是路徑（/nginx）或不含協定的完整網址（//host:port/nginx），一律取路徑部分。 */
function ctxPath(ctx: string): string {
  try {
    return new URL(`${ctx}/`, window.location.href).pathname.replace(/\/$/, '')
  } catch {
    return ctx
  }
}

/** 登入／初始化家族（含 /adminPage/login/noServer）不掛外框。 */
export function isShellPage(pathname: string, ctx: string): boolean {
  const base = ctxPath(ctx)
  const login = `${base}/adminPage/login`
  if (pathname === login || pathname.startsWith(`${login}/`)) return false
  return pathname.startsWith(`${base}/adminPage/`)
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

function legacyElements(): HTMLElement[] {
  return LEGACY_SELECTORS.flatMap(selector => Array.from(document.querySelectorAll<HTMLElement>(selector)))
}

function activate(root: HTMLElement): void {
  for (const element of legacyElements()) {
    if (element.hidden || element.dataset[LEGACY_MARK] !== undefined) continue
    element.dataset[LEGACY_MARK] = ''
    element.hidden = true
    element.setAttribute('inert', '')
  }
  root.hidden = false
  document.body.dataset.adminShell = 'active'
  document.documentElement.removeAttribute('data-shell-loading')
  ;(window as ShellWindow).__adminShellBooted = true
}

/** 還原舊版 header／選單與內容區定位；可重複呼叫。 */
export function rollbackAdminShell(): void {
  document.documentElement.removeAttribute('data-shell-loading')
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
  }
  for (const element of legacyElements()) {
    if (element.dataset[LEGACY_MARK] === undefined) continue
    delete element.dataset[LEGACY_MARK]
    element.hidden = false
    element.removeAttribute('inert')
  }
  delete document.body.dataset.adminShell
  for (const name of CSS_VARIABLES) document.body.style.removeProperty(name)
  delete (window as ShellWindow).__adminShellBooted
  ;(window as ShellWindow).__adminShellPending = false
  // 載入舊版 header 的 Nginx 版本；jQuery 尚未載入時由 header 的 load 事件補取
  const legacy = (window as ShellWindow).loadLegacyNginxInfo
  if (typeof legacy === 'function') legacy()
}

/** 掛載外框；首次掛載完成前的任何錯誤都 reject，成功才啟用並隱藏舊版外框。 */
export async function mountAdminShell(root: HTMLElement, data: ShellBootData, shell: Component = AdminShell): Promise<void> {
  if (app) return
  let active = false
  let failure: unknown = null
  const instance = createApp({
    render: () => h(ConfigProvider, { locale: antLocaleOf(getLang()) }, () => h(shell, { data })),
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
}

/** 由 adminShell 入口呼叫：讀種子、載入字典與樣式後掛載；任何失敗只回退外框，不重載頁面。 */
export async function startAdminShell(
  deps: ShellDependencies = { loadMessages, loadStylesheet },
): Promise<boolean> {
  if ((window as ShellWindow).__adminShellBooted) return true
  try {
    const root = document.getElementById(ROOT_ID)
    const seed = document.getElementById(SEED_ID)
    const menu = document.querySelector<HTMLElement>('.layui-side')
    if (!root || !seed || !menu) throw new Error('Admin shell seed, container or menu is missing')
    if (!isShellPage(window.location.pathname, seed.dataset.ctx ?? '')) {
      rollbackAdminShell()
      return false
    }
    const css = root.dataset.css
    if (css && new URL(css, window.location.href).origin !== window.location.origin) throw new Error('Admin shell stylesheet must be same-origin')
    await Promise.all([deps.loadMessages(), css ? deps.loadStylesheet(css) : Promise.resolve()])
    const data = readShellData(seed, menu)
    if (!data.groups.some(group => group.items.length > 0)) throw new Error('Admin shell navigation has no usable links')
    await mountAdminShell(root, data)
    return true
  } catch (error) {
    console.error(error)
    rollbackAdminShell()
    return false
  }
}
