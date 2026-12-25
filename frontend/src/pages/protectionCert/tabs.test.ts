import { expect, it, vi } from 'vitest'
import { TAB_KEYS, TAB_TITLE_KEYS, hashOf, reloadAt, tabFromHash } from './tabs'

it('TAB_KEYS and titles in order', () => {
  expect([...TAB_KEYS]).toEqual(['geoip', 'deny', 'allow', 'geo', 'asn', 'cert'])
  expect(TAB_KEYS.map((key) => TAB_TITLE_KEYS[key])).toEqual([
    'geoipStr.title',
    'denyAllowStr.blackTab',
    'denyAllowStr.whiteTab',
    'geoStr.title',
    'asnStr.title',
    'menuStr.cert',
  ])
})

it('tabFromHash known and unknown', () => {
  for (const key of TAB_KEYS) expect(tabFromHash(`#${key}`)).toBe(key)
  for (const hash of ['', '#foo', '#GEO', '#', 'geo']) expect(tabFromHash(hash)).toBe('geoip')
})

it('hashOf', () => {
  expect(hashOf('cert')).toBe('#cert')
  for (const key of TAB_KEYS) expect(tabFromHash(hashOf(key))).toBe(key)
})

it('reloadAt sets hash then reloads', () => {
  for (const hash of ['', '#geo']) {
    const order: string[] = []
    const loc = {
      pathname: '/adminPage/protectionCert',
      search: '?spa=1',
      hash,
      reload: vi.fn(() => { order.push('reload') }),
    }
    const state = { s: 1 }
    const hist = { state, replaceState: vi.fn(() => { order.push('replace') }) }
    reloadAt('geoip', loc, hist)
    expect(hist.replaceState).toHaveBeenCalledWith(state, '', '/adminPage/protectionCert?spa=1#geoip')
    expect(loc.reload).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['replace', 'reload'])
  }
})
