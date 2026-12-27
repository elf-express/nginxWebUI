import { describe, expect, it } from 'vitest'
import { levelTone, parseErrorLine } from './logParse'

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
