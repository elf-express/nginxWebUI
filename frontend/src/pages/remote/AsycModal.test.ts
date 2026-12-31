import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { CheckboxGroup, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmAction } from '../../shared/confirm'
import TreePicker from '../../shared/components/TreePicker.vue'
import { fetchCmdTree, runAsyc } from './opsApi'
import AsycModal from './AsycModal.vue'

vi.mock('./opsApi', { spy: true })
vi.mock('../../shared/confirm')
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.mocked(fetchCmdTree).mockResolvedValue([
    { name: 'Local', value: 'local' }, { name: 'Empty', value: 'E', children: [] },
    { name: 'Group', value: 'G', children: [
      { name: 'A', value: 'A' }, { name: 'G2', value: 'G2', children: [{ name: 'B', value: 'B' }] },
    ] },
  ])
  vi.mocked(runAsyc).mockResolvedValue({ ok: true })
})
async function show(targets = ['A'], data = ['basic']) {
  const w = mount(AsycModal, {
    props: { open: true },
    global: { stubs: { AModal: { template: '<div><slot/><footer><slot name="footer"/></footer></div>' } } },
  })
  await flushPromises()
  const [source, dest] = w.findAllComponents(TreePicker)
  source.vm.$emit('update:value', 'local')
  dest.vm.$emit('update:value', targets)
  const checks = w.getComponent(CheckboxGroup)
  checks.vm.$emit('update:value', data)
  await flushPromises()
  const submit = () => w.get('footer .ant-btn-primary').trigger('click')
  const run = () => vi.mocked(confirmAction).mock.calls[0][1]()
  async function reopen() {
    await w.setProps({ open: false })
    await w.setProps({ open: true })
    await flushPromises()
  }
  return { w, source, dest, checks, submit, run, reopen }
}
it('fetches tree once per open', async () => {
  const { reopen } = await show()
  expect(fetchCmdTree).toHaveBeenCalledTimes(1)
  await reopen()
  expect(fetchCmdTree).toHaveBeenCalledTimes(2)
})
it('source group not selectable', async () => {
  const { source, dest } = await show()
  expect(source.props('treeData')[2].selectable).toBe(false)
  expect(dest.props('treeData')[2].selectable).toBe(true)
})
it('select all toggles and shows indeterminate', async () => {
  const { w, checks } = await show([], [])
  const toggle = w.get('footer input')
  await toggle.setValue(true)
  expect(checks.props('value')).toHaveLength(9)
  await toggle.setValue(false)
  expect(checks.props('value')).toEqual([])
  checks.vm.$emit('update:value', ['http', 'basic'])
  await flushPromises()
  expect(w.find('footer .ant-checkbox-indeterminate').exists()).toBe(true)
})
it.each([
  ['group target sends nested servers only', ['G']],
  ['group and its child counted once', ['G', 'A']],
] as const)('%s', async (_, ids) => {
  const { submit, run } = await show([...ids])
  await submit()
  expect(confirmAction).toHaveBeenCalledWith('remoteStr.asycConfirm', expect.any(Function), ['remoteStr.dataBasic', 2])
  await run()
  expect(runAsyc).toHaveBeenCalledWith('local', ['A', 'B'], ['basic'])
})
it.each([
  ['empty group target warns noChoice', ['E'], ['basic'], 'noChoice'],
  ['no data warns noData', ['A'], [], 'noData'],
  ['same server warns', ['local'], ['basic'], 'asycSameServer'],
] as const)('%s', async (_, ids, data, key) => {
  await (await show([...ids], [...data])).submit()
  expect(message.warning).toHaveBeenCalledWith('remoteStr.' + key)
  expect(confirmAction).not.toHaveBeenCalled()
  expect(runAsyc).not.toHaveBeenCalled()
})
it('confirm args list names and count', async () => {
  await (await show(['A'], ['basic', 'http'])).submit()
  expect(confirmAction).toHaveBeenCalledWith('remoteStr.asycConfirm', expect.any(Function),
    ['remoteStr.dataBasic, remoteStr.dataHttp', 1])
})
it('success keeps dialog and checks', async () => {
  const { submit, run, w, checks, dest } = await show()
  await submit()
  await run()
  expect(message.success).toHaveBeenCalledWith('remoteStr.asycSuccess')
  expect(w.emitted('close')).toBeUndefined()
  expect(checks.props('value')).toEqual(['basic'])
  expect(dest.props('value')).toEqual(['A'])
})
it('failure shows alert with literal alias', async () => {
  const descr = '<img src=x onerror=alert(1)>'
  vi.mocked(runAsyc).mockResolvedValue({ ok: false, msg: 'oops', failed: [{ id: 'A', ip: 'a', port: 80, descr }] })
  const { submit, run, w } = await show()
  await submit()
  await run()
  expect(w.get('.ant-alert-error li').text()).toBe('a:80 ' + descr)
  expect(w.find('img').exists()).toBe(false)
  expect(w.emitted('close')).toBeUndefined()
})
it('failure shows the reason as plain characters', async () => {
  const msg = 'a:80 (unexpected &quot;}&quot; in &lt;b&gt;x&lt;/b&gt; &amp;lt;)'
  vi.mocked(runAsyc).mockResolvedValue({ ok: false, msg, failed: [] })
  const { submit, run, w } = await show()
  await submit()
  await run()
  expect(w.get('.ant-alert-error').text()).toContain('a:80 (unexpected "}" in <b>x</b> &lt;)')
  expect(w.find('b').exists()).toBe(false)
})
it('double submit sends once', async () => {
  const { submit, run } = await show()
  await submit()
  await Promise.all([run(), run()])
  expect(runAsyc).toHaveBeenCalledTimes(1)
})
it('reopen prunes vanished values', async () => {
  const { reopen, w } = await show(['A', 'B'])
  vi.mocked(fetchCmdTree).mockResolvedValue([{ name: 'B', value: 'B' }])
  await reopen()
  const [source, dest] = w.findAllComponents(TreePicker)
  expect(source.props('value')).toBeUndefined()
  expect(dest.props('value')).toEqual(['B'])
})
it.each([
  ['success', () => Promise.resolve({ ok: true as const })],
  ['partial failure', () => Promise.resolve({ ok: false as const, msg: 'oops', failed: [] })],
  ['request error', () => Promise.reject(new Error('failed'))],
])('%s emits done once and keeps the dialog open', async (_, result) => {
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(vi.fn())
  vi.mocked(runAsyc).mockImplementation(result)
  const { submit, run, w } = await show()
  await submit()
  expect(w.emitted('done')).toBeUndefined()
  await run()
  expect(w.emitted('done')).toHaveLength(1)
  expect(w.emitted('close')).toBeUndefined()
})
it('done waits for the sync to finish', async () => {
  let finish!: () => void
  vi.mocked(runAsyc).mockReturnValue(new Promise(resolve => { finish = () => resolve({ ok: true }) }))
  const { submit, run, w } = await show()
  await submit()
  const running = run()
  await flushPromises()
  expect(w.emitted('done')).toBeUndefined()
  finish()
  await running
  expect(w.emitted('done')).toHaveLength(1)
})
it('failed checks do not emit done', async () => {
  const { submit, w } = await show(['A'], [])
  await submit()
  expect(message.warning).toHaveBeenCalled()
  expect(w.emitted('done')).toBeUndefined()
})
