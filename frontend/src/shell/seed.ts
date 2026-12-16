import type { GeoipBadge, MenuGroup, MenuItem, ShellBootData, UpdateInfo } from './types'

function parseGroup(element: HTMLElement, index: number): MenuGroup {
  const label = element.querySelector(':scope > a')?.textContent?.trim() ?? ''
  const items: MenuItem[] = []
  element.querySelectorAll<HTMLAnchorElement>(':scope > dl > dd > a').forEach(anchor => {
    const href = anchor.getAttribute('href')?.trim() ?? ''
    if (!href || /^javascript\s*:/i.test(href)) return
    try {
      const parsed = new URL(href, window.location.href)
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== window.location.origin) return
    } catch {
      return
    }
    const item: MenuItem = { key: `${index}-${items.length}`, label: anchor.textContent?.trim() ?? '', href }
    const iconName = /(?:^|\s)layui-icon-([\w-]+)/.exec(anchor.querySelector('i.layui-icon')?.getAttribute('class') ?? '')?.[1]
    if (iconName) item.icon = iconName
    if (anchor.getAttribute('target') === '_blank') item.target = '_blank'
    items.push(item)
  })
  return { key: String(index), label, items }
}

function readGeoip(seed: HTMLElement): GeoipBadge[] {
  return Array.from(seed.querySelectorAll<HTMLElement>('[data-shell-geoip]'), element => {
    const badge: GeoipBadge = {
      name: element.dataset.cloudflare === 'true' ? 'Cloudflare' : element.dataset.name ?? '',
      exists: element.dataset.exists === 'true',
    }
    if (element.dataset.version) badge.version = element.dataset.version
    return badge
  })
}

export function isReleaseUrl(url: string): boolean {
  return /^https:\/\/github\.com\/elf-express\/nginxWebUI\/releases\/[A-Za-z0-9._/-]+$/.test(url)
    && !url.split('/').some(part => part === '.' || part === '..')
}

function readUpdate(seed: HTMLElement): UpdateInfo | undefined {
  const element = seed.querySelector<HTMLElement>('[data-shell-update]')
  const url = element?.dataset.url
  if (!element || !url || !isReleaseUrl(url)) return undefined
  return { version: element.dataset.version ?? '', url }
}

export function readShellData(seed: HTMLElement, legacyMenu: HTMLElement): ShellBootData {
  const lang = seed.dataset.lang
  const nav = legacyMenu.matches('nav') ? legacyMenu : legacyMenu.querySelector<HTMLElement>('nav')
  const groups = Array.from(nav?.querySelectorAll<HTMLElement>('[data-shell-group]') ?? [], parseGroup)
  const result: ShellBootData = {
    ctx: seed.dataset.ctx ?? '', projectName: seed.dataset.projectName ?? '',
    currentVersion: seed.dataset.currentVersion ?? '', adminName: seed.dataset.adminName ?? '',
    lang: lang === 'zh_TW' || lang === 'en_US' ? lang : 'zh',
    geoip: readGeoip(seed), groups,
  }
  if (seed.dataset.brandLogoUrl) result.brandLogoUrl = seed.dataset.brandLogoUrl
  const update = readUpdate(seed)
  if (update) result.update = update
  return result
}
