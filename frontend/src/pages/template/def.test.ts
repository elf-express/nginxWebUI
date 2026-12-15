import { expect, it } from 'vitest'
import { allowedAfterFailure, DEF_LABELS, DEF_TAGS, DEF_TIPS, isDefTag, joinDefs, legendParts, parseDefs } from './def'

it('joinDefs orders and filters', () => {
  expect(joinDefs(['server', 'http', 'bogus'])).toBe('http,server')
  expect(joinDefs([])).toBe('')
})

it('parseDefs accepts comma semicolon and spaces', () => {
  expect(parseDefs('server; http')).toEqual(['server', 'http'])
  expect(parseDefs('a, ,b')).toEqual(['a', 'b'])
  expect(parseDefs(null)).toEqual([])
  expect(parseDefs(undefined)).toEqual([])
  expect(parseDefs('')).toEqual([])
})

it('allowedAfterFailure', () => {
  expect(allowedAfterFailure(true)).toEqual([])
  expect(allowedAfterFailure(false)).toBe('all')
})

it('tips and labels cover every tag', () => {
  expect(DEF_TAGS).toHaveLength(7)
  for (const tag of DEF_TAGS) {
    expect(DEF_TIPS[tag]).toMatch(/^templateStr\.def\w+Tip$/)
    expect(DEF_LABELS[tag]).toMatch(/^templateStr\.def\w+Label$/)
  }
  expect(DEF_TIPS.server1).toBe('templateStr.defServerTcpTip')
  expect(DEF_LABELS.server2).toBe('templateStr.defServer2Label')
  expect(isDefTag('stream')).toBe(true)
  expect(isDefTag('Stream')).toBe(false)
})

it('legendParts keeps bold segments as data', () => {
  expect(legendParts('Why? · <b>http server</b> = site · <b><i>x</i></b>.')).toEqual([
    { text: 'Why? · ', bold: false },
    { text: 'http server', bold: true },
    { text: ' = site · ', bold: false },
    { text: '<i>x</i>', bold: true },
    { text: '.', bold: false },
  ])
  expect(legendParts('plain')).toEqual([{ text: 'plain', bold: false }])
})
