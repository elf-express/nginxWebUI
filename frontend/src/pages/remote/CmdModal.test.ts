import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, Select, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmAction } from '../../shared/confirm'
import TreePicker from '../../shared/components/TreePicker.vue'
import { setMessages } from '../../shared/i18n'
import type { CmdOutcome } from './cmdOutcome'
import { fetchCmdTree, runCmd } from './opsApi'
import CmdModal from './CmdModal.vue'

vi.mock('./opsApi')
vi.mock('../../shared/confirm')
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  setMessages({})
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.mocked(fetchCmdTree).mockResolvedValue([{ name: 'A', value: 'A' }, { name: 'E', value: 'E', children: [] }])
  vi.mocked(runCmd).mockResolvedValue({ kind: 'received', text: 'out' })
})
async function show(ids = ['A'], attachTo?: HTMLElement) {
  const w = mount(CmdModal, {
    attachTo,
    props: { open: true, startCmds: ['nginx'], stopCmds: ['nginx -s stop'] },
    global: { stubs: {
      AModal: { template: '<div><header><slot name="title"/></header><slot/><footer><slot name="footer"/></footer></div>' },
      ASelect: { template: '<div><slot/></div>' },
      ASelectOptGroup: { template: '<div><slot/></div>' },
      ASelectOption: { template: '<option><slot/></option>' },
    } },
  })
  await flushPromises()
  // 結果步驟會卸載步驟 1 的控制項，每次都重新取得
  const picker = () => w.getComponent(TreePicker)
  const select = () => w.getComponent(Select)
  picker().vm.$emit('update:value', ids)
  async function choose(cmd: string) {
    select().vm.$emit('update:value', cmd)
    await flushPromises()
  }
  const submit = () => w.get('footer .ant-btn-primary').trigger('click')
  const footer = () => w.findAll('footer button').map(b => b.text())
  async function press(label: string) {
    await w.findAll('footer button').find(b => b.text() === label)!.trigger('click')
    await flushPromises()
  }
  const again = () => press('remoteStr.runAgain')
  const title = () => w.get('header [tabindex="-1"]')
  return { w, picker, select, choose, submit, footer, press, again, title }
}
it('options include fixed and nginx groups', async () => {
  const select = (await show()).select()
  expect(select.findAll('option').map(o => [o.attributes('value'), o.text()])).toEqual([
    ['check', 'remoteStr.check'], ['replace', 'remoteStr.replace'], ['reload', 'remoteStr.reload'],
    ['startNginx nginx', 'nginx'], ['stopNginx nginx -s stop', 'nginx -s stop'],
  ])
  expect(select.findAll('[label]').map(g => g.attributes('label'))).toEqual(['remoteStr.nginxStart', 'remoteStr.nginxStop'])
})
it('interval only for reload', async () => {
  const { w, submit, choose, again } = await show()
  expect(w.find('#cmd-interval').exists()).toBe(false)
  await submit()
  expect(runCmd).toHaveBeenCalledWith(['A'], 'check', undefined)
  await flushPromises()
  await again()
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
  const { choose, submit, again } = await show()
  const cmds = ['check', 'replace', 'reload', 'startNginx nginx', 'stopNginx nginx -s stop']
  for (const [i, cmd] of cmds.entries()) {
    await choose(cmd)
    await submit()
    await flushPromises()
    expect(runCmd).toHaveBeenCalledTimes(i + 1)
    expect(runCmd).toHaveBeenLastCalledWith(['A'], cmd, cmd === 'reload' ? '1' : undefined)
    await again()
    expect(runCmd).toHaveBeenCalledTimes(i + 1)
  }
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
it('reopen after a result starts at step 1', async () => {
  const { w, submit } = await show()
  await submit()
  await flushPromises()
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  await flushPromises()
  expect(w.find('#cmd-select').exists()).toBe(true)
  expect(w.find('.command-output').exists()).toBe(false)
})
it('double submit sends once', async () => {
  const { submit } = await show()
  await Promise.all([submit(), submit()])
  expect(runCmd).toHaveBeenCalledTimes(1)
})
it('result replaces step 1 in the same modal and keeps selection', async () => {
  const { w, picker, choose, submit, footer, again, title } = await show()
  await choose('replace')
  await submit()
  await flushPromises()
  expect(w.findAllComponents(Modal)).toHaveLength(1)
  expect(title().text()).toBe('remoteStr.cmdResult')
  expect(w.find('#cmd-select').exists()).toBe(false)
  expect(w.get('.command-output').text()).toBe('out')
  expect(footer()).toEqual(['remoteStr.runAgain', 'commonStr.close'])
  await again()
  expect(title().text()).toBe('remoteStr.cmdOver')
  expect(w.find('.command-output').exists()).toBe(false)
  expect(picker().props('value')).toEqual(['A'])
  expect(w.get('#cmd-select').attributes('value')).toBe('replace')
  expect(runCmd).toHaveBeenCalledTimes(1)
  expect(w.emitted('close')).toBeUndefined()
})

const sentences = {
  'remoteStr.resultRejected': 'rejected: {0}',
  'remoteStr.resultReceived': 'received',
  'remoteStr.resultUnknown': 'unknown: {0}',
  'remoteStr.resultRejectedPlain': 'rejected.',
  'remoteStr.resultUnknownPlain': 'unknown.',
}
const outcomes: [string, CmdOutcome, string, string, boolean][] = [
  ['rejected', { kind: 'rejected', msg: '無權操作此節點' }, 'alert', 'rejected: 無權操作此節點', false],
  ['rejected without msg', { kind: 'rejected', msg: '' }, 'alert', 'rejected.', false],
  ['received', { kind: 'received', text: '無權操作此節點' }, 'status', 'received', true],
  ['received empty', { kind: 'received', text: '' }, 'status', 'received', true],
  ['unknown', { kind: 'unknown', msg: 'boom' }, 'alert', 'unknown: boom', false],
  ['unknown without msg', { kind: 'unknown', msg: '' }, 'alert', 'unknown.', false],
]
it.each(outcomes)('%s result', async (_, outcome, role, sentence, hasOutput) => {
  setMessages(sentences)
  vi.mocked(runCmd).mockResolvedValue(outcome)
  const { w, submit } = await show()
  await submit()
  await flushPromises()
  expect(w.findAll('[role="alert"], [role="status"]')).toHaveLength(1)
  expect(w.get(`[role="${role}"]`).text()).toBe(sentence)
  expect(w.find('.command-output').exists()).toBe(hasOutput)
  if (outcome.kind === 'received') expect(w.get('.command-output').text()).toBe(outcome.text)
  expect(runCmd).toHaveBeenCalledTimes(1)
})

it('focus moves to the dialog title after sending and after run again', async () => {
  const { submit, again, title } = await show(['A'], document.body)
  await submit()
  await flushPromises()
  expect(document.activeElement).toBe(title().element)
  ;(document.activeElement as HTMLElement).blur()
  await again()
  expect(document.activeElement).toBe(title().element)
})

it('escape or the footer close button on the result closes the whole dialog', async () => {
  const { w, submit, press } = await show()
  await submit()
  await flushPromises()
  w.getComponent(Modal).vm.$emit('cancel', new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(w.emitted('close')).toHaveLength(1)
  await press('commonStr.close')
  expect(w.emitted('close')).toHaveLength(2)
})

it('mouse cancel on the result closes the dialog once without resending', async () => {
  const { w, submit } = await show()
  await submit()
  await flushPromises()
  w.getComponent(Modal).vm.$emit('cancel', new MouseEvent('click'))
  await flushPromises()
  expect(w.emitted('close')).toHaveLength(1)
  expect(runCmd).toHaveBeenCalledTimes(1)
})

it('a reply from before reopening does not replace step 1', async () => {
  let reply!: (outcome: CmdOutcome) => void
  vi.mocked(runCmd).mockReturnValue(new Promise(resolve => { reply = resolve }))
  const { w, submit } = await show()
  await submit()
  await w.setProps({ open: false })
  await w.setProps({ open: true })
  await flushPromises()
  reply({ kind: 'received', text: 'old' })
  await flushPromises()
  expect(w.find('#cmd-select').exists()).toBe(true)
  expect(w.find('.command-output').exists()).toBe(false)
})

async function output(text: string) {
  vi.mocked(runCmd).mockResolvedValue({ kind: 'received', text })
  const { w, submit } = await show()
  await submit()
  await flushPromises()
  return { w, out: w.get('.command-output') }
}
it('output stays plain text', async () => {
  const { out } = await output('<img src=x> &lt;b&gt;')
  expect(out.element.textContent).toContain('<img src=x>')
  expect(out.element.textContent).toContain('<b>')
  expect(out.element.textContent).not.toContain('&lt;b&gt;')
  expect(out.findAll('img')).toHaveLength(0)
  expect(out.findAll('b')).toHaveLength(0)
})
it('escaped local and node mix', async () => {
  const local = "<span class='blue'>nginx -t -c /h/temp/nginx.conf</span><br>Verify FAIL<br>nginx: [emerg] unknown directive &quot;foo&quot; &lt;img src=x onerror=window.__x=1&gt;<br>"
  const node = "<span class='blue'>10.0.0.2:8080> </span><span class='blue'>nginx -t</span><br>Verify success<br>ok<br>"
  const { w, out } = await output("<span class='blue'>本機> </span>" + local + '<br>' + node)
  expect(out.text()).toContain('unknown directive "foo" <img src=x onerror=window.__x=1>')
  expect(out.text()).toContain('Verify success')
  expect(out.text()).not.toContain('&lt;')
  expect(out.text()).not.toContain('&quot;')
  expect(out.find('img').exists()).toBe(false)
  expect(w.findAll('.command-output-em').map(e => e.element.textContent)).toEqual(['本機> ', 'nginx -t -c /h/temp/nginx.conf', '10.0.0.2:8080> ', 'nginx -t'])
})

it('servers run in tick order', async () => {
  vi.mocked(fetchCmdTree).mockResolvedValue([
    { name: 'local', value: 'local' },
    { name: 'G', value: 'G', children: [{ name: 'B', value: 'B' }, { name: 'C', value: 'C' }] },
    { name: 'A', value: 'A' },
  ])
  const { picker, submit, again } = await show([])
  // TreePicker always emits tree order: tick A, local and group G, then untick and re-tick local.
  for (const ids of [['A'], ['local', 'A'], ['local', 'B', 'C', 'A'], ['B', 'C', 'A'], ['local', 'B', 'C', 'A']]) {
    picker().vm.$emit('update:value', ids)
  }
  await flushPromises()
  await submit()
  expect(vi.mocked(runCmd).mock.calls).toEqual([[['A', 'B', 'C', 'local'], 'check', undefined]])
  await flushPromises()
  await again()
  expect(picker().props('value')).toEqual(['local', 'B', 'C', 'A'])
  expect(runCmd).toHaveBeenCalledTimes(1)
})
