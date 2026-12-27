import { describe, expect, it } from 'vitest'
import { formatSize } from './logView'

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
