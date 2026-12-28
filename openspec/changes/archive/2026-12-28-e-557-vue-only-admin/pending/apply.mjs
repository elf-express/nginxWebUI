// 把同目錄 *.md 的 Purpose 與需求區塊套進 <specs 目錄>/<capability>/spec.md；有任何錯誤就全部不寫。
// 用法：node apply.mjs <specs 目錄>
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const specsDir = process.argv[2]
if (!specsDir) {
  console.error('usage: node apply.mjs <specs dir>')
  process.exit(1)
}
const pendingDir = dirname(fileURLToPath(import.meta.url))
const REPLACES = /<!-- replaces: (.+?) -->[ \t]*\n(?=### Requirement: )/g

// 需求區塊：標題那一行起，到下一個一到三級標題或檔尾；start、end 不含區塊後面的空白。
function requirements(text) {
  const heads = [...text.matchAll(/^#{1,3} .*$/gm)]
  return heads.flatMap((head, i) => {
    const name = head[0].match(/^### Requirement: (.+?)\s*$/)?.[1]
    if (!name) return []
    const block = text.slice(head.index, heads[i + 1]?.index ?? text.length).trimEnd()
    return [{ name, block, start: head.index, end: head.index + block.length }]
  })
}

// Purpose 段的內文（去頭尾空白）；沒有這一段回 null。
function purpose(text) {
  const head = text.match(/^## Purpose[ \t]*$/m)
  if (!head) return null
  const from = head.index + head[0].length
  const next = text.slice(from).search(/^#{1,2} /m)
  const raw = text.slice(from, next < 0 ? text.length : from + next)
  const body = raw.trim()
  const start = from + (body ? raw.indexOf(body) : raw.length)
  return { body, start, end: start + body.length }
}

const count = { purposes: 0, replaced: 0, alreadySame: 0, errors: 0 }
const writes = []
const fail = (message) => {
  count.errors++
  console.error(message)
}

for (const file of readdirSync(pendingDir).filter((name) => name.endsWith('.md')).sort()) {
  const capability = file.slice(0, -3)
  const pending = readFileSync(join(pendingDir, file), 'utf8')
  const target = join(specsDir, capability, 'spec.md')
  const original = existsSync(target) ? readFileSync(target, 'utf8') : ''
  const edits = []

  const wanted = purpose(pending)
  if (wanted) {
    const current = purpose(original)
    if (current) {
      count.purposes++
      edits.push({ start: current.start, end: current.end, text: wanted.body })
    } else {
      fail(`NO PURPOSE ${capability}`)
    }
  }

  const replaces = new Map()
  for (const match of pending.matchAll(REPLACES)) {
    const name = pending.slice(match.index + match[0].length).match(/^### Requirement: (.+?)\s*$/m)[1]
    replaces.set(name, match[1])
  }
  const existing = requirements(original)
  for (const { name, block } of requirements(pending.replace(REPLACES, ''))) {
    const oldName = replaces.get(name)
    const found = existing.filter((item) => item.name === name || item.name === oldName)
    if (found.length !== 1) {
      fail(`NOT FOUND OR AMBIGUOUS ${capability} ${oldName ?? name}`)
    } else if (found[0].block === block) {
      count.alreadySame++
    } else {
      count.replaced++
      edits.push({ start: found[0].start, end: found[0].end, text: block })
    }
  }

  let text = original
  for (const { start, end, text: replacement } of edits.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, start) + replacement + text.slice(end)
  }
  if (text !== original) writes.push([target, text])
}

if (!count.errors) for (const [target, text] of writes) writeFileSync(target, text)
console.log(JSON.stringify(count))
process.exit(count.errors ? 1 : 0)
