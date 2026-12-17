import { it, expect } from 'vitest'
import { replaceAtLine, applyAiDetail } from './aiFix'

const detail = { main: true, file: 'site', line: 1, original: '80', replacement: '81', writtenBack: false }
const doc = () => ({ main: 'listen 80;', subs: [{ name: 'site', conf: 'listen 80;' }] })
it('replaces occurrence nearest line', () => {
  const far = 'listen 80;\nx;\ny;\nz;\nw;\nlisten 80;\n'
  for (const [source, line, expected] of [
    ['a;\nlisten 80;\nb;\nlisten 80;\n', 4, 'a;\nlisten 80;\nb;\nlisten 81;\n'],
    ['listen 80;\n', 9, 'listen 81;\n'],
    ['nothing\n', 1, 'nothing\n'],
    [far, 7, 'listen 80;\nx;\ny;\nz;\nw;\nlisten 81;\n'],
    [far, 2, 'listen 81;\nx;\ny;\nz;\nw;\nlisten 80;\n'],
  ] as const) expect(replaceAtLine(source, 'listen 80;', 'listen 81;', line)).toBe(expected)
})
it('no original returns text', () => expect(replaceAtLine('abc', '', 'x', 1)).toBe('abc'))
it('not found returns text', () => expect(replaceAtLine('abc', 'd', 'x', 1)).toBe('abc'))
it('applies to main', () => {
  const state = doc()
  expect(applyAiDetail(state, detail)).toBe(true)
  expect(state.main).toBe('listen 81;')
})
it('applies to named sub file', () => {
  const state = doc()
  expect(applyAiDetail(state, { ...detail, main: false })).toBe(true)
  expect(state.subs[0].conf).toBe('listen 81;')
  expect(state.main).toBe('listen 80;')
})
it('applies to collapsed sub file', () => {
  const state = doc()
  const before = state.subs[0]
  expect(applyAiDetail(state, { ...detail, main: false })).toBe(true)
  expect(state.subs[0]).not.toBe(before)
  expect(state.subs[0].conf).toBe('listen 81;')
})
