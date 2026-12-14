import { expect, it } from 'vitest'
import { diffLines } from './diff'

it('diffLines matches stringAsLines', () => {
  expect(diffLines('a\r\nb')).toEqual(['a', 'b'])
  expect(diffLines('a\rb')).toEqual(['a', 'b'])
  expect(diffLines('a\nb\rc')).toEqual(['a', 'b\rc'])
  expect(diffLines('a\r\n')).toEqual(['a', ''])
  expect(diffLines('a\n\nb')).toEqual(['a', '', 'b'])
  expect(diffLines('')).toEqual([''])
})
