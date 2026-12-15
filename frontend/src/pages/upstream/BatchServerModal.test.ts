import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setMessages } from '../../shared/i18n'
import BatchServerModal from './BatchServerModal.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  setMessages({ 'commonStr.ok': '確定', 'commonStr.close': '關閉', 'commonStr.submit': '提交', 'upstreamStr.ipPort': 'IPPORT' })
  document.body.innerHTML = ''
})
const label = (el: Element) => el.textContent!.replace(/\s/g, '')

it('footer shows ok and close', async () => {
  mount(BatchServerModal, { props: { open: true } })
  await flushPromises()
  const buttons = [...document.querySelectorAll('.ant-modal-footer button')]
  expect(buttons.map(label)).toEqual(['確定', '關閉'])
  expect(document.querySelector('.ant-modal')!.textContent).toContain('IPPORT')
})

it('confirm emits parsed rows', async () => {
  const wrapper = mount(BatchServerModal, { props: { open: true } })
  await flushPromises()
  const area = document.querySelector<HTMLTextAreaElement>('textarea')!
  area.value = '10.0.0.2:81, 10.0.0.3:82'
  area.dispatchEvent(new Event('input'))
  await flushPromises()
  document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
  const rows = wrapper.emitted('confirm')![0][0] as { server: string; port: string; enable: boolean }[]
  expect(rows.map(r => [r.server, r.port, r.enable])).toEqual([['10.0.0.2', '81', true], ['10.0.0.3', '82', true]])
})

it('close emits close', async () => {
  const wrapper = mount(BatchServerModal, { props: { open: true } })
  await flushPromises()
  document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')[1].click()
  expect(wrapper.emitted('close')).toHaveLength(1)
})
