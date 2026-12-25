import { describe, expect, it } from 'vitest'
import type { ShellMenuData, ShellMenuItem } from '../shared/shellBootstrap'
import { groupTitle, groupToExpand, isActiveItem, normalizePath } from './menu'

const items = {
  basic: { path: '/adminPage/basic', activePaths: [] },
  conf: { path: '/adminPage/conf', activePaths: ['/adminPage/bak'] },
  protectionCert: { path: '/adminPage/protectionCert', activePaths: ['/adminPage/cert', '/adminPage/denyAllow'] },
  log: { path: '/adminPage/log', activePaths: ['/adminPage/log/tail'] },
  doc: { path: '/doc/api.html', activePaths: [] },
}
const entry = (key: string, path: string, activePaths: string[] = []): ShellMenuItem => ({ key, labelKey: `menuStr.${key}`, path, icon: '', target: null, activePaths })
const MENU: ShellMenuData = {
  home: entry('monitor', '/adminPage/monitor'),
  groups: [
    { key: 'config', labelKey: 'menuStr.groupConfig', icon: '', items: [entry('basic', '/adminPage/basic'), entry('conf', '/adminPage/conf', ['/adminPage/bak'])] },
    { key: 'security', labelKey: 'menuStr.groupSecurity', icon: '', items: [entry('protectionCert', '/adminPage/protectionCert', ['/adminPage/cert', '/adminPage/denyAllow'])] },
    { key: 'observability', labelKey: 'menuStr.groupObservability', icon: '', items: [entry('log', '/adminPage/log', ['/adminPage/log/tail']), entry('operateLog', '/adminPage/operateLog')] },
    { key: 'system', labelKey: 'menuStr.remoteTitle', icon: '', items: [entry('remote', '/adminPage/remote')] },
  ],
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

  it('groupTitle uses labelKey then mainNav', () => {
    const tr = (key: string) => ({ 'commonStr.mainNav': 'Main', 'menuStr.remoteTitle': 'System', 'menuStr.empty': '' })[key] ?? key

    expect(groupTitle({ key: 's', labelKey: 'menuStr.remoteTitle', icon: '', items: [] }, tr)).toBe('System')
    expect(groupTitle({ key: 's', labelKey: 'menuStr.empty', icon: '', items: [] }, tr)).toBe('Main')
  })

  it.each([
    ['/adminPage/operateLog', 'observability'],
    ['/adminPage/cert', 'security'],
    ['/adminPage/monitor', 'config'],
    ['/adminPage/unknown', 'config'],
  ])('groupToExpand picks current group (%s)', (pathname, expected) => {
    expect(groupToExpand(MENU, pathname)).toBe(expected)
  })

  it('groupToExpand returns empty without groups', () => {
    expect(groupToExpand({ home: MENU.home, groups: [] }, '/adminPage/log')).toBe('')
  })
})
