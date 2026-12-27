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
