export function portPart(listen: string): string {
  return listen.slice(listen.lastIndexOf(':') + 1)
}

// 與 ListenPortRule 一致，只驗證埠部分，允許反向範圍及逗號分隔的多組埠。
export function isValidListen(value: string | null | undefined): boolean {
  if (!value) return false
  return portPart(value).split(',').every(item =>
    /^[0-9]{1,5}(-[0-9]{1,5})?$/.test(item)
    && item.split('-').every(port => Number(port) >= 1 && Number(port) <= 65535),
  )
}

// 轉址埠通過 isValidListen 後的第二道，埠段規則與後端 ListenPortRule.rewriteListenValid 一致；主機段仍由後端檢查。
// 產生設定時轉址只能是單一埠或由小到大的範圍；unix: 開頭沒有 IPv6 對應的寫法，開了 IPv6 就產生不出來。
export function isGeneratableRewriteListen(value: string, ipv6: boolean): boolean {
  if (/^unix:/i.test(value)) return !ipv6
  const port = portPart(value)
  if (port.includes(',') || !isValidListen(port)) return false
  const [from, to = from] = port.split('-').map(Number)
  return from <= to
}
