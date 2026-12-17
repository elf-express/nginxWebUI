import { mount } from '@vue/test-utils'
import { it, expect } from 'vitest'
import NginxStatusMark from './NginxStatusMark.vue'

it.each([['stopped', 'red'], ['running', 'green']])('%s %s', (state, color) => {
  const raw = 'nginx: <span class="' + color + '">' + state + '</span>'
  const w = mount(NginxStatusMark, { props: { raw } })
  expect(w.get('.nginx-state-' + color).text()).toBe(state)
  expect(w.text()).toBe('nginx: ' + state)
})
it('other literal no color', () => {
  const w = mount(NginxStatusMark, { props: { raw: '<b>x</b>' } })
  expect(w.text()).toBe('<b>x</b>')
  expect(w.find('b, [class^=nginx-state-]').exists()).toBe(false)
})
