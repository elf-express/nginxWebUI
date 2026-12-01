import type { UpdateInfo } from './types'

type HeaderAction = 'help' | 'language' | 'logout' | 'update'
type LegacyAction = (...args: string[]) => void

export function runHeaderAction(action: HeaderAction, update?: UpdateInfo): void {
  const names: Record<HeaderAction, string> = {
    help: 'showHelp', language: 'changeLang', logout: 'loginOut', update: 'showUpdate',
  }
  const legacy = (window as unknown as Record<string, unknown>)[names[action]]
  if (typeof legacy !== 'function') throw new Error(`Header action unavailable: ${action}`)
  if (action === 'update') {
    if (!update) throw new Error('Header update data unavailable')
    ;(legacy as LegacyAction)(update.version, update.url, update.docker, update.update)
  } else {
    ;(legacy as LegacyAction)()
  }
}
