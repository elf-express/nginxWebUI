import { decodeEntities } from './htmlEntities'

export interface ResultText {
  command: string | null
  lines: string[]
}

// 先辨識後端固定的指令前綴並切行，之後才對指令與每一行各還原一層實體（輸出裡的標籤字樣維持字面）。
export function toResultText(raw: string): ResultText {
  const text = raw.replace(/\r/g, '')
  const prefix = /^<span class=(['"])blue\1>([^<]*)<\/span>(?:<br>)?/.exec(text)
  const body = prefix ? text.slice(prefix[0].length) : text
  const command = prefix ? decodeEntities(prefix[2]) : null
  const lines = body.replace(/<br(?: ?\/)?>/gi, '\n').split('\n').map(decodeEntities)
  return { command, lines }
}

export function resultPlain({ command, lines }: ResultText): string {
  return (command === null ? lines : [command, ...lines]).join('\n')
}

export interface NginxStatusMark {
  label: string
  state: string
  color: 'green' | 'red'
}

export function toNginxStatus(raw: string): NginxStatusMark | null {
  const match = /^([^<]*)<span class=(['"])(green|red)\2>([^<]*)<\/span>$/.exec(raw)
  if (!match) return null
  return { label: match[1], state: match[4], color: match[3] === 'green' ? 'green' : 'red' }
}
