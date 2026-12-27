import { createApp, type App, type Component } from 'vue'
import { SessionExpiredError } from '../../shared/http'
import { loadMessages, t, te } from '../../shared/i18n'
import { showLoadFailure } from '../../shared/loadFailure'

/** This entry owns its mount state; other SPA entries cannot suppress its failure message. */
export async function mountLogTail(
  loadPage: () => Promise<{ default: Component }> = () => import('./LogTailPage.vue'),
): Promise<void> {
  const host = document.getElementById('logTailApp')
  if (!host) return
  let app: App | undefined
  let mounted = false
  let failed = false
  const onError = (error: unknown): void => {
    if (error instanceof SessionExpiredError) return
    console.error(error)
    if (!mounted) failed = true
  }

  // Wait for both: a failed page import still needs the dictionary for its message.
  const [page, dictionary] = await Promise.allSettled([loadPage(), loadMessages()])
  const errors = [page, dictionary].flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []))
  if (errors.some((error) => error instanceof SessionExpiredError)) return
  errors.forEach(onError)

  if (page.status === 'fulfilled' && dictionary.status === 'fulfilled') {
    try {
      app = createApp(page.value.default, { id: host.dataset.logId ?? '' })
      app.config.errorHandler = onError
      app.mount(host)
      mounted = true
    } catch (error) {
      onError(error)
    }
  }
  if (!failed) return
  // setup/render errors only reach errorHandler, so mount() still returns with a partial page to remove.
  if (mounted) app?.unmount()
  const translated = dictionary.status === 'fulfilled' && te('spaStr.loadFailed') && te('spaStr.reload')
  showLoadFailure(host, translated ? { message: t('spaStr.loadFailed'), reload: t('spaStr.reload') } : undefined)
}

void mountLogTail()
