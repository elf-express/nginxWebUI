export interface IpTag {
  ip: string
  valid: boolean
}

// 判斷與切分規則照搬舊頁 static/js/adminPage/protectionCert/denyAllow.js（IPv6 很寬鬆，連 `:` 都算有效）
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/
const IPV6 = /^([0-9a-fA-F]{0,4}:){1,7}[0-9a-fA-F]{0,4}(\/\d{1,3})?$/

export function isValidIp(raw: string): boolean {
  const ip = raw.trim()
  if (ip === 'all') return true
  if (IPV4.test(ip)) {
    const [address, prefix] = ip.split('/')
    return address.split('.').every((part) => Number(part) <= 255) && (prefix === undefined || Number(prefix) <= 32)
  }
  return IPV6.test(ip)
}

const toTag = (ip: string): IpTag => ({ ip, valid: isValidIp(ip) })
const notEmpty = (value: string): boolean => value !== ''

/** 輸入框按 Enter 或逗號時的內容 */
export function splitTyped(raw: string): string[] {
  return raw.trim().replace(/,$/, '').split(/[\s,;]+/).filter(notEmpty)
}

/** 批量匯入與貼上的內容 */
export function splitText(text: string): string[] {
  return text.split(/[\n\r,;\s]+/).filter(notEmpty)
}

/** 資料庫裡的 ip 欄位；舊頁存進去的換行可能是 CRLF */
export function splitStored(ip: string | null): string[] {
  return (ip ?? '').split(/[\n,;\s]+/).filter(notEmpty)
}

/** 貼上後要不要自動切開；同舊頁，只有分號時不切 */
export function pasteNeedsSplit(value: string): boolean {
  return /[\n, ]/.test(value)
}

/** 不去重：資料庫裡重複的也照樣列出 */
export function tagsFromStored(ip: string | null): IpTag[] {
  return splitStored(ip).map(toTag)
}

/** 回新陣列，跳過既有與同批重複的；duplicateIndex 是第一個重複值所在的標籤 */
export function addIps(tags: IpTag[], values: string[]): { tags: IpTag[]; added: number; duplicateIndex: number | null } {
  const next = [...tags]
  const indexes = new Map<string, number>()
  next.forEach((tag, index) => {
    if (!indexes.has(tag.ip)) indexes.set(tag.ip, index)
  })
  let duplicateIndex: number | null = null
  for (const value of values) {
    const existing = indexes.get(value)
    if (existing !== undefined) {
      duplicateIndex ??= existing
      continue
    }
    indexes.set(value, next.length)
    next.push(toTag(value))
  }
  return { tags: next, added: next.length - tags.length, duplicateIndex }
}

export function matchesFilter(tag: IpTag, filter: string): boolean {
  return tag.ip.toLowerCase().includes(filter.toLowerCase())
}

export function ipStats(tags: IpTag[], filter: string): { total: number; invalid: number; matched: number | null } {
  return {
    total: tags.length,
    invalid: tags.filter((tag) => !tag.valid).length,
    matched: filter === '' ? null : tags.filter((tag) => matchesFilter(tag, filter)).length,
  }
}

export function joinIps(tags: IpTag[]): string {
  return tags.map((tag) => tag.ip).join('\n')
}

/** 排程以 HH:mm 完全比對，所以小時要補零；空字串＝不自動抓取；null＝格式不對 */
export function normalizeFetchTime(raw: string): string | null {
  const time = raw.trim()
  if (time === '') return ''
  return /^([01]?\d|2[0-3]):[0-5]\d$/.test(time) ? time.padStart(5, '0') : null
}
