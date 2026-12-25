import { createApp, type App, type Component } from 'vue'
import { SessionExpiredError } from '../../shared/http'
import { loadMessages } from '../../shared/i18n'
import { fetchShellBootstrap } from '../../shared/shellBootstrap'
import DashboardPage from './DashboardPage.vue'

/** 超管（admin.type 0）才能操作 QPS 重試與停用；讀不到外框資料時當成受限帳號，不影響掛載（E-624） */
export async function canManageFromShell(): Promise<boolean> {
  try {
    return (await fetchShellBootstrap()).admin.type === 0
  } catch {
    return false
  }
}

/**
 * 監控頁上方的儀表板。整頁不是 SPA，掛載失敗只在 #dashboardApp 顯示 data-load-failed 的文字，
 * 不轉址、不動原本的監控內容；掛載完成後的錯誤只記錄。
 */
export async function mountDashboard(
  loadPage: () => Promise<{ default: Component }> = async () => ({ default: DashboardPage }),
): Promise<App | null> {
  const host = document.getElementById('dashboardApp')
  if (!host) return null
  let mounted = false
  let failed = false
  const fail = (error: unknown): void => {
    if (error instanceof SessionExpiredError) return
    console.error(error)
    if (!mounted) failed = true
  }
  const showFailure = (): null => {
    host.textContent = host.getAttribute('data-load-failed') ?? ''
    return null
  }
  try {
    const [page, , canManage] = await Promise.all([loadPage(), loadMessages(), canManageFromShell()])
    const app = createApp(page.default, { canManage })
    app.config.errorHandler = fail
    app.mount(host)
    mounted = true
    // setup／render 的錯誤不會讓 mount() 丟出，只會進 errorHandler
    if (failed) {
      app.unmount()
      return showFailure()
    }
    return app
  } catch (error) {
    fail(error)
    return failed ? showFailure() : null
  }
}

void mountDashboard()
