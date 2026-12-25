import type { ShellBootstrap } from '../shared/shellBootstrap'

export interface GeoipBadge {
  name: string
  version?: string
  exists: boolean
}

export interface UpdateInfo {
  version: string
  url: string
}

export type ShellData = Omit<ShellBootstrap, 'update'> & { update: UpdateInfo | null }
