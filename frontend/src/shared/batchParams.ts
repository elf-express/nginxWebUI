export interface BatchItem {
  name: string
  value: string
}

// 與舊頁 batchParamParser.js 同步。minDepth 用來偵測先關後開的括號。
function braceDelta(line: string) {
  let delta = 0
  let minDepth = 0
  let quote = ''
  let varEnd = -1
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    // # 在詞首才是註解，接在 ${var} 之後仍是詞的一部分。
    if (ch === '#' && (i === 0 || (i - 1 !== varEnd && /[\s;{}]/.test(line[i - 1])))) break
    if (ch === '$' && line[i + 1] === '{') {
      const close = line.indexOf('}', i + 2)
      if (close > 0) {
        varEnd = close
        i = close
        continue
      }
    }
    if (ch === '{') delta++
    else if (ch === '}') {
      delta--
      minDepth = Math.min(minDepth, delta)
    }
  }
  return { delta, minDepth }
}

function splitLine(line: string): BatchItem {
  if (line.endsWith(';')) line = line.slice(0, -1).trim()
  const space = line.indexOf(' ')
  return space > 0
    ? { name: line.slice(0, space), value: line.slice(space + 1).trim() }
    : { name: line, value: '' }
}

function splitBlock(lines: string[]): BatchItem {
  const last = lines.length - 1
  lines[last] = lines[last].replace(/;+\s*$/, '')
  const [, name, first] = /^(\S+)\s*([\s\S]*)$/.exec(lines[0])!
  return { name, value: [first, ...lines.slice(1)].join('\n').trim() }
}

function lineByLine(lines: string[]) {
  return { items: lines.map(splitLine), unbalanced: true }
}

export function parseBatchParams(text: string | null | undefined): { items: BatchItem[]; unbalanced: boolean } {
  const lines = (text ?? '').split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
  const items: BatchItem[] = []
  let block: string[] | null = null
  let depth = 0
  for (const line of lines) {
    const { delta, minDepth } = braceDelta(line)
    if (depth + minDepth < 0) return lineByLine(lines)
    if (!block) {
      if (delta > 0) {
        block = [line]
        depth = delta
      } else {
        items.push(splitLine(line))
      }
      continue
    }
    const level = line.startsWith('}') ? depth - 1 : depth
    block.push('    '.repeat(level) + line)
    depth += delta
    if (depth === 0) {
      items.push(splitBlock(block))
      block = null
    }
  }
  return block ? lineByLine(lines) : { items, unbalanced: false }
}
