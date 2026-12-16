import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { message } from 'ant-design-vue'
import BatchInputModal from './BatchInputModal.vue'

enableAutoUnmount(afterEach)
vi.mock('ant-design-vue', async importOriginal => ({
  ...await importOriginal<typeof import('ant-design-vue')>(),
  message: { warning: vi.fn() },
}))
afterEach(() => { vi.clearAllMocks() })

function dialog(unbalancedMode: 'append' | 'keep') {
  return mount(BatchInputModal, {
    props: { open: true, unbalancedMode },
    global: { stubs: { AModal: {
      props: ['title'],
      template: '<div>{{ title }}<slot /><slot name="footer" /></div>',
    } } },
  })
}

async function submit(text: string, mode: 'append' | 'keep') {
  const wrapper = dialog(mode)
  await wrapper.get('#batch-input-text').setValue(text)
  await wrapper.get('[data-action=batch-confirm]').trigger('click')
  return wrapper
}

it('append mode warns then applies and closes', async () => {
  const wrapper = await submit('if ($a) {\nreturn 401;', 'append')
  expect(message.warning).toHaveBeenCalledWith('serverStr.batchInputUnbalanced')
  expect(wrapper.emitted('apply')).toEqual([[[{ name: 'if', value: '($a) {' }, { name: 'return', value: '401' }]]])
  expect(wrapper.emitted('close')).toEqual([[]])
})

it('keep mode warns and stays open without apply', async () => {
  const text = 'if ($a) {\nreturn 401;'
  const wrapper = await submit(text, 'keep')
  expect(message.warning).toHaveBeenCalledWith('serverStr.batchInputUnbalanced')
  expect(wrapper.emitted('apply')).toBeUndefined()
  expect(wrapper.emitted('close')).toBeUndefined()
  expect(wrapper.get('textarea').element.value).toBe(text)
})

it('blank text closes without apply', async () => {
  const wrapper = await submit('  \n ', 'append')
  expect(wrapper.emitted('apply')).toBeUndefined()
  expect(wrapper.emitted('close')).toEqual([[]])
  expect(message.warning).not.toHaveBeenCalled()
})

it('balanced text applies items', async () => {
  const wrapper = await submit('gzip on;', 'keep')
  expect(wrapper.emitted('apply')).toEqual([[[{ name: 'gzip', value: 'on' }]]])
  expect(wrapper.emitted('close')).toEqual([[]])
  expect(message.warning).not.toHaveBeenCalled()
  await wrapper.setProps({ open: false })
  await wrapper.setProps({ open: true })
  expect(wrapper.get('textarea').element.value).toBe('')
})

it('shows hint example and buttons', async () => {
  const wrapper = dialog('append')
  const example = 'proxy_set_header X-Real-IP $remote_addr\nclient_max_body_size 100m\nproxy_read_timeout 600s'
  expect(wrapper.text()).toContain('serverStr.batchInputTitle')
  expect(wrapper.get('[data-dialog=batch-input]').text()).toContain('serverStr.batchInputHint')
  expect(wrapper.get('pre').text()).toBe(example)
  expect(wrapper.get('textarea').attributes()).toMatchObject({
    'aria-label': 'serverStr.batchInputTitle', placeholder: example, rows: '10',
  })
  const buttons = wrapper.findAll('button')
  expect(buttons.map(b => b.text())).toEqual(['serverStr.batchInputConfirm', 'commonStr.close'])
  await buttons[1].trigger('click')
  expect(wrapper.emitted('close')).toEqual([[]])
})
