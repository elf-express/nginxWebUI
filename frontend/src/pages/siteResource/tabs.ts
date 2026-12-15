export type SiteTab = 'www' | 'password'

/** 網址 hash 對應的分頁籤；不認得的 hash（含空字串）一律回 www */
export function tabFromHash(hash: string): SiteTab {
  return hash === '#password' ? 'password' : 'www'
}

export function hashOf(tab: SiteTab): string {
  return `#${tab}`
}
