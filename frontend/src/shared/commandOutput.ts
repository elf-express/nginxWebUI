import { decodeEntities } from './htmlEntities'

export interface OutputSegment {
  text: string
  emphasis: boolean
}

export type OutputLine = OutputSegment[]

const open = "<span class='blue'>"
const close = '</span>'

// Only the exact delimiters emitted by the server have formatting semantics;
// entities are decoded per segment afterwards, one layer only.
function parseLine(line: string): OutputLine {
  const segments: OutputLine = []
  let cursor = 0
  while (cursor < line.length) {
    const start = line.indexOf(open, cursor)
    if (start === -1) break
    const content = start + open.length
    const end = line.indexOf(close, content)
    if (end === -1) break
    if (start > cursor) segments.push({ text: line.slice(cursor, start), emphasis: false })
    segments.push({ text: line.slice(content, end), emphasis: true })
    cursor = end + close.length
  }
  if (cursor < line.length) segments.push({ text: line.slice(cursor), emphasis: false })
  return segments.map(({ text, emphasis }) => ({ text: decodeEntities(text), emphasis }))
}

export function parseCommandOutput(raw: string): OutputLine[] {
  return raw.split('<br>').map(parseLine)
}
