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
