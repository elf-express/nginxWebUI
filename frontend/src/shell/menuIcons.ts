import type { Component } from 'vue'
import {
  AppstoreOutlined, CheckCircleOutlined, CloudServerOutlined, ClusterOutlined, DashboardOutlined, DesktopOutlined, ExportOutlined,
  FileTextOutlined, FolderOutlined, GlobalOutlined, KeyOutlined, LayoutOutlined, ReadOutlined, SafetyCertificateOutlined,
  SecurityScanOutlined, SettingOutlined, ShareAltOutlined, SwapOutlined, TeamOutlined, UnorderedListOutlined,
} from '@ant-design/icons-vue'

/** shell/bootstrap 回的 icon 名稱 → ant-design 圖示；沒列到的一律用預設圖示 */
export const MENU_ICONS: Record<string, Component> = {
  'chart-screen': DashboardOutlined, set: SettingOutlined, website: GlobalOutlined, transfer: SwapOutlined,
  share: ShareAltOutlined, cols: ClusterOutlined, 'ok-circle': CheckCircleOutlined, template: LayoutOutlined,
  folder: FolderOutlined, auz: SafetyCertificateOutlined, vercode: SecurityScanOutlined, log: FileTextOutlined,
  list: UnorderedListOutlined, export: ExportOutlined, console: DesktopOutlined, group: TeamOutlined,
  key: KeyOutlined, read: ReadOutlined,
}

const GROUP_ICONS: Record<string, Component> = {
  'set-fill': SettingOutlined, auz: SafetyCertificateOutlined, log: FileTextOutlined, engine: CloudServerOutlined,
}

function lookup(icons: Record<string, Component>, icon?: string | null): Component {
  const name = icon?.replace(/^layui-icon-/, '')
  return (name && Object.hasOwn(icons, name) ? icons[name] : undefined) ?? AppstoreOutlined
}

export function menuIcon(icon?: string | null): Component {
  return lookup(MENU_ICONS, icon)
}

export function groupIcon(icon?: string | null): Component {
  return lookup(GROUP_ICONS, icon)
}
