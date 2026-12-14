import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { setMessages } from '../i18n'
import PageFrame from './PageFrame.vue'

it('renders the translated heading, toolbar and content, then offers reload on error', async () => {
  setMessages({ 'menuStr.log': 'Logs', 'spaStr.reload': 'Retry' })
  const wrapper = mount(PageFrame, {
    props: { titleKey: 'menuStr.log' },
    slots: { toolbar: 'Actions', default: 'Rows' },
  })
  expect(wrapper.get('h1').text()).toBe('Logs')
  expect(wrapper.get('a').attributes('href')).toBe('/adminPage/monitor')
  expect(wrapper.text()).toContain('Actions')
  expect(wrapper.text()).toContain('Rows')
  await wrapper.setProps({ loadError: true })
  const retry = wrapper.get('.ant-alert-error button')
  expect(retry.text()).toBe('Retry')
  await retry.trigger('click')
  expect(wrapper.emitted('reload')).toHaveLength(1)
  wrapper.unmount()
})
