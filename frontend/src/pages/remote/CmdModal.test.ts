import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, Select, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmAction } from '../../shared/confirm'
import TreePicker from '../../shared/components/TreePicker.vue'
import { fetchCmdTree, runCmd } from './opsApi'
import CmdModal from './CmdModal.vue'
import CmdResultModal from './CmdResultModal.vue'

vi.mock('./opsApi')
vi.mock('../../shared/confirm')
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.mocked(fetchCmdTree).mockResolvedValue([{ name: 'A', value: 'A' }, { name: 'E', value: 'E', children: [] }])
  vi.mocked(runCmd).mockResolvedValue('out')
})
async function show(ids = ['A']) {
  const w = mount(CmdModal, {
    props: { open: true, startCmds: ['nginx'], stopCmds: ['nginx -s stop'] },
    global: { stubs: {
      AModal: { template: '<div><slot/><footer><slot name="footer"/></footer></div>' },
      ASelect: { template: '<div><slot/></div>' },
      ASelectOptGroup: { template: '<div><slot/></div>' },
      ASelectOption: { template: '<option><slot/></option>' },
      CmdResultModal: true,
    } },
  })
  await flushPromises()
  const picker = w.getComponent(TreePicker)
  picker.vm.$emit('update:value', ids)
  const select = w.getComponent(Select)
  async function choose(cmd: string) {
    select.vm.$emit('update:value', cmd)
    await flushPromises()
  }
  const submit = () => w.get('footer .ant-btn-primary').trigger('click')
  return { w, picker, select, choose, submit }
}
it('options include fixed and nginx groups', async () => {
  const { select } = await show()
  expect(select.findAll('option').map(o => [o.attributes('value'), o.text()])).toEqual([
    ['check', 'remoteStr.check'], ['replace', 'remoteStr.replace'], ['reload', 'remoteStr.reload'],
    ['startNginx nginx', 'nginx'], ['stopNginx nginx -s stop', 'nginx -s stop'],
  ])
  expect(select.findAll('[label]').map(g => g.attributes('label'))).toEqual(['remoteStr.nginxStart', 'remoteStr.nginxStop'])
})
it('interval only for reload', async () => {
  const { w, submit, choose } = await show()
  expect(w.find('#cmd-interval').exists()).toBe(false)
  await submit()
  expect(runCmd).toHaveBeenCalledWith(['A'], 'check', undefined)
  await choose('reload')
  expect(w.get<HTMLInputElement>('#cmd-interval').element.value).toBe('1')
})
it.each(['1.5', '-1', '61', ''])('interval rejects decimal and range (%s)', async value => {
  const { w, choose, submit } = await show()
  await choose('reload')
  await w.get('#cmd-interval').setValue(value)
  await submit()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.intervalRange')
  expect(runCmd).not.toHaveBeenCalled()
})
it('intervalTrimmedAndFullWidthRejected', async () => {
  const { w, choose, submit } = await show()
  await choose('reload')
  await w.get('#cmd-interval').setValue('２')
  await submit()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.intervalRange')
  expect(runCmd).not.toHaveBeenCalled()
  await w.get('#cmd-interval').setValue(' 2 ')
  await submit()
  expect(runCmd).toHaveBeenCalledWith(['A'], 'reload', '2')
})
it.each([['no server', []], ['empty group', ['E']]] as const)('%s warns noSelect', async (_, ids) => {
  await (await show([...ids])).submit()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.noSelect')
  expect(runCmd).not.toHaveBeenCalled()
})
it('commands run without confirm', async () => {
  const { choose, submit } = await show()
  for (const cmd of ['check', 'replace', 'reload', 'startNginx nginx']) {
    await choose(cmd)
    await submit()
    await flushPromises()
    expect(runCmd).toHaveBeenLastCalledWith(['A'], cmd, cmd === 'reload' ? '1' : undefined)
  }
  expect(runCmd).toHaveBeenCalledTimes(4)
  expect(confirmAction).not.toHaveBeenCalled()
})
it('reopen clears selection and refetches', async () => {
  const { w } = await show()
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  await flushPromises()
  expect(fetchCmdTree).toHaveBeenCalledTimes(2)
  expect(w.getComponent(TreePicker).props('value')).toEqual([])
})
it('double submit sends once', async () => {
  const { submit } = await show()
  await Promise.all([submit(), submit()])
  expect(runCmd).toHaveBeenCalledTimes(1)
})
it('result opens in separate modal and keeps selection', async () => {
  const { picker, submit, w } = await show()
  await submit()
  await flushPromises()
  const result = w.getComponent(CmdResultModal)
  expect(result.props()).toMatchObject({ open: true, text: 'out' })
  result.vm.$emit('close')
  await flushPromises()
  expect(result.props('open')).toBe(false)
  expect(picker.props('value')).toEqual(['A'])
  expect(w.emitted('close')).toBeUndefined()
})

it('escape before focus reaches the result closes only the result', async () => {
  const { picker, submit, w } = await show()
  await submit()
  await flushPromises()
  w.getComponent(Modal).vm.$emit('cancel', new KeyboardEvent('keydown', { key: 'Escape' }))
  await flushPromises()
  expect(w.getComponent(CmdResultModal).props('open')).toBe(false)
  expect(w.emitted('close')).toBeUndefined()
  expect(picker.props('value')).toEqual(['A'])
})

it('servers run in tick order', async () => {
  vi.mocked(fetchCmdTree).mockResolvedValue([
    { name: 'local', value: 'local' },
    { name: 'G', value: 'G', children: [{ name: 'B', value: 'B' }, { name: 'C', value: 'C' }] },
    { name: 'A', value: 'A' },
  ])
  const { picker, submit } = await show([])
  // TreePicker always emits tree order: tick A, local and group G, then untick and re-tick local.
  for (const ids of [['A'], ['local', 'A'], ['local', 'B', 'C', 'A'], ['B', 'C', 'A'], ['local', 'B', 'C', 'A']]) {
    picker.vm.$emit('update:value', ids)
  }
  await flushPromises()
  await submit()
  expect(vi.mocked(runCmd).mock.calls).toEqual([[['A', 'B', 'C', 'local'], 'check', undefined]])
  expect(picker.props('value')).toEqual(['local', 'B', 'C', 'A'])
})
