import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import RemoteCaptchaModal from './RemoteCaptchaModal.vue'

enableAutoUnmount(afterEach)
async function show(step: 'code' | 'auth' = 'code') {
  const wrapper = mount(RemoteCaptchaModal, {
    props: { open: true, step, submitting: false, imageUrl: '/captcha', code: '', authCode: '' },
  })
  await flushPromises()
  return wrapper
}
const dialog = () => document.querySelector('[data-dialog=remote-captcha]')!

it('code step shows image and code label only', async () => {
  const wrapper = await show()
  expect(dialog().querySelector('[data-step=code] label[for=remote-code]')?.textContent).toBe('loginStr.code')
  expect(dialog().querySelector('[data-step=auth]')).toBeNull()
  expect(dialog().querySelector('img')?.getAttribute('src')).toBe('/captcha')
  expect(document.querySelector('.ant-modal-title')?.textContent).toBe('remoteStr.verify')
  expect(Array.from(document.querySelectorAll('.ant-modal-footer button'), b => b.textContent?.trim()))
    .toEqual(['commonStr.close', 'commonStr.submit'])
  const input = dialog().querySelector<HTMLInputElement>('#remote-code')!
  input.value = '123'
  input.dispatchEvent(new Event('input'))
  expect(wrapper.emitted('update:code')).toEqual([['123']])
})

it('auth step shows auth input only', async () => {
  const wrapper = await show('auth')
  expect(dialog().querySelector('[data-step=auth] label[for=remote-auth]')?.textContent).toBe('loginStr.authCode')
  expect(dialog().querySelector('[data-step=code]')).toBeNull()
  const input = dialog().querySelector<HTMLInputElement>('#remote-auth')!
  input.value = '456'
  input.dispatchEvent(new Event('input'))
  expect(wrapper.emitted('update:authCode')).toEqual([['456']])
})

it('image button has aria label and emits refresh', async () => {
  const wrapper = await show()
  dialog().querySelector<HTMLButtonElement>('button[aria-label="commonStr.refreshCaptcha"]')!.click()
  expect(wrapper.emitted('refresh')).toHaveLength(1)
})

it('image error shows no message', async () => {
  const wrapper = await show()
  dialog().querySelector('img')!.dispatchEvent(new Event('error'))
  await flushPromises()
  expect(document.querySelector('.ant-message')).toBeNull()
  dialog().querySelector('button')!.click()
  expect(wrapper.emitted('refresh')).toHaveLength(1)
})

it('submit and cancel emit', async () => {
  const wrapper = await show()
  const buttons = document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')
  buttons[1].click()
  buttons[0].click()
  expect(wrapper.emitted('submit')).toHaveLength(1)
  expect(wrapper.emitted('cancel')).toHaveLength(1)
})
