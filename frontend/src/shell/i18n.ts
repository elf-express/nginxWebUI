export type Translate = (key: string, ...args: (string | number)[]) => string

/** 只做 {0}、{1} 位置替換；查不到時回鍵名 */
export function createTranslator(messages: Record<string, string>): Translate {
  return (key, ...args) => {
    const template = messages[key]
    if (template === undefined) return key
    return template.replace(/\{(\d+)\}/g, (whole, index: string) => {
      const arg = args[Number(index)]
      return arg === undefined ? whole : String(arg)
    })
  }
}

// 外框自有字典：遠端模式下頁面字典來自節點，不能共用 shared 的單例
let translator = createTranslator({})

export function setShellMessages(messages: Record<string, string>): void {
  translator = createTranslator(messages)
}

export const t: Translate = (key, ...args) => translator(key, ...args)
