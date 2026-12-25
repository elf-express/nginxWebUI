import { expect, it } from 'vitest'
import { decodeEntities } from './htmlEntities'

it.each([
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&quot;', '"'],
  ['&#039;', "'"],
  ['&nbsp;', '\u00a0'],
  ['&amp;', '&'],
])('decodes %s', (raw, expected) => {
  expect(decodeEntities(raw)).toBe(expected)
})

it('decodes only one layer', () => {
  expect(decodeEntities('&amp;lt;')).toBe('&lt;')
  expect(decodeEntities('&amp;amp;')).toBe('&amp;')
})

it('leaves other text unchanged', () => {
  for (const text of ['&copy;', '&#39;', 'plain text', 'a  b   c']) {
    expect(decodeEntities(text)).toBe(text)
  }
})

it('decodes a mixed string', () => {
  expect(decodeEntities('a &lt;b&gt; &quot;c&quot; &#039;d&#039; &amp; e')).toBe('a <b> "c" \'d\' & e')
})
