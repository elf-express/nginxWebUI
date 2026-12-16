import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NO_GROUP_VALUE, toPickerNodes } from '../../shared/tree'
import { notifyError } from '../../shared/notify'
import TreePicker from '../../shared/components/TreePicker.vue'
import FormModal from '../../shared/components/FormModal.vue'
import GroupFormModal from './GroupFormModal.vue'
import { saveGroup } from './api'
import type { GroupForm } from './types'

vi.mock('./api', () => ({ saveGroup: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
})
function show(initial: GroupForm | null = null) {
  const groupTree = toPickerNodes([{ name: 'remoteStr.noGroup', value: '' }, { name: 'G', value: 'g', children: [] }],
    { groupSelectable: true })
  const w = mount(GroupFormModal, {
    props: { open: true, initial, groupTree, disabledValues: ['g2', 'g3'] },
    global: { stubs: { FormModal: { template: '<div><slot /></div>' } } },
  })
  const form = w.getComponent(FormModal)
  const picker = w.getComponent(TreePicker)
  const name = w.get<HTMLInputElement>('#group-name')
  const submit = () => form.vm.$emit('submit')
  return { w, form, picker, name, submit }
}
it('add defaults shows noGroup and saves name and parent', async () => {
  const { w, form, picker, name, submit } = show()
  expect(form.attributes('title')).toBe('remoteStr.addGroup')
  expect(name.element.value).toBe('')
  expect(picker.text()).toContain('remoteStr.noGroup')
  await name.setValue('New')
  submit()
  await flushPromises()
  expect(saveGroup).toHaveBeenCalledWith({ id: '', name: 'New', parentId: NO_GROUP_VALUE })
  expect(w.emitted('saved')).toHaveLength(1)
})
it('reopen add after edit resets', async () => {
  const { w, picker, name } = show({ id: 'g2', name: 'G2', parentId: 'g' })
  expect(name.element.value).toBe('G2')
  expect(picker.props('value')).toBe('g')
  await w.setProps({ open: false })
  await w.setProps({ open: true, initial: null })
  expect(name.element.value).toBe('')
  expect(picker.text()).toContain('remoteStr.noGroup')
})
it('edit top level group shows noGroup', () => {
  const { picker, submit } = show({ id: 'g1', name: 'G', parentId: null })
  expect(picker.text()).toContain('remoteStr.noGroup')
  submit()
  expect(saveGroup).toHaveBeenCalledWith({ id: 'g1', name: 'G', parentId: NO_GROUP_VALUE })
})
it('blank name warns notFill without request', async () => {
  const { name, submit } = show()
  await name.setValue(' ')
  submit()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.notFill')
  expect(saveGroup).not.toHaveBeenCalled()
})
it('disabled values passed to picker', () => {
  expect(show().picker.props('disabledValues')).toEqual(['g2', 'g3'])
})
it('double submit saves once', async () => {
  const { picker, name, submit } = show()
  await name.setValue('New')
  picker.vm.$emit('update:value', 'g')
  submit()
  submit()
  await flushPromises()
  expect(saveGroup).toHaveBeenCalledTimes(1)
  expect(saveGroup).toHaveBeenCalledWith({ id: '', name: 'New', parentId: 'g' })
})
it('failure keeps form open', async () => {
  const { w, name, submit } = show()
  vi.mocked(saveGroup).mockRejectedValue('failure')
  await name.setValue('G')
  submit()
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith('failure')
  expect(w.emitted('saved')).toBeUndefined()
})
