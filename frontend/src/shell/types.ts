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

export type UpgradeState = 'idle' | 'running' | 'stopped' | 'success' | 'rolledBack' | 'failed'
export type UpgradeStepState = 'waiting' | 'running' | 'done' | 'failed' | 'restored'

export interface UpgradeStep {
  key: string
  node: string | null
  state: UpgradeStepState
  /** 原因代碼，由畫面翻譯 */
  message: string | null
}

export interface UpgradeNode {
  ip: string
  role: 'primary' | 'standby'
  /** 查不到實際版本時是 null */
  version: string | null
}

export interface UpgradeStatus {
  jobId: string | null
  state: UpgradeState
  from: string | null
  to: string | null
  steps: UpgradeStep[]
  /** 原因代碼，由畫面翻譯 */
  reason: string | null
  warnings: string[]
  backupPath: string | null
  /** 單機是 null */
  nodes: UpgradeNode[] | null
  syncPaused: boolean
  installed: boolean
  codeRequired: boolean
}

export type ShellData = Omit<ShellBootstrap, 'update'> & { update: UpdateInfo | null }
