import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import NginxResultView from './NginxResultView.vue'

it('renders command and body as text', async () => {
  const tag = '<img src=x onerror=window.__x=1>'
  const wrapper = mount(NginxResultView, { props: { raw: "<span class='blue'>cmd</span><br>X<br>" + tag } })
  expect(wrapper.find('img').exists()).toBe(false)
  expect(wrapper.get('.nginx-result-cmd').text()).toBe('cmd')
  expect(wrapper.get('.nginx-result-body').element.textContent).toBe('X\n' + tag)
  await wrapper.setProps({ raw: 'plain' })
  expect(wrapper.find('.nginx-result-cmd').exists()).toBe(false)
  expect(wrapper.get('.nginx-result-body').text()).toBe('plain')
})
