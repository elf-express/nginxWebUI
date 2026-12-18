import type { TabKey } from './types'

export const TAB_KEYS = ['geoip', 'deny', 'allow', 'geo', 'asn', 'cert'] as const

export const TAB_TITLE_KEYS: Record<TabKey, string> = {
  geoip: 'geoipStr.title',
  deny: 'denyAllowStr.blackTab',
  allow: 'denyAllowStr.whiteTab',
  geo: 'geoStr.title',
  asn: 'asnStr.title',
  cert: 'menuStr.cert',
}

/** `#` 加 key（大小寫相符）才算；其他（含空字串、`#foo`、`#GEO`）一律回 geoip */
export function tabFromHash(hash: string): TabKey {
  const key = hash.startsWith('#') ? hash.slice(1) : ''
  return (TAB_KEYS as readonly string[]).includes(key) ? (key as TabKey) : 'geoip'
}

export function hashOf(key: TabKey): string {
  return `#${key}`
}

/** 先把 hash 換成指定分頁再重新載入（下載成功後不論原本 hash，都回到 IP 資料庫分頁） */
export function reloadAt(
  key: TabKey,
  loc: Pick<Location, 'pathname' | 'search' | 'reload'> = window.location,
  hist: Pick<History, 'replaceState' | 'state'> = window.history,
): void {
  hist.replaceState(hist.state, '', loc.pathname + loc.search + hashOf(key))
  loc.reload()
}
