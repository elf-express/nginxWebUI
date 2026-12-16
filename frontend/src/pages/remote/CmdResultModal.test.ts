import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { Modal } from 'ant-design-vue'
import { okLabel } from '../../shared/okLabel'
import CmdResultModal from './CmdResultModal.vue'

function show() {
  return mount(CmdResultModal, {
    props: { open: true, text: 'test' },
    global: { stubs: { AModal: { template: '<div><slot/><footer><slot name="footer"/></footer></div>' } } },
  })
}
it('title and single ok button', () => {
  const w = show()
  expect(w.getComponent(Modal).attributes('title')).toBe('remoteStr.cmdOver')
  expect(w.findAll('footer button').map(b => b.text())).toEqual([okLabel()])
  expect(w.get('.command-output').text()).toBe('test')
})
it('ok esc and x emit close', async () => {
  const w = show()
  await w.get('button').trigger('click')
  const modal = w.getComponent(Modal)
  expect(modal.attributes('keyboard')).toBe('true')
  modal.vm.$emit('cancel', new KeyboardEvent('keydown', { key: 'Escape' }))
  modal.vm.$emit('cancel', new MouseEvent('click'))
  expect(w.emitted('close')).toHaveLength(3)
})
