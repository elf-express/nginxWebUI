import { expect, it } from 'vitest'
import { panelRows, checkedCount, mutexOverflow } from './view'
import type { HttpPageData } from './types'

function data(names: string[]): HttpPageData {
  return {
    groups: names.map((groupName, i) => ({
      groupName,
      displayName: groupName,
      description: '',
      items: [{ id: String(3 - i), name: groupName, enable: true }],
    })),
    lockedGroups: ['base'],
    mutexGroups: ['geoip'],
    missingRequiredModules: ['brotli'],
    isLinux: true,
    maps: [],
  }
}
it('panelRows flatten groups in order', () => {
  const rows = panelRows(data(['base', '_custom', 'tpl-a']))
  expect(rows.map((r) => r.id)).toEqual(['3', '2', '1'])
  expect(rows[0].value).toBe('')
})
it('panel flags locked mutex missing', () => {
  const page = data(['base', 'geoip', 'brotli'])
  expect(panelRows(page)).toMatchObject([{ locked: true }, { mutex: true }, { moduleMissing: true }])
  page.isLinux = false
  expect(panelRows(page).some((r) => r.moduleMissing)).toBe(false)
})
it('checkedCount', () => {
  const rows = panelRows(data(['base', 'geoip']))
  rows[1].checked = false
  expect(checkedCount(rows)).toBe(1)
})
it('mutexOverflow', () => {
  const rows = panelRows(data(['base', 'geoip', 'other']))
  rows[2].mutex = true
  expect(mutexOverflow(rows)).toBe(false)
  expect(mutexOverflow([...rows, rows[1]])).toBe(true)
})
