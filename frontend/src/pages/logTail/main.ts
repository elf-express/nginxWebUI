import { defineComponent, h, type Component } from 'vue'
import { bootstrap } from '../../shared/bootstrap'
import { SessionExpiredError } from '../../shared/http'
import { loadMessages } from '../../shared/i18n'

/** This entry owns its mount state; other SPA entries cannot suppress its failure message. */
export async function mountLogTail(
  loadPage: () => Promise<{ default: Component }> = () => import('./LogTailPage.vue'),
): Promise<void> {
  const host = document.getElementById('logTailApp')
  if (!host) return
  const id = host.dataset.logId ?? ''
  let page: Component

  // Wait for both: a failed page import still needs the dictionary for its message,
  // and a session redirect must win over any other failure.
  const load = async (): Promise<void> => {
    const [loaded, dictionary] = await Promise.allSettled([loadPage(), loadMessages()])
    const errors = [loaded, dictionary].flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []))
    if (loaded.status === 'rejected' || dictionary.status === 'rejected') {
      throw errors.find((error) => error instanceof SessionExpiredError) ?? errors[0]
    }
    page = loaded.value.default
  }

  await bootstrap(defineComponent(() => () => h(page, { id })), '#logTailApp', undefined, load)
}

void mountLogTail()
