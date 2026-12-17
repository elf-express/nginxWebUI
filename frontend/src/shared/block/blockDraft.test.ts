import { expect, it } from 'vitest'
import {
  CONTEXTS_BY_KIND, CONTEXT_LABELS, bodyToSend, fullHeader, headerField, lineNumbers, offsetOf, renderBlock,
} from './blockDraft'

it('fullHeader and headerField round trip', () => {
  expect(fullHeader('upstream', 'a')).toBe('upstream a')
  expect(headerField('upstream', 'upstream a')).toBe('a')
  expect(headerField('upstream', 'upstream   a')).toBe('a')
  expect(fullHeader('stream', 'map $a $b')).toBe('map $a $b')
  expect(headerField('stream', 'upstream x')).toBe('upstream x')
})

it('exposes contexts per kind', () => {
  expect(CONTEXTS_BY_KIND.upstream).toEqual(['http-upstream', 'stream-upstream'])
  expect(CONTEXTS_BY_KIND.stream).toEqual(['stream-child'])
  expect(CONTEXT_LABELS).toEqual({ 'http-upstream': 'HTTP', 'stream-upstream': 'TCP/UDP', 'stream-child': 'Stream' })
})

it('renderBlock appends newline only when missing', () => {
  expect(renderBlock('upstream a', '\n  server 1;')).toBe('upstream a {\n  server 1;\n}')
  expect(renderBlock('upstream a', '\n  server 1;\n')).toBe('upstream a {\n  server 1;\n}')
})

it('lineNumbers counts lines', () => {
  expect(lineNumbers('a\nb\nc')).toBe('1\n2\n3')
  expect(lineNumbers('')).toBe('1')
})

it('offsetOf matches legacy algorithm', () => {
  expect(offsetOf('ab\ncd\nef', 3, 2)).toBe(7)
  expect(offsetOf('ab\ncd\nef', 1, 1)).toBe(0)
  expect(offsetOf('ab\ncd\nef', 2)).toBe(3)
  expect(offsetOf('ab\ncd\nef', 0, 0)).toBe(0)
})

it('bodyToSend keeps original when unchanged', () => {
  expect(bodyToSend('a\nb', 'a\r\nb', 'a\nb')).toBe('a\r\nb')
  expect(bodyToSend('a\nc', 'a\r\nb', 'a\nb')).toBe('a\nc')
})

it('http kind has only http-map context', () => {
  expect(CONTEXTS_BY_KIND.http).toEqual(['http-map'])
})

it('http header passes through', () => {
  expect(fullHeader('http', 'map $a $b')).toBe('map $a $b')
  expect(headerField('http', 'map $a $b')).toBe('map $a $b')
})
