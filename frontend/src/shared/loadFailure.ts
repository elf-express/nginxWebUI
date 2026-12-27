import { fetchShellBootstrap } from './shellBootstrap'

const BUILT_IN = { message: 'Failed to load the page.', reload: 'Reload' }

/**
 * 把 target 的內容換成載入失敗訊息與重新載入鈕。
 * 只用 DOM，不靠 Vue 與字典（兩者都可能沒載到）；文字一律當純文字，不解析 HTML。
 */
export function showLoadFailure(target: HTMLElement, text: { message: string; reload: string } = BUILT_IN): void {
  const message = document.createElement('p')
  message.textContent = text.message

  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = text.reload
  button.addEventListener('click', () => window.location.reload())

  const block = document.createElement('div')
  block.setAttribute('data-load-failed', '')
  block.setAttribute('role', 'alert')
  block.append(message, button)
  target.replaceChildren(block)
}

/**
 * 資料端點回 404 時問主控：是遠端節點就回「節點版本過舊」的文字（取自主控字典，舊節點的字典可能沒有這個鍵）。
 * 本機、主控問不到或沒有這個鍵都回 null，呼叫端照一般讀取失敗顯示。
 */
export async function nodeOutdatedMessage(): Promise<string | null> {
  try {
    const { node, messages } = await fetchShellBootstrap()
    return node.kind === 'remote' ? (messages['shellStr.nodeOutdated'] ?? null) : null
  } catch {
    return null
  }
}
