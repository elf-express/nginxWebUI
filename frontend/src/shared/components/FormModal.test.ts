import { flushPromises, mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import FormModal from './FormModal.vue'

it('emits submit and cancel, and shows loading while submitting', async () => {
  const wrapper = mount(FormModal, {
    props: { open: true, submitting: false, title: 'Edit' },
    slots: { default: 'Fields' },
  })
  await flushPromises()
  const modal = document.querySelector('.ant-modal')!
  expect(modal.textContent).toContain('Fields')
  const ok = modal.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
  expect(ok.textContent).toContain('commonStr.submit')
  ok.click()
  expect(wrapper.emitted('submit')).toHaveLength(1)
  modal.querySelector<HTMLButtonElement>('.ant-modal-footer button:not(.ant-btn-primary)')!.click()
  expect(wrapper.emitted('cancel')).toHaveLength(1)
  await wrapper.setProps({ submitting: true })
  await flushPromises()
  expect(ok.classList.contains('ant-btn-loading')).toBe(true)
  wrapper.unmount()
})

function footerButtons() {
  const footer = document.querySelector('.ant-modal-footer')!
  return {
    ok: footer.querySelector<HTMLButtonElement>('.ant-btn-primary')!,
    cancel: footer.querySelector<HTMLButtonElement>('button:not(.ant-btn-primary)')!,
  }
}

it('keeps the default buttons when no button props are given', async () => {
  const wrapper = mount(FormModal, { props: { open: true, submitting: false, title: 'Edit' } })
  await flushPromises()
  const { ok, cancel } = footerButtons()
  expect([ok.textContent, cancel.textContent]).toEqual(['commonStr.submit', 'commonStr.close'])
  expect([ok.disabled, cancel.disabled]).toEqual([false, false])
  expect(ok.classList.contains('ant-btn-dangerous')).toBe(false)
  wrapper.unmount()
})

it('uses the given button texts and button props', async () => {
  const props = {
    okText: 'Turn off', cancelText: 'Cancel', okButtonProps: { danger: true }, cancelButtonProps: { disabled: true },
  }
  const wrapper = mount(FormModal, { props: { open: true, submitting: false, title: 'Edit', ...props } })
  await flushPromises()
  const { ok, cancel } = footerButtons()
  expect([ok.textContent, cancel.textContent]).toEqual(['Turn off', 'Cancel'])
  expect(ok.classList.contains('ant-btn-dangerous')).toBe(true)
  expect([ok.disabled, cancel.disabled]).toEqual([false, true])
  expect(wrapper.props()).toMatchObject(props)
  wrapper.unmount()
})

it('keeps one hidden status region for live text, and has none without it', async () => {
  const region = () => document.querySelector('.ant-modal-body [role="status"]')
  const plain = mount(FormModal, { props: { open: true, submitting: false, title: 'Edit' } })
  await flushPromises()
  expect(region()).toBeNull()
  plain.unmount()

  const wrapper = mount(FormModal, { props: { open: true, submitting: false, title: 'Edit', liveText: '' } })
  await flushPromises()
  const first = region()
  expect(first?.textContent).toBe('')
  await wrapper.setProps({ liveText: 'Cleared' })
  await flushPromises()
  expect(region() === first).toBe(true)
  expect(first?.textContent).toBe('Cleared')
  wrapper.unmount()
})

it('binds wrapProps to the modal wrap', async () => {
  const described = () => document.querySelector('.ant-modal-wrap')!.getAttribute('aria-describedby')
  const plain = mount(FormModal, { props: { open: true, submitting: false, title: 'Edit' } })
  await flushPromises()
  expect(described()).toBeNull()
  expect(plain.props('wrapProps')).toBeUndefined()
  plain.unmount()

  const wrapProps = { 'aria-describedby': 'help' }
  const wrapper = mount(FormModal, { props: { open: true, submitting: false, title: 'Edit', wrapProps } })
  await flushPromises()
  expect(described()).toBe('help')
  expect(wrapper.props('wrapProps')).toEqual(wrapProps)
  wrapper.unmount()
})
