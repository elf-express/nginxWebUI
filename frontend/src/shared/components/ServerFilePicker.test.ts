import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, expect, it, vi } from 'vitest'
import { listServerFiles, makeServerDir } from '../serverFiles'
import ServerFilePicker from './ServerFilePicker.vue'

vi.mock('../serverFiles', async importOriginal => ({
  ...await importOriginal<typeof import('../serverFiles')>(),
  listServerFiles: vi.fn(),
  makeServerDir: vi.fn(),
}))
enableAutoUnmount(afterEach)
afterEach(() => { vi.restoreAllMocks() })

async function open() {
  vi.mocked(listServerFiles).mockResolvedValue([
    { name: 'logs', id: 'C:\\logs/', isParent: 'true' },
    { name: 'a.log', id: 'C:\\a.log', isParent: 'false' },
  ])
  const wrapper = mount(ServerFilePicker, { props: { open: true } })
  await flushPromises()
  return wrapper
}

async function click(text: string) {
  Array.from(document.querySelectorAll<HTMLElement>('button, .ant-tree-title')).find(el => el.textContent === text)!.click()
  await flushPromises()
}

it('ok emits normalized selected path', async () => {
  const wrapper = await open()
  await click('a.log')
  await click('commonStr.ok')
  expect(wrapper.emitted('select')).toEqual([['C:/a.log']])
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('ok without selection only closes', async () => {
  const wrapper = await open()
  await click('commonStr.ok')
  expect(wrapper.emitted('select')).toBeUndefined()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('clear emits empty string', async () => {
  const wrapper = await open()
  await click('commonStr.clear')
  expect(wrapper.emitted('select')).toEqual([['']])
})

it('addDir without selection warns noDir', async () => {
  const warning = vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  await open()
  await click('commonStr.addDir')
  expect(warning).toHaveBeenCalledWith('commonStr.noDir')
  await click('a.log')
  await click('commonStr.addDir')
  expect(warning).toHaveBeenCalledTimes(2)
})

it('creates and refreshes a child directory', async () => {
  await open()
  await click('logs')
  await click('commonStr.addDir')
  const input = document.querySelector<HTMLInputElement>('.ant-modal input.ant-input')!
  input.value = 'child'
  input.dispatchEvent(new Event('input'))
  await flushPromises()
  vi.mocked(listServerFiles).mockResolvedValue([{ id: 'C:\\logs\\child/', name: 'child', isParent: 'true' }])
  await click('commonStr.submit')
  expect(makeServerDir).toHaveBeenCalledWith('C:/logs/', 'child')
  expect(listServerFiles).toHaveBeenCalledWith('C:\\logs/')
  expect(document.body.textContent).toContain('child')
})
