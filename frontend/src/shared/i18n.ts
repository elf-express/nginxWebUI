import { get } from './http'

export type Messages = Record<string, string>

let messages: Messages = {}
let lang = ''
/** 同一個文件內多個入口（外框、頁面）同時啟動時共用一次字典請求 */
let loading: Promise<string> | null = null

export function setMessages(next: Messages): void {
  messages = next
}

// 只做 {0}、{1} 位置替換；properties 值裡的 @ | { } 都是字面值
export function t(key: string, ...args: (string | number)[]): string {
  const template = messages[key]
  if (template === undefined) {
    return key
  }
  return template.replace(/\{(\d+)\}/g, (whole, index: string) => {
    const arg = args[Number(index)]
    return arg === undefined ? whole : String(arg)
  })
}

export function te(key: string): boolean {
  return key in messages
}

/** 最近一次 loadMessages 取得的語系 */
export function getLang(): string {
  return lang
}

export function loadMessages(): Promise<string> {
  if (!loading) {
    loading = get<{ lang: string; messages: Messages }>('/adminPage/i18n')
      .then((data) => {
        setMessages(data.messages)
        lang = data.lang
        return data.lang
      })
      .finally(() => {
        loading = null
      })
  }
  return loading
}
