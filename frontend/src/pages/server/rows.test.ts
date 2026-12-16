import { expect, it } from 'vitest'
import type { ServerRow } from './types'
import { proxyTypeLabel, listenText, serverHref, sslLines, locationTarget } from './rows'

const row: ServerRow = {
  id: 's', proxyType: 0, listen: '8080', serverName: 'a.test', enable: true,
  listenValid: true, locationCount: 0, locations: [],
}

it('proxyTypeLabel', () => {
  expect([0, 1, 2].map(proxyTypeLabel)).toEqual(['http/https', 'TCP', 'UDP'])
})

it('listenText appends default_server', () => {
  expect(listenText(row)).toBe('8080')
  expect(listenText({ ...row, def: 1 })).toBe('8080 default_server')
})

it('serverHref', () => {
  expect(serverHref(row)).toBe('http://a.test:8080')
  expect(serverHref({ ...row, ssl: 1 })).toBe('https://a.test:8080')
  expect(serverHref({ ...row, serverName: '  a.test b.test', listen: '0.0.0.0:80' })).toBe('http://a.test:80')
  for (const listen of ['80-90', '80,81', '0', '65536', '', null]) expect(serverHref({ ...row, listen })).toBeNull()
  for (const serverName of ['*.a.test', '~^a', '"><img src=x onerror=alert(1)>', '', null]) {
    expect(serverHref({ ...row, serverName })).toBeNull()
  }
})

it('sslLines', () => {
  expect(sslLines({ ...row, ssl: 0 })).toEqual([{ key: 'serverStr.ssl', yes: false }])
  expect(sslLines({ ...row, ssl: 1, rewrite: 1, http2: 2 })).toEqual([
    { key: 'serverStr.ssl', yes: true },
    { key: 'serverStr.httpToHttps', yes: true },
    { key: 'serverStr.http2', yes: true },
  ])
  expect(sslLines({ ...row, ssl: 1, http2: 1 })[2].yes).toBe(true)
  expect(sslLines({ ...row, ssl: 1, http2: 0 })[2].yes).toBe(false)
})

it('locationTarget', () => {
  const loc = { id: 'l', path: '/' }
  expect(locationTarget({ ...loc, type: 0, value: 'v' })).toBe('v')
  expect(locationTarget({ ...loc, type: 1, rootPath: '/var' })).toBe('/var')
  expect(locationTarget({ ...loc, type: 2, upstreamType: 'https', upstreamName: 'up', upstreamPath: '/x' })).toBe('https://up/x')
  expect(locationTarget({ ...loc, type: 2 })).toBe('http://')
  expect(locationTarget({ ...loc, type: 3 })).toBe('')
  expect(locationTarget({ ...loc, type: 4, returnUrl: '/y' })).toBe('/y')
  for (const type of [0, 1, 4] as const) expect(locationTarget({ ...loc, type })).toBe('')
})
