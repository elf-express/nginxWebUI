import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setMessages } from '../i18n'
import ReadOnlyConfigAlert from './ReadOnlyConfigAlert.vue'

enableAutoUnmount(afterEach)
beforeEach(() => setMessages({ 'spaStr.readOnlyConfigPages': 'View only notice' }))

it('renders one info alert with the notice', () => {
  const wrapper = mount(ReadOnlyConfigAlert, { props: { show: true } })
  const alerts = wrapper.findAll('.ant-alert')
  expect(alerts).toHaveLength(1)
  expect(alerts[0].classes()).toEqual(expect.arrayContaining(['ant-alert-info', 'config-pages-readonly']))
  expect(alerts[0].find('.ant-alert-icon').exists()).toBe(true)
  expect(alerts[0].text()).toBe('View only notice')
})

it('renders nothing when hidden', async () => {
  const wrapper = mount(ReadOnlyConfigAlert, { props: { show: false } })
  expect(wrapper.find('.ant-alert').exists()).toBe(false)
  expect(wrapper.text()).toBe('')
  await wrapper.setProps({ show: true })
  expect(wrapper.findAll('.config-pages-readonly')).toHaveLength(1)
})
