export interface ErrorLine {
  time: string
  level: string
  process: string
  message: string
}

export type LevelTone = 'debug' | 'info' | 'notice' | 'warn' | 'error' | 'other'

// Anchored, with no two repeats that can match the same text, so a long noisy line fails fast.
const ERROR_LINE = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}) \[(\w+)\] (\d+#\d+): (.*)$/s

/** Splits one nginx error.log line; returns null when the line has another shape. */
export function parseErrorLine(line: string): ErrorLine | null {
  const match = ERROR_LINE.exec(line)
  if (!match) return null
  const [, time, level, process, message] = match
  return { time, level, process, message }
}

/** Maps an nginx log level, in any letter case, to the tone used to show it. */
export function levelTone(level: string): LevelTone {
  const name = level.toLowerCase()
  switch (name) {
    case 'debug':
    case 'info':
    case 'notice':
    case 'warn':
    case 'error':
      return name
    case 'crit':
    case 'alert':
    case 'emerg':
      return 'error'
    default:
      return 'other'
  }
}

export interface AccessLine {
  time: string
  ip: string
  method: string
  path: string
  status: string
  size: string
  referer: string
  userAgent: string
  host: string
  /** The GeoIP country code, as written; empty when the line has no GeoIP fields. */
  country: string
}

export type StatusTone = '2xx' | '3xx' | '4xx' | '5xx' | 'other'

const MISSING = '\u2014'
const MAX_TRAILING_FIELDS = 5
const STATUS_AND_SIZE = /^ (\d{3}) (\d+|-) $/

/** Index of the quote that closes the field opened at `open`, or -1; a backslash escapes the next character. */
function closingQuote(line: string, open: number): number {
  for (let i = open + 1; i < line.length; i++) {
    if (line[i] === '\\') i++
    else if (line[i] === '"') return i
  }
  return -1
}

/** Splits the request into method and path; a request without both keeps its whole text as the path. */
function splitRequest(request: string): { method: string; path: string } {
  const lastSpace = request.lastIndexOf(' ')
  const hasProtocol = lastSpace !== -1 && request.startsWith('HTTP/', lastSpace + 1)
  const target = hasProtocol ? request.slice(0, lastSpace) : request
  const space = target.indexOf(' ')
  if (space < 1 || space === target.length - 1) return { method: MISSING, path: request }
  return { method: target.slice(0, space), path: target.slice(space + 1) }
}

/**
 * Splits one nginx access.log line: the combined format, optionally followed by four GeoIP fields,
 * or by those four and the host. Returns null when the line has another shape.
 * Quoted fields keep their escapes. No scan backtracks, so a long noisy line fails fast.
 */
export function parseAccessLine(line: string): AccessLine | null {
  // IP - user [time] "
  const ipEnd = line.indexOf(' - ')
  const timeEnd = line.indexOf('] "')
  // Searched backwards from the end of the time, because a user name may itself contain " [".
  const timeStart = line.lastIndexOf(' [', timeEnd) + 2
  const userStart = ipEnd + 3
  if (ipEnd < 1 || timeEnd === -1 || timeStart < userStart + 3 || timeStart >= timeEnd) return null
  const ip = line.slice(0, ipEnd)
  if (ip.includes(' ')) return null

  // "request" status size "
  const requestStart = timeEnd + 2
  const requestEnd = closingQuote(line, requestStart)
  if (requestEnd === -1) return null
  const refererStart = line.indexOf('"', requestEnd + 1)
  if (refererStart === -1) return null
  const numbers = STATUS_AND_SIZE.exec(line.slice(requestEnd + 1, refererStart))
  if (!numbers) return null

  // "referer" "user agent", then the trailing fields up to the end of the line
  const fields: string[] = []
  let open = refererStart
  for (;;) {
    const close = closingQuote(line, open)
    if (close === -1) return null
    fields.push(line.slice(open + 1, close))
    if (close === line.length - 1) break
    if (fields.length === 2 + MAX_TRAILING_FIELDS || !line.startsWith(' "', close + 1)) return null
    open = close + 2
  }
  if (fields.length < 2) return null
  const [referer, userAgent, ...trailing] = fields
  if (![0, 4, MAX_TRAILING_FIELDS].includes(trailing.length)) return null

  const [, status, size] = numbers
  return {
    time: line.slice(timeStart, timeEnd),
    ip,
    ...splitRequest(line.slice(requestStart + 1, requestEnd)),
    status,
    size,
    referer,
    userAgent,
    host: trailing[MAX_TRAILING_FIELDS - 1] ?? MISSING,
    country: trailing[0] ?? '',
  }
}

/** Groups an HTTP status by its first digit, to pick the tone used to show it. */
export function statusTone(status: string): StatusTone {
  switch (/^([2-5])\d\d$/.exec(status)?.[1]) {
    case '2':
      return '2xx'
    case '3':
      return '3xx'
    case '4':
      return '4xx'
    case '5':
      return '5xx'
    default:
      return 'other'
  }
}
