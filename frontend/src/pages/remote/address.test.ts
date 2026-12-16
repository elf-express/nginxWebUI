import { expect, it } from 'vitest'
import { NO_GROUP_VALUE } from '../../shared/tree'
import { checkServerForm, isValidHost, isValidPort } from './address'
import type { ServerForm } from './types'

it.each(['127.0.0.1', '10.0.0.9', '0.0.0.0', '255.255.255.255', '::1', '[::1]', '2001:db8::1',
  'localhost', 'node-2.example.com', 'a1', 'a'.repeat(63)])('accepts %s', host => {
  expect(isValidHost(host)).toBe(true)
})

it.each(['01.2.3.4', '1.2.3.010', '256.1.1.1', '999.1.1.1', '123', '[::1', '::1]', '[[::1]]',
  'fe80::1%eth0', '[fe80::1%25eth0]', '::ffff:1.2.3.4', '::ffff:0102:0304', '1:::2', 'a'.repeat(64),
  '-a.example.com', 'a-.example.com', 'a..b', ('a'.repeat(63) + '.').repeat(3) + 'b'.repeat(62),
  'example.com.', '<img src=x onerror=alert(1)>', '1.2.3.4 5', 'a b', 'a\tb', 'a\nb', 'a/b', 'a\\b',
  'user@host', 'a?b', 'a#b', 'a%b', 'a"b', "a'b"])('rejects %s', host => {
  expect(isValidHost(host)).toBe(false)
})

it('trimsAsciiSpaceOnly', () => {
  expect(isValidHost(' 127.0.0.1 ')).toBe(true)
  expect(isValidHost('127.0.0.1　')).toBe(false)
  expect(isValidPort(' 80 ')).toBe(true)
  expect(isValidPort('80　')).toBe(false)
})

it('checks port range', () => {
  for (const port of ['1', '65535']) expect(isValidPort(port)).toBe(true)
  for (const port of ['0', '-1', '65536', 'abc', '1.5', '']) expect(isValidPort(port)).toBe(false)
})

it('checkServerForm order', () => {
  const form: ServerForm = { id: '', descr: '', protocol: 'http', ip: 'a b', port: '70000',
    name: 'user', pass: ' ', parentId: NO_GROUP_VALUE }
  expect(checkServerForm(form, false)).toBe('remoteStr.notFill')
  form.pass = 'pw'
  expect(checkServerForm(form, false)).toBe('remoteStr.ipInvalid')
  form.ip = 'localhost'
  expect(checkServerForm(form, false)).toBe('remoteStr.portInvalid')
  form.port = '80'
  expect(checkServerForm(form, true)).toBe('remoteStr.notFill')
  expect(checkServerForm(form, false)).toBeNull()
})

it.each([
  ['ip', '\u3000', 'remoteStr.ipInvalid'],
  ['port', '\u3000', 'remoteStr.portInvalid'],
  ['ip', ' ', 'remoteStr.notFill'],
  ['port', ' ', 'remoteStr.notFill'],
])('checkServerForm validates %s value %j', (field, value, expected) => {
  const form: ServerForm = { id: '', descr: '', protocol: 'http', ip: 'localhost', port: '80',
    name: 'user', pass: 'pw', parentId: NO_GROUP_VALUE, [field]: value }
  expect(checkServerForm(form, false)).toBe(expected)
})
