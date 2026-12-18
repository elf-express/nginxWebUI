import { afterEach, describe, expect, it, vi } from 'vitest'
import { runHeaderAction, type HeaderAction } from './actions'

const handlersOf = () => ({ help: vi.fn(), language: vi.fn(), logout: vi.fn() })

describe('header actions', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('only help language logout are actions', () => {
    const legacy = { showHelp: vi.fn(), changeLang: vi.fn(), loginOut: vi.fn() }
    for (const [name, fn] of Object.entries(legacy)) vi.stubGlobal(name, fn)
    const handlers = handlersOf()
    for (const action of ['help', 'language', 'logout'] as const) runHeaderAction(action, handlers)
    for (const handler of Object.values(handlers)) expect(handler).toHaveBeenCalledTimes(1)
    for (const fn of Object.values(legacy)) expect(fn).not.toHaveBeenCalled()
  })
  it('throws if a handler is missing', () => {
    const { language, logout } = handlersOf()
    expect(() => runHeaderAction('help', { language, logout } as unknown as Record<HeaderAction, () => void>)).toThrow('Header action unavailable: help')
  })
  it('does not touch showUpdate', () => {
    const spy = vi.fn()
    vi.stubGlobal('showUpdate', spy)
    const handlers = handlersOf()
    for (const action of ['help', 'language', 'logout'] as const) runHeaderAction(action, handlers)
    // @ts-expect-error Online update is no longer a header action.
    expect(() => runHeaderAction('update', handlers)).toThrow('Header action unavailable')
    expect(spy).not.toHaveBeenCalled()
  })
})
