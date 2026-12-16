import { expect, it } from 'vitest'
import { parseCommandOutput } from './commandOutput'

const plain = (text: string) => ({ text, emphasis: false })
const emphasized = (text: string) => ({ text, emphasis: true })
const prefix = "<span class='blue'>1.2.3.4:80> </span>"

it('splits on br', () => {
  expect(parseCommandOutput('a<br>b')).toEqual([[plain('a')], [plain('b')]])
})

it('blue span is emphasis', () => {
  expect(parseCommandOutput(prefix + 'ok')).toEqual([[emphasized('1.2.3.4:80> '), plain('ok')]])
})

it('lone closing span literal', () => {
  expect(parseCommandOutput('x</span>y')).toEqual([[plain('x</span>y')]])
})

it('unclosed blue span literal', () => {
  const text = "<span class='blue'>x"
  expect(parseCommandOutput(text)).toEqual([[plain(text)]])
  expect(parseCommandOutput(text + '<br></span>')).toEqual([[plain(text)], [plain('</span>')]])
})

it('other markup literal', () => {
  for (const text of ["<span class='green'>y</span>", 'a<br/>b', '<span class="blue">x</span>']) {
    expect(parseCommandOutput(text)).toEqual([[plain(text)]])
  }
})

it('html payload stays text', () => {
  const payload = '<img src=x onerror=alert(1)><script>alert(1)</script>'
  expect(parseCommandOutput(prefix + payload + '<br>ok')).toEqual([
    [emphasized('1.2.3.4:80> '), plain(payload)], [plain('ok')],
  ])
})

it('empty input yields one empty line', () => {
  expect(parseCommandOutput('')).toEqual([[]])
})

it('pairs each opener with the first closing tag on the same line', () => {
  const text = "a<span class='blue'>b<span class='blue'>c</span>d</span><span class='blue'>e</span>"
  expect(parseCommandOutput(text)).toEqual([[
    plain('a'), emphasized("b<span class='blue'>c"), plain('d</span>'), emphasized('e'),
  ]])
})
