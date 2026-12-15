import { expect, it } from 'vitest'
import { hashOf, tabFromHash } from './tabs'

it('tabFromHash defaults to www', () => {
  expect(tabFromHash('')).toBe('www')
  expect(tabFromHash('#foo')).toBe('www')
  expect(tabFromHash('#www')).toBe('www')
  expect(tabFromHash('#password')).toBe('password')
})

it('hashOf round trips', () => {
  expect(hashOf('www')).toBe('#www')
  expect(hashOf('password')).toBe('#password')
  for (const tab of ['www', 'password'] as const) expect(tabFromHash(hashOf(tab))).toBe(tab)
})
