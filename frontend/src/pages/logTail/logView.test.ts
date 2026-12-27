import { describe, expect, it } from 'vitest'
import { formatSize, layoutFor } from './logView'

describe('formatSize', () => {
  it.each([
    ['18', '18 B'],
    ['0', '0 B'],
    ['-', '-'],
    ['', ''],
  ])('formatSize adds the unit to numbers only: "%s" -> "%s"', (size, shown) => {
    expect(formatSize(size, 'B')).toBe(shown)
  })
})

describe('layoutFor', () => {
  it.each([
    ['access', 900, 'table'],
    ['access', 899, 'cards'],
    ['error', 700, 'table'],
    ['error', 699, 'cards'],
  ] as const)('layoutFor switches at 900 for access and 700 for error: %s %i -> %s', (role, width, layout) => {
    expect(layoutFor(role, width)).toBe(layout)
  })
})
