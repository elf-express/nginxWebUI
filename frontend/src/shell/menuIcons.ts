import type { Component } from 'vue'
import {
  AppstoreOutlined, CheckCircleOutlined, ClusterOutlined, DashboardOutlined, DesktopOutlined, ExportOutlined,
  FileTextOutlined, FolderOutlined, GlobalOutlined, KeyOutlined, LayoutOutlined, ReadOutlined, SafetyCertificateOutlined,
  SecurityScanOutlined, SettingOutlined, ShareAltOutlined, SwapOutlined, TeamOutlined, UnorderedListOutlined,
} from '@ant-design/icons-vue'

/** menu.html 的 layui 圖示名稱 → ant-design 圖示；沒列到的一律用預設圖示 */
export const MENU_ICONS: Record<string, Component> = {
  'chart-screen': DashboardOutlined, set: SettingOutlined, website: GlobalOutlined, transfer: SwapOutlined,
  share: ShareAltOutlined, cols: ClusterOutlined, 'ok-circle': CheckCircleOutlined, template: LayoutOutlined,
  folder: FolderOutlined, auz: SafetyCertificateOutlined, vercode: SecurityScanOutlined, log: FileTextOutlined,
  list: UnorderedListOutlined, export: ExportOutlined, console: DesktopOutlined, group: TeamOutlined,
  key: KeyOutlined, read: ReadOutlined,
}

export function menuIcon(name?: string): Component {
  return (name && Object.hasOwn(MENU_ICONS, name) ? MENU_ICONS[name] : undefined) ?? AppstoreOutlined
}
