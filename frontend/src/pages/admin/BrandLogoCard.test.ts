import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmAction } from '../../shared/confirm'
import { ApiError } from '../../shared/http'
import { notifyError } from '../../shared/notify'
import { resetLogo, uploadLogo } from './api'
import BrandLogoCard from './BrandLogoCard.vue'

vi.mock('./api', () => ({ resetLogo: vi.fn(), uploadLogo: vi.fn() }))
vi.mock('../../shared/confirm', () => ({ confirmAction: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))

enableAutoUnmount(afterEach)

const brand = { brandLogoSet: false, projectName: 'Test Project' }

function mountCard() {
  const reloadPage = vi.fn()
  const wrapper = mount(BrandLogoCard, { props: { brand, reloadPage } })
  async function pick(file: File) {
    const input = wrapper.get('input[type=file]')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
    await input.trigger('change')
  }
  function button(label: string) {
    return wrapper.findAll('button').find(element => element.text() === label)!
  }
  return { wrapper, reloadPage, pick, button }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('shows projectName when there is no logo and hides an unloaded preview', async () => {
  const { wrapper } = mountCard()
  expect(wrapper.get('#logoPreview').text()).toBe('Test Project')
  expect(wrapper.find('#logoPreview img').exists()).toBe(false)
  await wrapper.setProps({ brand: null })
  expect(wrapper.find('#logoPreview').exists()).toBe(false)
})

it('shows an image when the brand logo is set', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1234)
  const { wrapper } = mountCard()
  await wrapper.setProps({ brand: { ...brand, brandLogoSet: true } })
  expect(wrapper.get('#logoPreview img').attributes('src')).toBe('/adminPage/admin/logo?v=1234')
})

it('warns without calling the API when the selected file is too large', async () => {
  const { wrapper, pick, button } = mountCard()
  await pick(new File([new Uint8Array(204801)], 'big.png'))
  expect(wrapper.text()).toContain('big.png')
  await button('commonStr.upload').trigger('click')
  expect(message.warning).toHaveBeenCalledWith('adminStr.brandLogoTooLarge')
  expect(uploadLogo).not.toHaveBeenCalled()
})

it('warns without calling the API when no file was picked', async () => {
  const { button } = mountCard()
  await button('commonStr.upload').trigger('click')
  expect(message.warning).toHaveBeenCalledWith('adminStr.brandLogoSelectFirst')
  expect(uploadLogo).not.toHaveBeenCalled()
})

it('shows success after upload and reloads after 800 ms', async () => {
  vi.useFakeTimers()
  const { reloadPage, pick, button } = mountCard()
  const file = new File(['image'], 'logo.png')
  await pick(file)
  await button('commonStr.upload').trigger('click')
  await flushPromises()
  expect(uploadLogo).toHaveBeenCalledExactlyOnceWith(file)
  expect(message.success).toHaveBeenCalledWith('commonStr.success')
  await vi.advanceTimersByTimeAsync(799)
  expect(reloadPage).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(reloadPage).toHaveBeenCalledTimes(1)
})

it('reports the backend upload error without reloading', async () => {
  const error = new ApiError('adminStr.brandLogoBadType')
  vi.mocked(uploadLogo).mockRejectedValueOnce(error)
  const { reloadPage, pick, button } = mountCard()
  await pick(new File(['image'], 'logo.gif', { type: 'image/gif' }))
  await button('commonStr.upload').trigger('click')
  await flushPromises()
  expect(notifyError).toHaveBeenCalledWith(error)
  expect(reloadPage).not.toHaveBeenCalled()
})

it('asks for confirmation before resetting and reloading', async () => {
  vi.useFakeTimers()
  const { reloadPage, button } = mountCard()
  await button('adminStr.brandLogoReset').trigger('click')
  expect(confirmAction).toHaveBeenCalledExactlyOnceWith('commonStr.confirmDel', expect.any(Function))
  expect(resetLogo).not.toHaveBeenCalled()
  await vi.mocked(confirmAction).mock.calls[0][1]()
  expect(resetLogo).toHaveBeenCalledTimes(1)
  expect(message.success).toHaveBeenCalledWith('commonStr.success')
  await vi.advanceTimersByTimeAsync(800)
  expect(reloadPage).toHaveBeenCalledTimes(1)
})
