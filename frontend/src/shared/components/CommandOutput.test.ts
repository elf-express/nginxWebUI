import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import CommandOutput from './CommandOutput.vue'

enableAutoUnmount(afterEach)
afterEach(() => { vi.restoreAllMocks() })

const render = (text: string) => mount(CommandOutput, { props: { text } })
const prefix = "<span class='blue'>1.2.3.4:80> </span>"

it('renders no img or script', () => {
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  const payload = '<img src=x onerror=alert(1)><script>alert(1)</script>'
  const wrapper = render(prefix + payload + '<br>ok')
  expect(wrapper.findAll('img, script')).toHaveLength(0)
  expect(wrapper.element.firstElementChild?.textContent).toBe('1.2.3.4:80> ' + payload)
  expect(alert).not.toHaveBeenCalled()
})

it('only emphasis spans carry class inside content', () => {
  const wrapper = render(prefix + 'ok')
  expect(wrapper.classes()).toContain('command-output')
  expect(Array.from(wrapper.element.querySelectorAll('[class]'))).toEqual([wrapper.get('span.command-output-em').element])
  expect(wrapper.get('span.command-output-em').element.textContent).toBe('1.2.3.4:80> ')
  const children = Array.from(wrapper.get('.command-output > div').element.childNodes)
  expect(children.some(node => node.nodeType === Node.TEXT_NODE && node.textContent === 'ok')).toBe(true)
})

it('one div per line', async () => {
  const wrapper = render('a<br><br>b')
  expect(wrapper.findAll('.command-output > div').map(line => line.text())).toEqual(['a', '', 'b'])
  await wrapper.setProps({ text: '' })
  expect(wrapper.findAll('.command-output > div')).toHaveLength(1)
  expect(wrapper.text()).toBe('')
})

it('long line wraps', () => {
  const text = 'x'.repeat(5000)
  const wrapper = render(text)
  expect(wrapper.text()).toBe(text)
  const style = (wrapper.element as HTMLElement).style
  expect(style.whiteSpace).toBe('pre-wrap')
  expect(style.overflowWrap).toBe('anywhere')
  expect(style.maxHeight).toBe('360px')
  expect(style.overflowY).toBe('auto')
})
