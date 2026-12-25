import { expect, it } from 'vitest'
import { resultPlain, toNginxStatus, toResultText } from './nginxResult'

const ESCAPED = "<span class='blue'>nginx -t -c /h/temp/nginx.conf</span><br>Verify FAIL<br>nginx: [emerg] unknown directive &quot;foo&quot; &lt;img src=x onerror=window.__x=1&gt;<br>"

it('checkDetail format', () => {
  expect(toResultText("<span class='blue'>nginx -t</span><br>V<br>out1<br>out2")).toEqual({
    command: 'nginx -t', lines: ['V', 'out1', 'out2'],
  })
})

it('reload exception format', () => {
  expect(toResultText('V<br>ex')).toEqual({ command: null, lines: ['V', 'ex'] })
})

it('runCmd not available plain', () => {
  expect(toResultText('Command not available').lines).toEqual(['Command not available'])
})

it('saveEnable failure format', () => {
  const tag = '<img src=x onerror=window.__x=1>'
  expect(toResultText('X<br>line1<br>' + tag).lines).toEqual(['X', 'line1', tag])
})

it('nginxStatus running and stopped', () => {
  expect(toNginxStatus("狀態：<span class='green'>執行中</span>")).toEqual({ label: '狀態：', state: '執行中', color: 'green' })
  expect(toNginxStatus('狀態：<span class="red">停止</span>')).toEqual({ label: '狀態：', state: '停止', color: 'red' })
})

it('status other format is null', () => {
  for (const raw of ['狀態：<b>x</b>', "<i><span class='green'>x</span>", "a<span class='red'>b</span>tail",
    "a<span class='red'><i>b</i></span>", "a<span class='blue'>c</span>"]) {
    expect(toNginxStatus(raw)).toBeNull()
  }
})

it('fake green span in output stays literal', () => {
  const fake = "<span class='green'>OK</span>"
  expect(toResultText("<span class='blue'>c</span><br>V<br>" + fake).lines).toEqual(['V', fake])
})

it('unpaired and nested spans literal', () => {
  for (const raw of ['a</span>', "<span class='blue'>c<br>V", "<span class='blue'><span>c</span></span>"]) {
    expect(toResultText(raw)).toEqual({ command: null, lines: raw.split('<br>') })
  }
})

it('crlf removed', () => {
  expect(toResultText('a\r\n<br>b\r').lines).toEqual(['a', '', 'b'])
})

it('plain text only', () => {
  expect(toResultText('abc').lines).toEqual(['abc'])
})

it('entities decoded one layer after parsing', () => {
  expect(toResultText('&lt;x&gt;').lines).toEqual(['<x>'])
  expect(toResultText('a &amp;lt; b').lines).toEqual(['a &lt; b'])
  const result = toResultText(ESCAPED)
  expect(result.command).toBe('nginx -t -c /h/temp/nginx.conf')
  expect(result.lines[1]).toBe('nginx: [emerg] unknown directive "foo" <img src=x onerror=window.__x=1>')
  expect(toResultText("<span class='blue'>a &amp; b</span><br>x").command).toBe('a & b')
  expect(toResultText('a&nbsp;b').lines).toEqual(['a\u00a0b'])
  expect(toResultText('a  b').lines).toEqual(['a  b'])
})

it('escaped structural text stays literal', () => {
  expect(toResultText('a&lt;br&gt;b').lines).toEqual(['a<br>b'])
  expect(toResultText("&lt;span class=&#039;blue&#039;&gt;x&lt;/span&gt;<br>y")).toEqual({
    command: null, lines: ["<span class='blue'>x</span>", 'y'],
  })
})

it('br variants', () => {
  expect(toResultText('a<br/>b<BR />c').lines).toEqual(['a', 'b', 'c'])
})

it('resultPlain joins command and lines', () => {
  expect(resultPlain(toResultText('<span class="blue">cmd</span><br>x<br>y'))).toBe('cmd\nx\ny')
  expect(resultPlain(toResultText('x<br>y'))).toBe('x\ny')
})
