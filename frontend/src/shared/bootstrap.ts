import { createApp, type App, type Component } from 'vue'
import { createPinia } from 'pinia'
import { SessionExpiredError } from './http'
import { loadMessages, t, te } from './i18n'
import { showLoadFailure } from './loadFailure'

export function legacyUrl(location: Pick<Location, 'pathname' | 'search'>): string {
  const params = new URLSearchParams(location.search)
  params.set('legacy', '1')
  return `${location.pathname}?${params.toString()}`
}

// 首次掛載完成前的任何錯誤（字典、載入、setup、render）都留在原頁：有 onFail 就只呼叫它，
// 沒有就在掛載點顯示失敗訊息與重新載入鈕；登入逾時除外，由 http 自己轉去登入頁。
// 掛載完成後的錯誤只記錄，頁面資料載入失敗由頁面自己顯示錯誤狀態。
export async function bootstrap(
  root: Component,
  selector = '#app',
  onFail?: () => void,
  load: () => Promise<unknown> = loadMessages,
): Promise<void> {
  let app: App | undefined
  let mounted = false
  let failed = false
  const onError = (err: unknown): void => {
    if (err instanceof SessionExpiredError) {
      return
    }
    console.error(err)
    if (!mounted) {
      failed = true
    }
  }

  try {
    await load()
    app = createApp(root)
    app.config.errorHandler = onError
    app.use(createPinia())
    app.mount(selector)
    mounted = true
  } catch (err) {
    onError(err)
  }

  // setup／render 的錯誤不會讓 mount() 丟出，只會進 errorHandler，所以要看 failed
  if (!failed) {
    return
  }
  // 先拿掉可能已畫出的半個頁面，才不會和失敗畫面並存
  if (mounted) {
    app?.unmount()
  }
  if (onFail) {
    onFail()
    return
  }
  const target = document.querySelector<HTMLElement>(selector)
  if (target) {
    const translated = te('spaStr.loadFailed') && te('spaStr.reload')
    showLoadFailure(target, translated ? { message: t('spaStr.loadFailed'), reload: t('spaStr.reload') } : undefined)
  }
}
