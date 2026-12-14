import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { setMessages } from '../i18n'
import OkModal from './OkModal.vue'

enableAutoUnmount(afterEach)

async function open(props: Partial<{ submitting: boolean }> = {}) {
  const wrapper = mount(OkModal, { props: { open: true, title: 'Descr', submitting: false, ...props }, slots: { default: 'Fields' } })
  await flushPromises()
  return wrapper
}
const footer = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button'))
// ant 會在兩個中文字的按鈕文字中間插空白（全站一致），比對時去掉空白
const label = (el: Element) => el.textContent!.replace(/\s/g, '')

it('footer shows ok and close', async () => {
  setMessages({ 'commonStr.ok': '確定', 'commonStr.close': '關閉', 'commonStr.submit': '提交' })
  const wrapper = await open()
  expect(document.querySelector('.ant-modal')!.textContent).toContain('Fields')
  expect(label(document.querySelector('.ant-modal-footer .ant-btn-primary')!)).toBe('確定')
  expect(footer().map(label)).toEqual(['確定', '關閉'])
  wrapper.unmount()
  setMessages({ 'commonStr.ok': '&nbsp;&nbsp;OK&nbsp;&nbsp;', 'commonStr.close': 'Close' })
  await open()
  expect(footer().map(label)).toEqual(['OK', 'Close'])
  expect(document.querySelector('.ant-modal-footer')!.innerHTML).not.toContain('&amp;nbsp;')
})

it('emits submit and cancel', async () => {
  setMessages({})
  const wrapper = await open()
  document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  expect(wrapper.emitted('submit')).toHaveLength(1)
  footer()[1].click()
  expect(wrapper.emitted('cancel')).toHaveLength(1)
  document.querySelector<HTMLButtonElement>('.ant-modal-close')!.click()
  expect(wrapper.emitted('cancel')).toHaveLength(2)
})

it('loading while submitting', async () => {
  const wrapper = await open()
  const ok = document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
  expect(ok.classList.contains('ant-btn-loading')).toBe(false)
  await wrapper.setProps({ submitting: true })
  await flushPromises()
  expect(ok.classList.contains('ant-btn-loading')).toBe(true)
})
