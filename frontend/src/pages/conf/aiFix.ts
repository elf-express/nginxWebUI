import type { ApplyDetail } from '../../shell/ai/types'
import type { ConfFile } from './types'

export function replaceAtLine(text: string, original: string, replacement: string, line: number) {
  if (!original) return text
  let nearest = -1
  let bestDistance = Infinity
  for (let i = text.indexOf(original); i >= 0; i = text.indexOf(original, i + 1)) {
    const distance = Math.abs(text.slice(0, i).split('\n').length - line)
    if (distance < bestDistance) {
      nearest = i
      bestDistance = distance
    }
  }
  return nearest < 0 ? text : text.slice(0, nearest) + replacement + text.slice(nearest + original.length)
}

export function applyAiDetail(state: { main: string; subs: ConfFile[] }, detail: ApplyDetail): boolean {
  const index = detail.main ? -1 : state.subs.findIndex(file => file.name === detail.file)
  const text = detail.main ? state.main : state.subs[index]?.conf
  if (text === undefined) return false
  const next = replaceAtLine(text, detail.original, detail.replacement, detail.line)
  if (next === text) return false
  if (detail.main) state.main = next
  else state.subs[index] = { ...state.subs[index], conf: next }
  return true
}
