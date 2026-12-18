import type { ShellBootstrap } from '../shared/shellBootstrap'
import type { UpdateInfo } from './types'

export function isReleaseUrl(url: string): boolean {
  return /^https:\/\/github\.com\/elf-express\/nginxWebUI\/releases\/[A-Za-z0-9._/-]+$/.test(url)
    && !url.split('/').some(part => part === '.' || part === '..')
}

/** 後端已驗過網址，外框再檢查一次；不是團隊 Release 網址就當成沒有新版 */
export function safeUpdate(update: ShellBootstrap['update']): UpdateInfo | null {
  return update && isReleaseUrl(update.url) ? update : null
}
