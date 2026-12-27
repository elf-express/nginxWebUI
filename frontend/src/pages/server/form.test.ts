import { expect, it } from 'vitest'
import { EMPTY_OPTIONS } from './types'
import {
  formFromDetail, joinListen, newServerForm, splitListen, toServerJson, validateServerForm,
} from './form'

const listens = [
  ['[::1]:8443', '::1', '8443'],
  ['0.0.0.0:80-90', '0.0.0.0', '80-90'],
  ['80', '', '80'],
  ['1.2.3.4:8080', '1.2.3.4', '8080'],
] as const

it('splitListen', () => {
  for (const [value, ip, port] of listens) expect(splitListen(value)).toEqual({ ip, port })
  for (const value of [null, undefined, '']) expect(splitListen(value)).toEqual({ ip: '', port: '' })
})

it('joinListen', () => {
  for (const [value, ip, port] of listens) expect(joinListen(ip, port)).toBe(value)
  expect(joinListen('', '80 ')).toBe('80')
  expect(joinListen(' 1.2.3.4 ', '80')).toBe('1.2.3.4:80')
})

it('listen roundtrip', () => {
  for (const [value] of listens) {
    const { ip, port } = splitListen(value)
    expect(joinListen(ip, port)).toBe(value)
  }
})

it('newServerForm defaults', () => {
  const upstreamTcpList = [{ id: 'a', name: 'first' }, { id: 'b', name: 'second' }]
  expect(newServerForm({ ...EMPTY_OPTIONS, upstreamTcpList })).toStrictEqual({
    id: '', proxyType: 0, ip: '', port: '', def: 0, proxyProtocol: 0, ipv6: 0,
    serverName: '', passwordId: '', proxyUpstreamId: 'a', ssl: 0, pem: '', key: '',
    http2: 2, tls: ['TLSv1.2', 'TLSv1.3'], rewrite: 1, rewriteIp: '', rewritePort: '80', paramJson: '[]',
  })
  expect(newServerForm(EMPTY_OPTIONS).proxyUpstreamId).toBe('')
})

it('formFromDetail fills missing keys', () => {
  for (const fields of [{}, { rewrite: null, http2: null }]) {
    const server = { id: 'x', protocols: 'TLSv1 TLSv1.1 TLSv1.2', ...fields }
    expect(formFromDetail({ server }, 'edit')).toStrictEqual({
      ...newServerForm(EMPTY_OPTIONS), id: 'x', tls: ['TLSv1.2'], rewritePort: '',
    })
  }
})

it('clone clears id', () => {
  const server = { id: 'x', listen: '80', rewrite: 0, http2: 0, proxyType: 2, proxyUpstreamId: 'tcp' }
  const detail = { server, paramJson: '[{"id":"p","name":"foo","value":"bar"}]' }
  const edit = formFromDetail(detail, 'edit')
  expect(edit).toMatchObject({
    id: 'x', port: '80', rewrite: 0, http2: 0, proxyType: 2, proxyUpstreamId: 'tcp', tls: [],
    paramJson: '[{"name":"foo","value":"bar","position":0}]',
  })
  expect(formFromDetail(detail, 'clone')).toStrictEqual({ ...edit, id: '' })
})

it('toServerJson fields', () => {
  const server = {
    id: 'x', proxyType: 0, proxyUpstreamId: 'a', listen: '[::1]:8443', proxyProtocol: 1,
    def: 1, ipv6: 1, serverName: 'a.test', ssl: 1, pem: '/pem', key: '/key', rewrite: 1,
    rewriteListen: '[::1]:80', http2: 1, passwordId: 'pass', protocols: 'TLSv1.2 TLSv1.3',
  }
  const form = formFromDetail({ server: { ...server, protocols: 'TLSv1.3 TLSv1.2 TLSv1.3' } }, 'edit')
  expect(form).toMatchObject({ ip: '::1', port: '8443', rewriteIp: '::1', rewritePort: '80' })
  expect(JSON.parse(toServerJson(form))).toStrictEqual(server)
})

it('toServerJson omits rewriteListen when rewrite off', () => {
  expect(JSON.parse(toServerJson({ ...newServerForm(EMPTY_OPTIONS), rewrite: 0 }))).not.toHaveProperty('rewriteListen')
})

it('validateServerForm order', () => {
  const form = newServerForm(EMPTY_OPTIONS)
  form.proxyType = 1
  form.port = ' '
  expect(validateServerForm(form)).toBe('serverStr.noPort')
  form.port = 'abc'
  expect(validateServerForm(form)).toBe('serverStr.noTcpUpstream')
  form.proxyType = 0
  expect(validateServerForm(form)).toBe('serverStr.listenInvalid')
  form.port = '443'
  form.ssl = 1
  form.rewritePort = 'abc'
  expect(validateServerForm(form)).toBe('serverStr.listenInvalid')
  expect(validateServerForm({ ...form, rewritePort: '' })).toBeNull()
  expect(validateServerForm({ ...form, ssl: 0 })).toBeNull()
  expect(validateServerForm({ ...form, rewrite: 0 })).toBeNull()
})

it('hidden rewrite port does not block tcp', () => {
  const form = newServerForm(EMPTY_OPTIONS)
  form.port = '443'
  form.proxyType = 1
  form.proxyUpstreamId = 'tcp'
  form.ssl = 1
  form.rewritePort = 'abc'
  expect(validateServerForm(form)).toBeNull()
  expect(JSON.parse(toServerJson(form))).toMatchObject({ rewrite: 1, rewriteListen: 'abc' })
})

it('empty redirect port never sends a dangling colon', () => {
  const form = { ...newServerForm(EMPTY_OPTIONS), port: '443', ssl: 1 as const, rewriteIp: '::1', rewritePort: ' ' }
  expect(validateServerForm(form)).toBeNull()
  expect(JSON.parse(toServerJson(form)).rewriteListen).toBe('')
})

it('preserves the order of supported TLS protocols when editing or cloning', () => {
  const server = { id: 'x', protocols: 'TLSv1.3 TLSv1.2' }
  for (const mode of ['edit', 'clone'] as const) {
    expect(JSON.parse(toServerJson(formFromDetail({ server }, mode))).protocols).toBe(server.protocols)
  }
})

const redirectForm = { ...newServerForm(EMPTY_OPTIONS), port: '443', ssl: 1, rewrite: 1 } as const

it('returns rewriteListenInvalid for a list or a descending range', () => {
  for (const rewritePort of ['80,81', '90-80']) {
    expect(validateServerForm({ ...redirectForm, rewritePort }), rewritePort).toBe('serverStr.rewriteListenInvalid')
  }
  expect(validateServerForm({ ...redirectForm, rewritePort: '80-90' })).toBeNull()
})

it('returns rewriteListenInvalid for unix with ipv6', () => {
  const form = { ...redirectForm, rewriteIp: 'unix', rewritePort: '80' }
  expect(validateServerForm({ ...form, ipv6: 1 })).toBe('serverStr.rewriteListenInvalid')
  expect(validateServerForm({ ...form, ipv6: 0 })).toBeNull()
})

it('keeps listenInvalid for a bad format', () => {
  expect(validateServerForm({ ...redirectForm, rewritePort: 'abc' })).toBe('serverStr.listenInvalid')
})

it('skips the check when rewrite is off', () => {
  const form = { ...redirectForm, rewritePort: '80,81', rewrite: 0 } as const
  expect(validateServerForm(form)).toBeNull()
  expect(JSON.parse(toServerJson(form))).not.toHaveProperty('rewriteListen')
})

it('main listen still accepts lists and descending ranges', () => {
  for (const port of ['80,81', '90-80']) {
    expect(validateServerForm({ ...redirectForm, port, rewritePort: '80' }), port).toBeNull()
  }
})
