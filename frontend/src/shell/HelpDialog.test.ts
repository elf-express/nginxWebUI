import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it } from 'vitest'
import HelpDialog from './HelpDialog.vue'
import { setShellMessages } from './i18n'

enableAutoUnmount(afterEach)
beforeEach(() => setShellMessages({ 'commonStr.userTutorial': 'Tutorial' }))
afterEach(() => setShellMessages({}))

const image = () => document.querySelector<HTMLImageElement>('[role="dialog"] img')!

it('img alt and src follow lang', async () => {
  const wrapper = mount(HelpDialog, { props: { open: true, lang: 'zh_TW' } })
  await flushPromises()
  expect(document.querySelectorAll('[role="dialog"] img')).toHaveLength(1)
  expect(image().getAttribute('src')).toBe('/img/help/zh_TW.svg')
  expect(image().getAttribute('alt')).toBe('Tutorial')
  expect(Number(image().getAttribute('width'))).toBe(window.innerWidth - 100)
  expect(document.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('Tutorial')
  expect(document.querySelector('.ant-modal-footer')).toBeNull()
  await wrapper.setProps({ lang: 'en_US' })
  expect(image().getAttribute('src')).toBe('/img/help/en_US.svg')
})

it('close emits update:open false', async () => {
  const wrapper = mount(HelpDialog, { props: { open: true, lang: 'zh' } })
  await flushPromises()
  document.querySelector<HTMLButtonElement>('.ant-modal-close')!.click()
  expect(wrapper.emitted('update:open')).toEqual([[false]])
})
