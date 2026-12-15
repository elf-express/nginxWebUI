import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { message } from 'ant-design-vue'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { saveWww, uploadZip } from './api'
import WwwFormModal from './WwwFormModal.vue'

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return { ...actual, saveWww: vi.fn(), uploadZip: vi.fn() }
})
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)

const PickStub = defineComponent({ name: 'FilePickButton', props: { label: String }, emits: ['picked'], template: '<button type="button" class="pick-stub">{{ label }}</button>' })
const PickerStub = defineComponent({ name: 'ServerFilePicker', props: { open: Boolean }, emits: ['select', 'close'], template: '<div class="picker-stub" />' })

beforeEach(() => {
  vi.clearAllMocks()
  setMessages({})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  vi.mocked(saveWww).mockResolvedValue()
  vi.mocked(uploadZip).mockResolvedValue('/tmp/site.zip')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

async function mountForm(initial = { id: '', dir: '' }) {
  const wrapper = mount(WwwFormModal, { props: { initial }, global: { stubs: { FilePickButton: PickStub, ServerFilePicker: PickerStub } } })
  await flushPromises()
  return wrapper
}
type Form = Awaited<ReturnType<typeof mountForm>>
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const dirInput = () => $<HTMLInputElement>('#www-dir')!
const fileName = () => $('.www-file-name')!.textContent
const submitButton = () => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')].find(b => b.textContent?.includes('commonStr.submit'))!
async function submit() {
  submitButton().click()
  await flushPromises()
}
async function pick(wrapper: Form, file: File | null) {
  wrapper.getComponent(PickStub).vm.$emit('picked', file)
  await flushPromises()
}

it('add title, empty fields and dir picker fills dir', async () => {
  const wrapper = await mountForm()
  expect($('.ant-modal-title')!.textContent).toBe('wwwStr.add')
  expect(dirInput().value).toBe('')
  expect(fileName()).toBe('')
  expect($('.tips')!.textContent).toBe('wwwStr.tips')
  const icon = $<HTMLButtonElement>('button[aria-label="commonStr.selectFile"]')!
  icon.click()
  await flushPromises()
  const picker = wrapper.getComponent(PickerStub)
  expect(picker.props('open')).toBe(true)
  picker.vm.$emit('select', '/srv/picked/')
  picker.vm.$emit('close')
  await flushPromises()
  expect(dirInput().value).toBe('/srv/picked/')
  expect(picker.props('open')).toBe(false)
})

it('validates dir, upload and zip before saving', async () => {
  const wrapper = await mountForm()
  await submit()
  expect(message.warning).toHaveBeenLastCalledWith('wwwStr.noFill')
  dirInput().value = '/srv/site'
  dirInput().dispatchEvent(new Event('input'))
  await submit()
  expect(message.warning).toHaveBeenLastCalledWith('wwwStr.noUpload')

  await pick(wrapper, null)
  expect(uploadZip).not.toHaveBeenCalled()
  vi.mocked(uploadZip).mockResolvedValueOnce('/tmp/readme.txt')
  await pick(wrapper, new File(['x'], 'readme.txt'))
  expect(message.warning).toHaveBeenLastCalledWith('wwwStr.onlyZip')
  expect(fileName()).toBe('')
  await submit()
  expect(message.warning).toHaveBeenLastCalledWith('wwwStr.noUpload')

  const error = new ApiError('')
  vi.mocked(uploadZip).mockRejectedValueOnce(error)
  await pick(wrapper, new File(['x'], 'site.zip'))
  expect(notifyError).toHaveBeenLastCalledWith(error)

  await pick(wrapper, new File(['x'], 'site.zip'))
  expect(fileName()).toBe('site.zip')
  await submit()
  expect(saveWww).toHaveBeenCalledWith({ id: '', dir: '/srv/site', dirTemp: '/tmp/site.zip' })
  expect(wrapper.emitted('saved')).toHaveLength(1)
})

it('edit shows dir without previous upload and reports server errors', async () => {
  const wrapper = await mountForm({ id: 'w1', dir: '/srv/old' })
  expect($('.ant-modal-title')!.textContent).toBe('wwwStr.editOrUpdate')
  expect(dirInput().value).toBe('/srv/old')
  expect(fileName()).toBe('')
  await submit()
  expect(message.warning).toHaveBeenLastCalledWith('wwwStr.noUpload')
  await pick(wrapper, new File(['x'], 'site.zip'))
  const error = new ApiError('wwwStr.sameDir')
  vi.mocked(saveWww).mockRejectedValueOnce(error)
  await submit()
  expect(notifyError).toHaveBeenCalledWith(error)
  expect(wrapper.emitted('saved')).toBeUndefined()
  const close = [...document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')].find(b => b.textContent?.includes('commonStr.close'))!
  close.click()
  await flushPromises()
  expect(wrapper.emitted('cancel')).toHaveLength(1)
})
