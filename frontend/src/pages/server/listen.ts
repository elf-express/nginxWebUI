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
