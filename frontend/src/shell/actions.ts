export type HeaderAction = 'help' | 'language' | 'logout'

export function runHeaderAction(action: HeaderAction, handlers: Record<HeaderAction, () => void>): void {
  if (!Object.hasOwn(handlers, action)) throw new Error(`Header action unavailable: ${action}`)
  handlers[action]()
}
