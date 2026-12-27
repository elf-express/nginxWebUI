import { expect, it } from 'vitest'
import { isGeneratableRewriteListen, isValidListen, portPart } from './listen'

it('isValidListen matches backend cases', () => {
  for (const value of ['80', '80-90', '90-80', '80,81', '1.2.3.4:80', '[::1]:8443', '1', '65535', '0.0.0.0:80-90']) {
    expect(isValidListen(value), value).toBe(true)
  }
  for (const value of [null, undefined, '', 'abc', '80 ', ' 80', '-1', '0', '65536', '0-10', '+80', '80,', '80,,',
    ',80', '80-', '80-90-100', '127.0.0.1', 'unix:/tmp/a.sock', '80:', ':', '99999999999', '000080', '80-65536']) {
    expect(isValidListen(value), String(value)).toBe(false)
  }
})

it('rejectsNonAsciiDigits', () => {
  for (const value of ['８０', '٨٠', '1.2.3.4:８０']) expect(isValidListen(value)).toBe(false)
})

it('portPart', () => {
  expect(portPart('0.0.0.0:80')).toBe('80')
  expect(portPart('[::1]:8443')).toBe('8443')
  expect(portPart('80')).toBe('80')
})

it.each(['80', '80-90', '80-80', '127.0.0.1:80', '[::1]:80-90'])('accepts a single port or an ascending range: %s', (value) => {
  expect(isGeneratableRewriteListen(value, false)).toBe(true)
  expect(isGeneratableRewriteListen(value, true)).toBe(true)
})

it.each(['80,81', '90-80', '80-90,100', '127.0.0.1:80,81', '[::1]:90-80'])('rejects lists and descending ranges: %s', (value) => {
  expect(isGeneratableRewriteListen(value, false)).toBe(false)
  expect(isGeneratableRewriteListen(value, true)).toBe(false)
})

it('unix prefix is valid only without ipv6', () => {
  for (const value of ['unix:80', 'UNIX:80']) {
    expect(isGeneratableRewriteListen(value, false), value).toBe(true)
    expect(isGeneratableRewriteListen(value, true), value).toBe(false)
  }
  // 產生端對沒開 IPv6 的 unix: 一律接受，不看埠段。
  expect(isGeneratableRewriteListen('unix:80,81', false)).toBe(true)
})
