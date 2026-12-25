import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMessages } from '../../../shared/i18n'
import { tagsFromStored, type IpTag } from '../ipTags'
import BatchImportModal from './BatchImportModal.vue'
import IpTagEditor from './IpTagEditor.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  setMessages({
    'denyAllowStr.matchedCount': '({0} matched)', 'denyAllowStr.removeIp': 'Remove {0}', 'denyAllowStr.importedCount': 'Imported {0} IPs',
  })
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const AModal = { props: ['open', 'title'], template: '<div v-if="open"><h3>{{ title }}</h3><slot /><footer><slot name="footer" /></footer></div>' }
function editor(stored = '', readonly = false) {
  const w = mount(IpTagEditor, {
    props: {
      tags: tagsFromStored(stored), readonly,
      'onUpdate:tags': (tags: IpTag[]) => { void w.setProps({ tags }) },
    },
    global: { stubs: { AModal } },
  })
  return w
}
type W = ReturnType<typeof editor>
const input = (w: W) => w.get<HTMLInputElement>('input.ip-tag-input')
const search = (w: W) => w.get<HTMLInputElement>('input.ip-tag-search')
const stats = (w: W) => w.get('.ip-tag-stats').text().replace(/\s+/g, ' ')
const ips = (w: W, cls = 'ip-tag') => w.findAll(`.${cls} .ip-tag-text`).map((el) => el.text())
async function press(w: W, value: string, key = 'Enter', extra: KeyboardEventInit = {}) {
  await input(w).setValue(value)
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
  input(w).element.dispatchEvent(event)
  await flushPromises()
  return event
}

it('enter adds valid tag', async () => {
  const w = editor()
  expect(w.get('.ip-tag-empty').text()).toBe('denyAllowStr.inputPlaceholder')
  const event = await press(w, '1.1.1.1')
  expect(ips(w, 'ip-tag-valid')).toEqual(['1.1.1.1'])
  expect(ips(w, 'ip-tag-invalid')).toEqual([])
  expect(stats(w)).toBe('denyAllowStr.totalIps: 1')
  expect(input(w).element.value).toBe('')
  expect(event.defaultPrevented).toBe(true)
  expect(w.find('.ip-tag-empty').exists()).toBe(false)
})

it('comma adds and splits multiple', async () => {
  const w = editor('1.1.1.1')
  await press(w, '2.2.2.2,3.3.3.3;4.4.4.4')
  expect(ips(w, 'ip-tag-valid')).toEqual(['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4'])
  const event = await press(w, '5.5.5.5', ',')
  expect(event.defaultPrevented).toBe(true)
  expect(ips(w)).toContain('5.5.5.5')
  expect((await press(w, '6.6.6.6', '6')).defaultPrevented).toBe(false)
  expect(ips(w)).not.toContain('6.6.6.6')
})

it('invalid tag styled and counted', async () => {
  const w = editor('1.1.1.1\n2.2.2.2\n3.3.3.3\n4.4.4.4')
  expect(stats(w)).toBe('denyAllowStr.totalIps: 4')
  await press(w, '999.1.1.1', ',')
  expect(ips(w, 'ip-tag-invalid')).toEqual(['999.1.1.1'])
  expect(stats(w)).toBe('denyAllowStr.totalIps: 5 denyAllowStr.invalidIps: 1')
  expect(w.get('.ip-tag-invalid-count').text()).toBe('denyAllowStr.invalidIps: 1')
})

it('paste splits after 50ms', async () => {
  vi.useFakeTimers()
  const w = editor()
  // 單行輸入框不會留下換行：瀏覽器貼上 '5.5.5.5\n6.6.6.6' 時把換行換成空白
  const paste = async (text: string) => {
    await input(w).trigger('paste')
    await input(w).setValue(text.replace(/\n/g, ' '))
  }
  await paste('5.5.5.5\n6.6.6.6')
  await vi.advanceTimersByTimeAsync(49)
  expect(ips(w)).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(ips(w)).toEqual(['5.5.5.5', '6.6.6.6'])
  expect(input(w).element.value).toBe('')
  await paste('7.7.7.7')
  await vi.advanceTimersByTimeAsync(60)
  expect(ips(w)).toHaveLength(2)
  expect(input(w).element.value).toBe('7.7.7.7')
  await input(w).trigger('paste')
  w.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('duplicate not added and flashes', async () => {
  vi.useFakeTimers()
  const w = editor('1.1.1.1\n2.2.2.2')
  await input(w).setValue('1.1.1.1')
  await input(w).trigger('keydown', { key: 'Enter' })
  expect(ips(w)).toEqual(['1.1.1.1', '2.2.2.2'])
  expect(ips(w, 'ip-tag-flash')).toEqual(['1.1.1.1'])
  expect(input(w).element.value).toBe('')
  await vi.advanceTimersByTimeAsync(299)
  expect(ips(w, 'ip-tag-flash')).toEqual(['1.1.1.1'])
  await vi.advanceTimersByTimeAsync(1)
  expect(ips(w, 'ip-tag-flash')).toEqual([])
})

it('search filters case-insensitive with matchedCount', async () => {
  const w = editor('1.1.1.1\n2.2.2.2\n3.3.3.3\n4.4.4.4\n999.1.1.1\n2001:DB8::1')
  await search(w).setValue('2.2')
  expect(ips(w)).toEqual(['2.2.2.2'])
  expect(stats(w)).toBe('denyAllowStr.totalIps: 6 denyAllowStr.invalidIps: 1 (1 matched)')
  await search(w).setValue('db8')
  expect(ips(w)).toEqual(['2001:DB8::1'])
  await search(w).setValue('nope')
  expect(w.get('.ip-tag-empty').text()).toBe('--')
  expect(stats(w)).toContain('(0 matched)')
  await search(w).setValue('')
  expect(ips(w)).toHaveLength(6)
  expect(stats(w)).not.toContain('matched')
})

it('remove button has removeIp label', async () => {
  const w = editor('1.1.1.1\n2.2.2.2\n3.3.3.3')
  await search(w).setValue('2.2')
  const button = w.get('.ip-tag button')
  expect(button.attributes()).toMatchObject({ type: 'button', 'aria-label': 'Remove 2.2.2.2' })
  await button.trigger('click')
  await search(w).setValue('')
  expect(ips(w)).toEqual(['1.1.1.1', '3.3.3.3'])
})

it('enter while composing does not add', async () => {
  const w = editor('1.1.1.1')
  for (const extra of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ['Enter', ',']) {
      const event = await press(w, '2.2.2.2', key, extra)
      expect(event.defaultPrevented).toBe(false)
      expect(ips(w)).toEqual(['1.1.1.1'])
      expect(input(w).element.value).toBe('2.2.2.2')
    }
  }
  await press(w, '2.2.2.2')
  expect(ips(w)).toEqual(['1.1.1.1', '2.2.2.2'])
})

it('commitInput adds pending text', async () => {
  const w = editor('1.1.1.1')
  await input(w).setValue('1.2.3.4 5.6.7.8')
  w.vm.commitInput()
  await flushPromises()
  expect(ips(w)).toEqual(['1.1.1.1', '1.2.3.4', '5.6.7.8'])
  expect(input(w).element.value).toBe('')
  const updates = w.emitted('update:tags')!.length
  w.vm.commitInput()
  expect(w.emitted('update:tags')).toHaveLength(updates)
})

it('batch import skips existing and reports count', async () => {
  const w = editor('1.1.1.1')
  expect(w.find('h3').exists()).toBe(false)
  await w.get('[data-action=ip-batch-import]').trigger('click')
  expect(w.get('h3').text()).toBe('denyAllowStr.batchImport')
  await w.get('textarea').setValue('7.7.7.7\n8.8.8.8, 1.1.1.1')
  await w.get('[data-action=ip-batch-submit]').trigger('click')
  await flushPromises()
  expect(ips(w)).toEqual(['1.1.1.1', '7.7.7.7', '8.8.8.8'])
  expect(message.success).toHaveBeenCalledExactlyOnceWith('Imported 2 IPs')
  expect(w.find('h3').exists()).toBe(false)
  w.getComponent(BatchImportModal).vm.$emit('import', ['1.1.1.1'])
  expect(message.success).toHaveBeenCalledTimes(1)
})

it('readonly hides remove import and disables inputs', () => {
  const w = editor('1.1.1.1\nbad', true)
  expect(ips(w)).toEqual(['1.1.1.1', 'bad'])
  expect(stats(w)).toBe('denyAllowStr.totalIps: 2 denyAllowStr.invalidIps: 1')
  expect(w.findAll('button')).toHaveLength(0)
  expect(input(w).element.disabled).toBe(true)
  expect(search(w).element.disabled).toBe(true)
})

it('tags are literal text', () => {
  const w = editor('<img/src=x>')
  expect(ips(w)).toEqual(['<img/src=x>'])
  expect(w.find('img').exists()).toBe(false)
})
