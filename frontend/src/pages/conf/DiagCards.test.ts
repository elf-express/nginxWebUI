import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import DiagCards from './DiagCards.vue'

it('empty renders nothing', () => {
  expect(mount(DiagCards, { props: { matches: [] } }).text()).toBe('')
})

it('title and cards with literal detail', () => {
  const wrapper = mount(DiagCards, { props: { matches: [
    { descKey: 'description', tipKey: 'tip', detail: '<b>x</b>' },
    { descKey: 'another', tipKey: 'suggestion', detail: '' },
  ] } })
  expect(wrapper.text()).toContain('confStr.diagTitle')
  expect(wrapper.findAll('.diag-card')).toHaveLength(2)
  expect(wrapper.findAll('code').map(node => node.text())).toEqual(['<b>x</b>'])
  expect(wrapper.find('b').exists()).toBe(false)
})
