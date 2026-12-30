import { describe, expect, it } from 'vitest'
import { levelTone, parseAccessLine, parseErrorLine, statusTone } from './logParse'

describe('parseErrorLine', () => {
  it('splits an error line into time, level, process and message', () => {
    const line = '2026/12/27 10:52:16 [error] 31#31: invalid PID number "" in "/run/nginx/nginx.pid"'

    const result = parseErrorLine(line)

    expect(result).toEqual({
      time: '2026/12/27 10:52:16',
      level: 'error',
      process: '31#31',
      message: 'invalid PID number "" in "/run/nginx/nginx.pid"',
    })
  })

  it.each([
    ['colons inside the message', '*12 open() "/a: b" failed (2: No such file)'],
    ['an empty message', ''],
  ])('keeps everything after the first colon-space in the message: %s', (_name, message) => {
    const result = parseErrorLine(`2026/12/27 10:52:16 [error] 31#31: ${message}`)

    expect(result?.message).toBe(message)
  })

  it('unknown level still splits', () => {
    const result = parseErrorLine('2026/12/27 10:52:16 [trace] 31#31: something happened')

    expect(result?.level).toBe('trace')
    expect(levelTone('trace')).toBe('other')
  })

  // The first column names the case, so a failure does not print 100,000 characters.
  it.each([
    ['a continuation line', 'lua entry thread aborted: runtime error'],
    ['an empty string', ''],
    ['a time without pid#tid', '2026/12/27 10:52:16'],
    ['an access.log line', '192.168.1.5 - - [27/Dec/2026:10:52:16 +0800] "GET / HTTP/1.1" 200 612 "-" "curl/8.7.1"'],
    ['a JSON line', '{"time":"2026-12-27T10:52:16+08:00","status":200,"request":"GET / HTTP/1.1"}'],
    ['100,000 characters of noise', 'a'.repeat(100_000)],
  ])('returns null for lines that do not match: %s', (_name, line) => {
    expect(parseErrorLine(line)).toBeNull()
  })
})

describe('levelTone', () => {
  it.each([
    ['debug', 'debug'],
    ['info', 'info'],
    ['notice', 'notice'],
    ['warn', 'warn'],
    ['error', 'error'],
    ['crit', 'error'],
    ['alert', 'error'],
    ['emerg', 'error'],
    ['CRIT', 'error'],
  ])('levelTone maps the eight nginx levels: %s -> %s', (level, tone) => {
    expect(levelTone(level)).toBe(tone)
  })
})

describe('parseAccessLine', () => {
  const PREFIX = '192.168.25.23 - - [27/Dec/2026:16:07:56 +0800]'
  const COMBINED = `${PREFIX} "GET / HTTP/1.1" 200 612 "-" "curl/8.7.1"`

  it('splits the built-in format with host', () => {
    const line =
      '192.168.25.23 - - [27/Dec/2026:16:07:56 +0800] "POST /register HTTP/1.1" 404 18 "-" "claude-code/2.1.358" "-" "-" "-" "-" "mcp.8591.cc.cd"'

    const result = parseAccessLine(line)

    expect(result).toEqual({
      time: '27/Dec/2026:16:07:56 +0800',
      ip: '192.168.25.23',
      method: 'POST',
      path: '/register',
      status: '404',
      size: '18',
      referer: '-',
      userAgent: 'claude-code/2.1.358',
      host: 'mcp.8591.cc.cd',
      country: '-',
    })
  })

  it.each([
    ['no trailing field', '', ''],
    ['four trailing fields', ' "TW" "Taiwan" "Taipei" "-"', 'TW'],
  ])('host is a dash for combined and for four trailing fields: %s', (_name, trailing, country) => {
    const result = parseAccessLine(COMBINED + trailing)

    expect(result).toEqual({
      time: '27/Dec/2026:16:07:56 +0800',
      ip: '192.168.25.23',
      method: 'GET',
      path: '/',
      status: '200',
      size: '612',
      referer: '-',
      userAgent: 'curl/8.7.1',
      host: '\u2014',
      country,
    })
  })

  it('accessLineCarriesCountryCode', () => {
    expect(parseAccessLine(`${COMBINED} "TW" "-" "-" "-" "a.test"`)?.country).toBe('TW')
  })

  it('accessLineWithoutGeoHasEmptyCountry', () => {
    expect(parseAccessLine(COMBINED)?.country).toBe('')
  })

  it.each([
    ['one', ' "203.0.113.9"'],
    ['two', ' "-" "-"'],
    ['three', ' "-" "-" "-"'],
    ['six', ' "-" "-" "-" "-" "example.com" "-"'],
  ])('other trailing field counts are not recognised: %s', (_name, trailing) => {
    expect(parseAccessLine(COMBINED + trailing)).toBeNull()
  })

  it.each([
    ['a dash', '-', '\u2014', '-'],
    ['an empty request', '', '\u2014', ''],
    ['a method with only a protocol', 'GET HTTP/1.1', '\u2014', 'GET HTTP/1.1'],
    ['no protocol', 'GET /x', 'GET', '/x'],
    ['a space inside the path', 'GET /a b HTTP/1.1', 'GET', '/a b'],
  ])('request with one segment: %s', (_name, request, method, path) => {
    const result = parseAccessLine(`${PREFIX} "${request}" 400 0 "-" "-"`)

    expect(result).toMatchObject({ method, path, status: '400' })
  })

  it('escaped quotes stay inside the field', () => {
    const line = String.raw`${PREFIX} "GET / HTTP/1.1" 200 612 "-" "Mozilla \"x\" y" "-" "-" "-" "-" "example.com"`

    const result = parseAccessLine(line)

    expect(result?.userAgent).toBe(String.raw`Mozilla \"x\" y`)
    expect(result?.host).toBe('example.com')
  })

  it('an escaped backslash does not hide the closing quote', () => {
    const result = parseAccessLine(String.raw`${PREFIX} "GET / HTTP/1.1" 200 612 "a\\" "curl/8.7.1"`)

    expect(result).toMatchObject({ referer: String.raw`a\\`, userAgent: 'curl/8.7.1' })
  })

  it('ipv6 address and dash size', () => {
    const result = parseAccessLine('2001:db8::1 - - [27/Dec/2026:16:07:56 +0800] "GET / HTTP/1.1" 304 - "-" "-"')

    expect(result).toMatchObject({ ip: '2001:db8::1', status: '304', size: '-' })
  })

  it.each([
    ['with a space', 'john doe'],
    ['with a space and a bracket', 'john [x'],
  ])('accepts a logged-in user name: %s', (_name, user) => {
    const result = parseAccessLine(COMBINED.replace(' - - [', ` - ${user} [`))

    expect(result).toMatchObject({ ip: '192.168.25.23', time: '27/Dec/2026:16:07:56 +0800' })
  })

  // The first column names the case, so a failure does not print 100,000 characters.
  it.each([
    ['a status that is not a number', `${PREFIX} "GET / HTTP/1.1" abc 612 "-" "curl/8.7.1"`],
    ['a status with four digits', `${PREFIX} "GET / HTTP/1.1" 2000 612 "-" "curl/8.7.1"`],
    ['a size that is not a number', `${PREFIX} "GET / HTTP/1.1" 200 6x2 "-" "curl/8.7.1"`],
    ['a stream access_log line', '10.0.0.1 [27/Dec/2026:16:07:56 +0800] TCP 200 0 0 0.001'],
    ['a JSON line', '{"time":"2026-12-27T10:52:16+08:00","status":200,"request":"GET / HTTP/1.1"}'],
    ['an error.log line', '2026/12/27 10:52:16 [error] 31#31: invalid PID number "" in "/run/nginx/nginx.pid"'],
    ['an empty string', ''],
    ['a missing closing quote', COMBINED.slice(0, -1)],
    ['a closing quote that is escaped', `${COMBINED.slice(0, -1)}\\"`],
    ['text after the last field', `${COMBINED} 0.001`],
    ['a trailing space', `${COMBINED} `],
    ['100,000 quotes', '"'.repeat(100_000)],
    ['100,000 quotes after a valid start', `${COMBINED} ${'"'.repeat(100_000)}`],
    ['50,000 empty trailing fields', COMBINED + ' ""'.repeat(50_000)],
  ])('returns null for lines that do not match: %s', (_name, line) => {
    expect(parseAccessLine(line)).toBeNull()
  })
})

describe('statusTone', () => {
  it.each([
    ['200', '2xx'],
    ['301', '3xx'],
    ['404', '4xx'],
    ['502', '5xx'],
    ['100', 'other'],
    ['600', 'other'],
    ['abc', 'other'],
  ])('statusTone groups by first digit: %s -> %s', (status, tone) => {
    expect(statusTone(status)).toBe(tone)
  })
})
