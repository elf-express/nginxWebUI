import { afterEach, describe, expect, it, vi } from 'vitest'
import { runHeaderAction } from './actions'

describe('header actions', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('only help language logout are actions', () => {
    const legacyLogout = vi.fn()
    const showHelp = vi.fn()
    const changeLang = vi.fn()
    vi.stubGlobal('loginOut', legacyLogout)
    vi.stubGlobal('showHelp', showHelp)
    vi.stubGlobal('changeLang', changeLang)
    runHeaderAction('logout')
    runHeaderAction('help')
    runHeaderAction('language')
    expect(legacyLogout).toHaveBeenCalledTimes(1)
    expect(showHelp).toHaveBeenCalledTimes(1)
    expect(changeLang).toHaveBeenCalledTimes(1)
  })
  it('throws if a dependency is missing', () => {
    vi.stubGlobal('showHelp', undefined)
    expect(() => runHeaderAction('help')).toThrow()
  })
  it('does not touch showUpdate', () => {
    const spy = vi.fn()
    vi.stubGlobal('showUpdate', spy)
    for (const name of ['showHelp', 'changeLang', 'loginOut']) vi.stubGlobal(name, vi.fn())
    for (const action of ['help', 'language', 'logout'] as const) runHeaderAction(action)
    // @ts-expect-error Online update is no longer a header action.
    expect(() => runHeaderAction('update')).toThrow('Header action unavailable')
    expect(spy).not.toHaveBeenCalled()
  })
})
