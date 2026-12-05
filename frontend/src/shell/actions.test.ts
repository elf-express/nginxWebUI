import { afterEach, describe, expect, it, vi } from 'vitest'
import { runHeaderAction } from './actions'

describe('header actions', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('calls the selected existing action once', () => {
    const legacyLogout = vi.fn()
    const showHelp = vi.fn()
    const changeLang = vi.fn()
    const showUpdate = vi.fn()
    vi.stubGlobal('loginOut', legacyLogout)
    vi.stubGlobal('showHelp', showHelp)
    vi.stubGlobal('changeLang', changeLang)
    vi.stubGlobal('showUpdate', showUpdate)
    runHeaderAction('logout')
    runHeaderAction('help')
    runHeaderAction('language')
    runHeaderAction('update', { version: '2', url: '/jar', docker: 'image', update: 'new' })
    expect(legacyLogout).toHaveBeenCalledTimes(1)
    expect(showHelp).toHaveBeenCalledTimes(1)
    expect(changeLang).toHaveBeenCalledTimes(1)
    expect(showUpdate).toHaveBeenCalledExactlyOnceWith('2', '/jar', 'image', 'new')
  })
  it('throws if a dependency or required update data is missing', () => {
    vi.stubGlobal('showHelp', undefined)
    expect(() => runHeaderAction('help')).toThrow()
    vi.stubGlobal('showUpdate', vi.fn())
    expect(() => runHeaderAction('update')).toThrow()
  })
})
