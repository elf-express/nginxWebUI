import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmAction } from '../../../shared/confirm'
import { ApiError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { saveDenyAllow } from '../api'
import type { DenyAllowDetail } from '../types'
import DenyAllowModal from './DenyAllowModal.vue'

vi.mock('../api', () => ({ saveDenyAllow: vi.fn() }))
vi.mock('../../../shared/confirm', { spy: true })
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.clearAllMocks()
  setMessages({})
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(saveDenyAllow).mockReset().mockResolvedValue()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const AModal = {
  props: ['open', 'title'], emits: ['cancel'],
  template: '<div v-if="open" class="dlg"><h3>{{ title }}</h3><button class="x" @click="$emit(\'cancel\')" /><slot /><footer><slot name="footer" /></footer></div>',
}
const detail = (extra: Partial<DenyAllowDetail> = {}): DenyAllowDetail => ({
  id: 'd1', name: 'bl-a', ip: '1.1.1.1\r\n2.2.2.2', sourceUrl: 'http://x/list', fetchTime: '03:00', type: 'deny', ...extra,
})
type Props = InstanceType<typeof DenyAllowModal>['$props']
const open = (props: Partial<Props> = {}) =>
  mount(DenyAllowModal, { props: { open: true, type: 'deny', detail: null, superAdmin: true, ...props }, global: { stubs: { AModal } } })
type W = ReturnType<typeof open>
const value = (w: W, id: string) => w.get<HTMLInputElement>(id).element.value
const ips = (w: W) => w.findAll('.ip-tag-text').map((el) => el.text())
const submitBtn = (w: W) => w.get<HTMLButtonElement>('[data-action=da-submit]')
async function submit(w: W) {
  await submitBtn(w).trigger('click')
  await flushPromises()
}

it('fields in order with placeholders', () => {
  const w = open()
  expect(w.get('h3').text()).toBe('commonStr.add')
  expect(w.findAll('.da-field > .da-label').map((l) => l.text())).toEqual([
    'denyAllowStr.name', 'denyAllowStr.sourceUrl', 'denyAllowStr.fetchTime', 'denyAllowStr.ipTip',
  ])
  expect(w.findAll('input:not([type=file])').map((i) => i.attributes('placeholder') ?? '')).toEqual([
    '', 'denyAllowStr.sourceUrlTip', 'denyAllowStr.fetchTimeTip', 'denyAllowStr.searchIp', 'denyAllowStr.inputPlaceholder',
  ])
  expect(w.findAll('label').map((l) => l.attributes('for'))).toEqual(['da-name', 'da-source-url', 'da-fetch-time'])
  expect(w.text()).toContain('denyAllowStr.formatHint')
  expect(w.get('.ip-tag-stats').text()).toBe('denyAllowStr.totalIps: 0')
  expect(w.get('[data-action=ip-batch-import]').text()).toBe('denyAllowStr.batchImport')
  expect(w.findAll('footer button').map((b) => b.text())).toEqual(['commonStr.submit', 'commonStr.close'])
})

it('edit prefills detail', async () => {
  const w = open({ detail: detail() })
  expect(w.get('h3').text()).toBe('commonStr.edit')
  expect([value(w, '#da-name'), value(w, '#da-source-url'), value(w, '#da-fetch-time')]).toEqual(['bl-a', 'http://x/list', '03:00'])
  expect(ips(w)).toEqual(['1.1.1.1', '2.2.2.2'])
  await submit(w)
  expect(saveDenyAllow).toHaveBeenCalledExactlyOnceWith({
    id: 'd1', type: 'deny', ip: '1.1.1.1\n2.2.2.2', name: 'bl-a', sourceUrl: 'http://x/list', fetchTime: '03:00',
  })
})

it('null detail values fall back and reopening starts clean', async () => {
  const w = open({ type: 'allow', detail: detail({ sourceUrl: null, fetchTime: null, type: null }) })
  expect([value(w, '#da-source-url'), value(w, '#da-fetch-time')]).toEqual(['', ''])
  await submit(w)
  expect(saveDenyAllow).toHaveBeenCalledWith(expect.objectContaining({ type: 'allow', sourceUrl: '', fetchTime: '' }))
  await w.get('input.ip-tag-search').setValue('2.2')
  await w.get('input.ip-tag-input').setValue('9.9')
  await w.setProps({ open: false })
  await w.setProps({ open: true, detail: null })
  expect(w.get('h3').text()).toBe('commonStr.add')
  expect([value(w, '#da-name'), value(w, 'input.ip-tag-search'), value(w, 'input.ip-tag-input')]).toEqual(['', '', ''])
  expect(ips(w)).toEqual([])
})

it('name empty shows noFill without request', async () => {
  const w = open({ detail: detail({ name: '' }) })
  await submit(w)
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('serverStr.noFill')
  expect(saveDenyAllow).not.toHaveBeenCalled()
})

it('empty list shows emptyList without request', async () => {
  const w = open()
  await w.get('#da-name').setValue('bl-a')
  await w.get('#da-source-url').setValue('  ')
  await submit(w)
  expect(message.warning).toHaveBeenCalledExactlyOnceWith('denyAllowStr.emptyList')
  expect(saveDenyAllow).not.toHaveBeenCalled()
  // 只有來源 URL 就放行，由後端即時抓
  await w.get('#da-source-url').setValue('http://x/list')
  await submit(w)
  expect(saveDenyAllow).toHaveBeenCalledWith(expect.objectContaining({ ip: '', sourceUrl: 'http://x/list' }))
})

it('invalid fetch time shows tip without request', async () => {
  const w = open({ detail: detail({ ip: '1.1.1.1\nbad' }) })
  expect(w.find('.da-fetch-time-error').exists()).toBe(false)
  for (const raw of ['25:00', '3：00']) {
    await w.get('#da-fetch-time').setValue(raw)
    expect(w.find('.da-fetch-time-error').exists()).toBe(false)
    await submit(w)
    expect(w.get('.da-fetch-time-error').text()).toBe('denyAllowStr.fetchTimeTip')
  }
  expect(confirmAction).not.toHaveBeenCalled()
  expect(saveDenyAllow).not.toHaveBeenCalled()
})

it('invalid ips confirm with count then submit', async () => {
  const w = open({ detail: detail({ ip: '1.1.1.1\nbad' }) })
  await submit(w)
  expect(confirmAction).toHaveBeenCalledExactlyOnceWith('denyAllowStr.invalidWarn', expect.any(Function), [1])
  const config = vi.mocked(Modal.confirm).mock.calls[0][0]
  expect(config).toMatchObject({ okText: 'commonStr.submit', cancelText: 'commonStr.close' })
  expect(saveDenyAllow).not.toHaveBeenCalled()
  await config.onOk!()
  expect(saveDenyAllow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ip: '1.1.1.1\nbad' }))
  expect(w.emitted('saved')).toHaveLength(1)
})

it('pending input included in ip', async () => {
  const w = open()
  await w.get('#da-name').setValue('bl-a')
  await w.get('input.ip-tag-input').setValue('1.2.3.4')
  await submit(w)
  expect(message.warning).not.toHaveBeenCalled()
  expect(saveDenyAllow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ip: '1.2.3.4' }))
})

it('submitting disables and sends once', async () => {
  let done!: () => void
  vi.mocked(saveDenyAllow).mockReturnValue(new Promise<void>((resolve) => { done = resolve }))
  const w = open({ detail: detail() })
  void submitBtn(w).trigger('click')
  void submitBtn(w).trigger('click')
  await flushPromises()
  expect(saveDenyAllow).toHaveBeenCalledTimes(1)
  expect(submitBtn(w).element.disabled).toBe(true)
  // 送出中不能關窗：否則結果回來時會關掉之後開的另一個對話框
  await w.get('.x').trigger('click')
  expect(w.emitted('close')).toBeUndefined()
  done()
  await flushPromises()
  expect(submitBtn(w).element.disabled).toBe(false)
  expect(w.emitted('saved')).toHaveLength(1)
})

it('two pending confirms send once', async () => {
  vi.mocked(saveDenyAllow).mockReturnValue(new Promise(() => {}))
  const w = open({ detail: detail({ ip: 'bad' }) })
  await submit(w)
  await submit(w)
  for (const [config] of vi.mocked(Modal.confirm).mock.calls) void config.onOk!()
  await flushPromises()
  expect(saveDenyAllow).toHaveBeenCalledTimes(1)
})

const pressConfirm = async (index: number) => {
  await vi.mocked(Modal.confirm).mock.calls[index][0].onOk!()
  await flushPromises()
}

it.each([[0, 1], [1, 0]])('stacked confirms send once after success (confirm %i first)', async (first, second) => {
  const w = open({ detail: detail({ ip: 'bad' }) })
  await submit(w)
  await submit(w)
  expect(Modal.confirm).toHaveBeenCalledTimes(2)
  await pressConfirm(first)
  expect(w.emitted('saved')).toHaveLength(1)
  await pressConfirm(second)
  expect(saveDenyAllow).toHaveBeenCalledTimes(1)
  expect(w.emitted('saved')).toHaveLength(1)
})

it.each([[0, 1], [1, 0]])('stacked confirm stays dead after failure but resubmit works (confirm %i first)', async (first, second) => {
  vi.mocked(saveDenyAllow).mockRejectedValueOnce(new ApiError('', 500))
  const w = open({ detail: detail({ ip: 'bad' }) })
  await submit(w)
  await submit(w)
  await pressConfirm(first)
  expect(message.error).toHaveBeenCalledTimes(1)
  await pressConfirm(second)
  expect(saveDenyAllow).toHaveBeenCalledTimes(1)
  await submit(w)
  await pressConfirm(2)
  expect(saveDenyAllow).toHaveBeenCalledTimes(2)
  expect(w.emitted('saved')).toHaveLength(1)
})

it('cancelled confirm allows submitting again', async () => {
  const w = open({ detail: detail({ ip: 'bad' }) })
  await submit(w)
  // 取消＝不呼叫 onOk
  expect(submitBtn(w).element.disabled).toBe(false)
  await submit(w)
  await pressConfirm(1)
  expect(saveDenyAllow).toHaveBeenCalledTimes(1)
  expect(w.emitted('saved')).toHaveLength(1)
})

it('cancelling the top confirm keeps the one below usable', async () => {
  const w = open({ detail: detail({ ip: 'bad' }) })
  await submit(w)
  await submit(w)
  await pressConfirm(0)
  expect(saveDenyAllow).toHaveBeenCalledTimes(1)
})

it('confirm left over from a closed dialog does not send', async () => {
  const w = open({ detail: detail({ ip: 'bad' }) })
  await submit(w)
  await w.setProps({ open: false })
  await pressConfirm(0)
  await w.setProps({ open: true, detail: null })
  await pressConfirm(0)
  expect(saveDenyAllow).not.toHaveBeenCalled()
})

it('backend msg shown literally', async () => {
  const msg = '<img src=x onerror=window.__x=1>'
  vi.mocked(saveDenyAllow).mockRejectedValue(new ApiError(msg))
  const w = open({ detail: detail() })
  await submit(w)
  expect(message.error).toHaveBeenCalledExactlyOnceWith(msg)
  expect(document.querySelector('img')).toBeNull()
  expect(w.find('img').exists()).toBe(false)
  expect(w.find('.dlg').exists()).toBe(true)
  expect(w.emitted('saved')).toBeUndefined()
  expect(w.emitted('close')).toBeUndefined()
  expect(submitBtn(w).element.disabled).toBe(false)
})

it('http error shows errorInfo', async () => {
  vi.mocked(saveDenyAllow).mockRejectedValue(new ApiError('', 500))
  const w = open({ detail: detail() })
  await submit(w)
  expect(message.error).toHaveBeenCalledExactlyOnceWith('commonStr.errorInfo')
  expect(w.emitted('saved')).toBeUndefined()
})

it('success emits saved with padded fetch time', async () => {
  const w = open({ type: 'allow' })
  await w.get('#da-name').setValue('wl-a')
  await w.get('#da-fetch-time').setValue('3:00')
  await w.get('input.ip-tag-input').setValue('1.1.1.1')
  await w.get('input.ip-tag-input').trigger('keydown', { key: 'Enter' })
  await submit(w)
  expect(saveDenyAllow).toHaveBeenCalledExactlyOnceWith({
    id: '', type: 'allow', ip: '1.1.1.1', name: 'wl-a', sourceUrl: '', fetchTime: '03:00',
  })
  expect(w.emitted('saved')).toHaveLength(1)
})

it('readonly only close button', async () => {
  const w = open({ detail: detail(), superAdmin: false })
  expect(w.get('h3').text()).toBe('commonStr.edit')
  for (const i of w.findAll<HTMLInputElement>('input')) expect(i.element.disabled).toBe(true)
  expect(ips(w)).toEqual(['1.1.1.1', '2.2.2.2'])
  expect(w.findAll('.ip-tag button')).toHaveLength(0)
  expect(w.find('[data-action=ip-batch-import]').exists()).toBe(false)
  expect(w.findAll('footer button').map((b) => b.text())).toEqual(['commonStr.close'])
  await w.get('footer button').trigger('click')
  expect(w.emitted('close')).toHaveLength(1)
})

it('real dialog is capped to the viewport and gone after close', async () => {
  // jsdom 不支援偽元素的 getComputedStyle（antd 量捲軸寬度時會用到）
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  const w = mount(DenyAllowModal, { props: { open: true, type: 'deny', detail: detail(), superAdmin: true } })
  await flushPromises()
  expect(document.querySelector<HTMLElement>('.ant-modal')!.style.maxWidth).toBe('90vw')
  expect(document.querySelector('.ant-modal-title')!.textContent).toBe('commonStr.edit')
  await w.setProps({ open: false })
  expect(document.querySelector('.ant-modal')).toBeNull()
})
