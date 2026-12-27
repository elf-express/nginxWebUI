import { expect, it } from 'vitest'
import type { UpstreamServerRow } from './api'
import {
  formProxyType, formatServerAddress, formatServerParams, monitorLabelKey, parseBatch, proxyTypeLabel, serverFormOf, tacticsLabelKey,
  newServerRow, toServerJson, validateUpstreamForm, TACTICS,
} from './servers'

function server(extra: Partial<UpstreamServerRow> = {}): UpstreamServerRow {
  return { server: '10.0.0.1', port: 80, weight: null, failTimeout: null, maxFails: null, maxConns: null, status: 'none', param: null, monitorStatus: 1, ...extra }
}

it('formatServerAddress wraps ipv6', () => {
  expect(formatServerAddress(server({ server: '::1', port: 80 }))).toBe('[::1]:80')
  expect(formatServerAddress(server())).toBe('10.0.0.1:80')
})

it('formatServerParams skips null and none', () => {
  const text = formatServerParams(server({ weight: 2, failTimeout: null, maxFails: 3, maxConns: null, status: 'none', param: '' }))
  expect(text).toBe('weight=2 max_fails=3')
  const full = formatServerParams(server({ weight: 2, failTimeout: 10, maxFails: 3, maxConns: 5, status: 'backup', param: 'slow_start=1s' }))
  expect(full).toBe('weight=2 fail_timeout=10s max_fails=3 max_conns=5 backup slow_start=1s')
  expect(formatServerParams(server({ status: 'backup', param: 'slow_start=1s' }))).toMatch(/backup slow_start=1s$/)
  expect(formatServerParams(server())).toBe('')
})

it('formatServerParams treats missing keys like null', () => {
  const bare = { server: '10.0.0.1', port: 80, monitorStatus: 1 } as unknown as UpstreamServerRow
  const text = formatServerParams(bare)
  expect(text).toBe('')
  expect(formatServerParams({ ...bare, weight: 1 })).not.toMatch(/undefined|null/)
  expect(formatServerAddress({ server: '::1' } as unknown as UpstreamServerRow)).not.toContain('undefined')
})

it('tacticsLabelKey maps all seven', () => {
  expect(TACTICS.map(([value]) => value)).toEqual(['', 'sticky', 'ip_hash', 'least_conn', 'least_time', 'fair', 'url_hash'])
  expect(TACTICS.map(([value]) => tacticsLabelKey(value))).toEqual([
    'upstreamStr.default', 'upstreamStr.sticky', 'upstreamStr.ipHash', 'upstreamStr.leastConn',
    'upstreamStr.leastTime', 'upstreamStr.fair', 'upstreamStr.urlHash',
  ])
  expect(tacticsLabelKey(null)).toBe('upstreamStr.default')
})

it('proxyTypeLabel and monitorLabelKey', () => {
  expect(proxyTypeLabel(0)).toBe('http/https')
  expect(proxyTypeLabel(1)).toBe('TCP/UDP')
  expect(monitorLabelKey(-1)).toBe('upstreamStr.gray')
  expect(monitorLabelKey(1)).toBe('upstreamStr.green')
  expect(monitorLabelKey(0)).toBe('upstreamStr.red')
})

it('formProxyType keeps valid types, treats empty as http and leaves the rest unset', () => {
  expect(formProxyType(0)).toBe(0)
  expect(formProxyType(1)).toBe(1)
  expect(formProxyType(null)).toBe(0)
  expect(formProxyType(undefined)).toBe(0)
  for (const invalid of [2, -1]) expect(formProxyType(invalid), String(invalid)).toBeUndefined()
})

it('parseBatch trims and skips empty segments', () => {
  const rows = parseBatch(' 10.0.0.2:81 ,, 10.0.0.3:82 ,')
  expect(rows).toHaveLength(2)
  expect(rows.map(r => [r.server, r.port])).toEqual([['10.0.0.2', '81'], ['10.0.0.3', '82']])
  expect(rows.every(r => r.enable && r.param === '' && r.status === 'none')).toBe(true)
  const lone = parseBatch('10.0.0.4')
  expect(lone).toHaveLength(1)
  expect(lone[0]).toMatchObject({ server: '10.0.0.4', port: '' })
  expect(parseBatch('  ')).toEqual([])
})

it('validateUpstreamForm', () => {
  const ok = { ...newServerRow(), server: '10.0.0.1', port: '80' }
  expect(validateUpstreamForm('', [ok])).toBe('upstreamStr.noName')
  expect(validateUpstreamForm('u', [ok, { ...ok, port: ' ' }])).toBe('upstreamStr.noFill')
  expect(validateUpstreamForm('u', [{ ...ok, server: '' }])).toBe('upstreamStr.noFill')
  expect(validateUpstreamForm('u', [])).toBeNull()
  expect(validateUpstreamForm('u', [ok])).toBeNull()
})

it('validateUpstreamForm rejects a non-numeric or out-of-range port (E-581)', () => {
  const ok = { ...newServerRow(), server: '10.0.0.1', port: '80' }
  for (const port of ['80abc', '0', '65536', '80.5']) {
    expect(validateUpstreamForm('u', [{ ...ok, port }]), port).toBe('upstreamStr.invalidPort')
  }
  expect(validateUpstreamForm('u', [{ ...ok, port: '80' }])).toBeNull()
  expect(validateUpstreamForm('u', [{ ...ok, port: ' 80 ' }])).toBeNull()
  expect(validateUpstreamForm('u', [{ ...ok, port: '' }])).toBe('upstreamStr.noFill')
  expect(validateUpstreamForm('a', parseBatch('1.1.1.1:80abc'))).toBe('upstreamStr.invalidPort')
})

it('toServerJson legacy shape', () => {
  const rows = [
    { ...newServerRow(), server: 'a', port: '1', weight: '2', maxFails: '3', maxConns: '4', failTimeout: '5', status: 'down' as const, param: 'x' },
    { ...newServerRow(), enable: false, server: 'b', port: '2' },
  ]
  expect(JSON.parse(toServerJson(rows))).toEqual([
    { enable: 1, server: 'a', port: '1', weight: '2', maxFails: '3', maxConns: '4', failTimeout: '5', status: 'down', param: 'x' },
    { enable: 0, server: 'b', port: '2', weight: '', maxFails: '', maxConns: '', failTimeout: '', status: 'none', param: '' },
  ])
})

it('serverFormOf maps null to defaults', () => {
  const form = serverFormOf({ ...server({ weight: 3 }), enable: null })
  expect(form).toMatchObject({ enable: true, server: '10.0.0.1', port: '80', weight: '3', maxFails: '', failTimeout: '', param: '', status: 'none' })
  expect(serverFormOf({ ...server(), enable: 0 }).enable).toBe(false)
  const bare = serverFormOf({ server: 'x', enable: 1 } as never)
  expect(bare).toMatchObject({ port: '', weight: '', param: '', status: 'none' })
})
