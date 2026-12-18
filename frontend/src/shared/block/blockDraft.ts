export type BlockKind = 'upstream' | 'stream' | 'http'
export type BlockContext = 'http-upstream' | 'stream-upstream' | 'stream-child' | 'http-map'

export const CONTEXTS_BY_KIND: Record<BlockKind, BlockContext[]> = {
  upstream: ['http-upstream', 'stream-upstream'],
  stream: ['stream-child'],
  http: ['http-map'],
}

// 技術名詞，照舊頁不翻
export const CONTEXT_LABELS: Record<Exclude<BlockContext, 'http-map'>, string> = {
  'http-upstream': 'HTTP',
  'stream-upstream': 'TCP/UDP',
  'stream-child': 'Stream',
}

export function fullHeader(kind: BlockKind, field: string): string {
  return kind === 'upstream' ? 'upstream ' + field : field
}

export function headerField(kind: BlockKind, header: string): string {
  return kind === 'upstream' ? header.replace(/^upstream\s+/, '') : header
}

export function renderBlock(header: string, body: string): string {
  return `${header} {${body}${body.endsWith('\n') ? '' : '\n'}}`
}

export function lineNumbers(body: string): string {
  const count = body.split('\n').length
  return Array.from({ length: count }, (_, i) => i + 1).join('\n')
}

/** 把後端回報的行、列（皆 1 起算）換成 textarea 的字元位移，算法同舊 blockEditor.js error() */
export function offsetOf(body: string, line: number, column?: number): number {
  const lines = body.split('\n')
  let offset = lines.slice(0, Math.max(0, line - 1)).join('\n').length
  if (line > 1) offset++
  offset += Math.max(0, (column || 1) - 1)
  return offset
}

/** 內容沒被使用者改過就送原始文字，保留原本的換行 */
export function bodyToSend(current: string, original: string, normalized: string): string {
  return current === normalized ? original : current
}
