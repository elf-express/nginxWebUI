import { flushPromises, mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import RunCmdModal from './RunCmdModal.vue'
import { cmdOptions } from './runCmd'

const options = cmdOptions('cmdStop', { nginxPath: 'conf', nginxExe: 'nginx', nginxDir: '' })
function show() {
  return mount(RunCmdModal, {
    props: { open: true, type: 'cmdStop', options, initial: options[1].id },
    global: { stubs: { AModal: { template: '<div><slot/><slot name="footer"/></div>' } } },
  })
}
it('options as labelled radios', () => {
  const w = show()
  expect(w.findAll('label').map(label => label.text())).toEqual(options.map(option => option.label))
  expect(w.findAll('input[type=radio]')).toHaveLength(options.length)
})
it('initial selected', () => {
  expect(show().get<HTMLInputElement>('input:checked').element.value).toBe(options[1].id)
})
it('submit emits option', async () => {
  const w = show()
  await w.findAll('input')[2].setValue()
  await flushPromises()
  await w.findAll('button').find(button => button.text() === 'commonStr.submit')!.trigger('click')
  expect(w.emitted('submit')).toEqual([[options[2]]])
})
it('close emits', async () => {
  const w = show()
  await w.findAll('button').find(button => button.text() === 'commonStr.close')!.trigger('click')
  expect(w.emitted('close')).toHaveLength(1)
})
