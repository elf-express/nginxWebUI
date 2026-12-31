import { mount } from '@vue/test-utils'
import { ConfigProvider } from 'ant-design-vue'
import { expect, it } from 'vitest'
import { setMessages } from '../i18n'
import { adminTheme } from '../theme'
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

it('loadMessage replaces the default text', async () => {
  setMessages({ 'spaStr.loadFailed': 'Load failed', 'spaStr.reload': 'Retry' })
  const wrapper = mount(PageFrame, {
    props: { titleKey: 'menuStr.log', loadError: true, loadMessage: 'Upgrade the node' },
  })
  const alert = wrapper.get('.ant-alert-error')
  expect(alert.get('.ant-alert-message').text()).toBe('Upgrade the node')
  expect(alert.text()).not.toContain('Load failed')
  expect(alert.get('button').text()).toBe('Retry')
  await wrapper.setProps({ loadMessage: null })
  expect(wrapper.get('.ant-alert-message').text()).toBe('Load failed')
  await wrapper.setProps({ loadMessage: undefined })
  expect(wrapper.get('.ant-alert-message').text()).toBe('Load failed')
  wrapper.unmount()
})

it('uses the shared admin theme', () => {
  const wrapper = mount(PageFrame, { props: { titleKey: 'menuStr.log' } })
  expect(wrapper.getComponent(ConfigProvider).props('theme')).toEqual(adminTheme)
  wrapper.unmount()
})
