export interface MenuItem {
  key: string
  label: string
  href: string
  target?: '_blank'
  /** menu.html 的 layui 圖示名稱（layui-icon- 之後的部分） */
  icon?: string
}

export interface MenuGroup {
  key: string
  label: string
  items: MenuItem[]
}

export interface GeoipBadge {
  name: string
  version?: string
  exists: boolean
}

export interface UpdateInfo {
  version: string
  url: string
  docker: string
  update: string
}

export interface ShellBootData {
  ctx: string
  projectName: string
  currentVersion: string
  brandLogoUrl?: string
  lang: 'zh' | 'zh_TW' | 'en_US'
  adminName: string
  geoip: GeoipBadge[]
  update?: UpdateInfo
  groups: MenuGroup[]
}
