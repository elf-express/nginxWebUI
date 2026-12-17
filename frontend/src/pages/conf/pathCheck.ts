import type { ConfPaths } from './types'

export function checkPaths(p: ConfPaths, need: 'path' | 'all'): string | null {
  if (!p.nginxPath) return 'confStr.jserror2'
  if (need === 'path') return null
  if (!p.nginxExe) return 'confStr.jserror3'
  if (/[\\/]/.test(p.nginxExe) && !p.nginxDir) return 'confStr.jserror4'
  return null
}
