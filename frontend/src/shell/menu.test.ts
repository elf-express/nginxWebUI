import { describe, expect, it } from 'vitest'
import { groupTitle, isActiveItem, normalizePath } from './menu'

const items = {
  basic: { path: '/adminPage/basic', activePaths: [] },
  conf: { path: '/adminPage/conf', activePaths: ['/adminPage/bak'] },
  protectionCert: { path: '/adminPage/protectionCert', activePaths: ['/adminPage/cert', '/adminPage/denyAllow'] },
  log: { path: '/adminPage/log', activePaths: ['/adminPage/log/tail'] },
  doc: { path: '/doc/api.html', activePaths: [] },
}
const active = (pathname: string) => Object.entries(items).filter(([, item]) => isActiveItem(item, pathname)).map(([key]) => key)

describe('shell menu', () => {
  it('isActiveItem matches path and activePaths', () => {
    expect(active('/adminPage/cert')).toEqual(['protectionCert'])
    expect(active('/adminPage/denyAllow')).toEqual(['protectionCert'])
    expect(active('/adminPage/log/tail')).toEqual(['log'])
    expect(active('/adminPage/bak')).toEqual(['conf'])
  })

  it('isActiveItem edge cases', () => {
    expect(active('/adminPage/Basic/')).toEqual(['basic'])
    expect(isActiveItem({ path: '/adminPage/basic?x=1', activePaths: [] }, '/adminPage/basic')).toBe(true)
    expect(active('/adminPage/logx')).toEqual([])
    expect(active('/adminPage/log/tail2')).toEqual([])
    expect(active('/doc/api.html')).toEqual(['doc'])
  })

  it('normalizePath keeps the root and rejects unparsable urls', () => {
    expect(normalizePath('/')).toBe('/')
    expect(normalizePath('/A/b/?q=1#h')).toBe('/a/b')
    expect(normalizePath('http://[')).toBe('')
    expect(isActiveItem({ path: 'http://[', activePaths: [] }, 'http://[')).toBe(false)
  })

  it('groupTitle uses node label, labelKey, then mainNav', () => {
    const tr = (key: string) => ({ 'commonStr.mainNav': 'Main', 'menuStr.remoteTitle': 'System', 'menuStr.empty': '' })[key] ?? key
    const node = { key: 'node', dynamic: 'nodeLabel' as const, icon: '', items: [] }
    expect(groupTitle(node, 'n1', tr)).toBe('n1')
    expect(groupTitle(node, '', tr)).toBe('Main')
    expect(groupTitle({ key: 's', labelKey: 'menuStr.remoteTitle', icon: '', items: [] }, 'n1', tr)).toBe('System')
    expect(groupTitle({ key: 's', labelKey: 'menuStr.empty', icon: '', items: [] }, 'n1', tr)).toBe('Main')
    expect(groupTitle({ key: 's', icon: '', items: [] }, 'n1', tr)).toBe('Main')
  })
})
