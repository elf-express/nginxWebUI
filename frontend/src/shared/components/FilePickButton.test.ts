import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import FilePickButton from './FilePickButton.vue'

it('opens the picker, emits the selected file and resets the input', async () => {
  const wrapper = mount(FilePickButton, { props: { label: 'Upload', accept: '.json' } })
  const input = wrapper.get<HTMLInputElement>('input[type=file]')
  expect(input.attributes('accept')).toBe('.json')
  const click = vi.spyOn(input.element, 'click').mockImplementation(() => {})
  await wrapper.get('button').trigger('click')
  expect(click).toHaveBeenCalledOnce()
  const file = new File(['{}'], 'test.json')
  Object.defineProperty(input.element, 'files', { value: [file] })
  Object.defineProperty(input.element, 'value', { value: file.name, writable: true })
  await input.trigger('change')
  expect(wrapper.emitted('picked')![0][0]).toBe(file)
  expect(input.element.value).toBe('')
  wrapper.unmount()
})

it.each(['change', 'cancel'])('emits null on %s without a file', async (event) => {
  const wrapper = mount(FilePickButton, { props: { label: 'Upload' } })
  await wrapper.get('input').trigger(event)
  expect(wrapper.emitted('picked')).toEqual([[null]])
  wrapper.unmount()
})
