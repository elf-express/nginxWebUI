type HeaderAction = 'help' | 'language' | 'logout'

export function runHeaderAction(action: HeaderAction): void {
  const names: Record<HeaderAction, string> = {
    help: 'showHelp', language: 'changeLang', logout: 'loginOut',
  }
  const legacy = (window as unknown as Record<string, unknown>)[names[action]]
  if (typeof legacy !== 'function') throw new Error(`Header action unavailable: ${action}`)
  legacy()
}
