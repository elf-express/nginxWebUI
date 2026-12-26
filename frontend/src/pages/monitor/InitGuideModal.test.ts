import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { Modal } from 'ant-design-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { ApiError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import InitGuideModal from './InitGuideModal.vue'

const { saveNginxGuide, reloadPage } = vi.hoisted(() => ({ saveNginxGuide: vi.fn(), reloadPage: vi.fn() }))
vi.mock('./api', () => ({ saveNginxGuide, reloadPage }))

const labels: Record<string, string> = {
  'monitorStr.init': 'Initialise Nginx',
  'monitorStr.install': 'How Nginx is installed on this host',
  'monitorStr.install0': 'apt or yum',
  'monitorStr.install1': 'Compiled or unpacked',
  'monitorStr.exe': 'executable',
  'monitorStr.exeAlert': 'Nginx executable is empty',
  'monitorStr.dirAlert': 'Nginx directory is empty',
  'commonStr.dir': 'directory',
  'commonStr.submit': 'Submit',
  'commonStr.back': 'Back',
  'commonStr.selectPath': 'Select path',
  'commonStr.errorInfo': 'Something went wrong',
}

/** 選檔器另有測試；這裡只要它的 open 與 select 事件 */
const stubs = {
  ServerFilePicker: { props: ['open'], emits: ['select', 'close'], template: '<div v-if="open" data-testid="picker-stub"></div>' },
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => (resolve = res))
  return { promise, resolve }
}

enableAutoUnmount(afterEach)

let wrapper: VueWrapper

async function show(props: { nginxExe?: string; nginxDir?: string } = {}) {
  wrapper = mount(InitGuideModal, {
    props: { open: true, nginxExe: '/usr/sbin/nginx', nginxDir: '/etc/nginx', ...props },
    attachTo: document.body,
    global: { stubs },
  })
  await flushPromises()
}
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)
async function click(selector: string) {
  $<HTMLButtonElement>(selector)!.click()
  await flushPromises()
}
async function chooseInstall1() {
  $<HTMLInputElement>('[data-testid="guide-step1"] input[type="radio"][value="1"]')!.click()
  await flushPromises()
  await click('[data-testid="guide-next"]')
}
async function fill(selector: string, value: string) {
  const input = $<HTMLInputElement>(selector)!
  input.value = value
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  setMessages(labels)
  saveNginxGuide.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  setMessages({})
  document.body.innerHTML = ''
})

describe('InitGuideModal', () => {
  it('title is init and Esc closes it but a mask click does not', async () => {
    await show()
    const modal = wrapper.getComponent(Modal)

    modal.vm.$emit('cancel')

    expect(modal.props('title')).toBe('Initialise Nginx')
    expect(modal.props('maskClosable')).toBe(false)
    expect(modal.props('keyboard')).not.toBe(false)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('step one preselects install0 and shows both choices', async () => {
    await show()

    const step = $('[data-testid="guide-step1"]')!
    expect(step.textContent).toContain('How Nginx is installed on this host')
    expect(step.textContent).toContain('apt or yum')
    expect(step.textContent).toContain('Compiled or unpacked')
    expect($<HTMLInputElement>('input[type="radio"][value="0"]')!.checked).toBe(true)
    expect($('[data-testid="guide-next"]')!.textContent).toBe('Submit')
    expect($('[data-testid="guide-step2"]')).toBeNull()
  })

  it('install0 sends nginx with an empty dir then reloads', async () => {
    await show()

    await click('[data-testid="guide-next"]')

    expect(saveNginxGuide.mock.calls).toEqual([['nginx', '']])
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('install1 opens step two with the page data values', async () => {
    await show()

    await chooseInstall1()

    expect(saveNginxGuide).not.toHaveBeenCalled()
    expect($('[data-testid="guide-step1"]')).toBeNull()
    expect($<HTMLInputElement>('#guide-exe')!.value).toBe('/usr/sbin/nginx')
    expect($<HTMLInputElement>('#guide-dir')!.value).toBe('/etc/nginx')
    expect($('label[for="guide-exe"]')!.textContent).toContain('executable')
    expect($('label[for="guide-dir"]')!.textContent).toContain('directory')
  })

  it('each path has a keyboard reachable picker button', async () => {
    await show()
    await chooseInstall1()

    for (const id of ['guide-pick-exe', 'guide-pick-dir']) {
      const button = $<HTMLButtonElement>(`[data-testid="${id}"]`)!
      expect(button.tagName).toBe('BUTTON')
      expect(button.getAttribute('type')).toBe('button')
      expect(button.getAttribute('aria-label')).toBe('Select path')
    }
  })

  it('picked paths fill the matching field', async () => {
    await show()
    await chooseInstall1()

    await click('[data-testid="guide-pick-dir"]')
    expect(wrapper.getComponent(ServerFilePicker).props('open')).toBe(true)
    wrapper.getComponent(ServerFilePicker).vm.$emit('select', '/opt/nginx')
    await flushPromises()

    expect($<HTMLInputElement>('#guide-dir')!.value).toBe('/opt/nginx')
    expect($<HTMLInputElement>('#guide-exe')!.value).toBe('/usr/sbin/nginx')
  })

  it('step two submit sends both paths then reloads', async () => {
    await show()
    await chooseInstall1()

    await click('[data-testid="guide-submit"]')

    expect(saveNginxGuide.mock.calls).toEqual([['/usr/sbin/nginx', '/etc/nginx']])
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('empty executable shows exeAlert and sends nothing', async () => {
    await show({ nginxExe: '' })
    await chooseInstall1()

    await click('[data-testid="guide-submit"]')

    const alert = $('.ant-modal [data-testid="guide-error"]')!
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toBe('Nginx executable is empty')
    expect(saveNginxGuide).not.toHaveBeenCalled()
  })

  it('empty directory shows dirAlert and sends nothing', async () => {
    await show()
    await chooseInstall1()
    await fill('#guide-dir', '')

    await click('[data-testid="guide-submit"]')

    expect($('[data-testid="guide-error"]')!.textContent).toBe('Nginx directory is empty')
    expect(saveNginxGuide).not.toHaveBeenCalled()
  })

  it('paths are not trimmed, like the legacy page', async () => {
    await show({ nginxExe: ' ', nginxDir: ' ' })
    await chooseInstall1()

    await click('[data-testid="guide-submit"]')

    expect(saveNginxGuide.mock.calls).toEqual([[' ', ' ']])
  })

  it('back returns to step one', async () => {
    await show()
    await chooseInstall1()

    await click('[data-testid="guide-back"]')

    expect($('[data-testid="guide-step1"]')).not.toBeNull()
    expect($('[data-testid="guide-step2"]')).toBeNull()
  })

  // 按鈕隨舊步驟移除後，焦點會掉到 body，對話框就收不到 Esc
  it('focus stays in the dialog when the step changes', async () => {
    await show()
    $<HTMLInputElement>('[data-testid="guide-step1"] input[type="radio"][value="1"]')!.click()
    await flushPromises()

    $<HTMLButtonElement>('[data-testid="guide-next"]')!.focus()
    await click('[data-testid="guide-next"]')
    expect($('.ant-modal')!.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe($('#guide-exe'))

    $<HTMLButtonElement>('[data-testid="guide-back"]')!.focus()
    await click('[data-testid="guide-back"]')
    expect($('.ant-modal')!.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe($('[data-testid="guide-step1"] input[type="radio"][value="1"]'))
  })

  it('backend failure shows its msg literally and stays open', async () => {
    saveNginxGuide.mockRejectedValue(new ApiError('bad <b>path</b>'))
    await show()

    await click('[data-testid="guide-next"]')

    expect($('[data-testid="guide-error"]')!.textContent).toBe('bad <b>path</b>')
    expect($('.ant-modal b')).toBeNull()
    expect(reloadPage).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('http error shows errorInfo', async () => {
    saveNginxGuide.mockRejectedValue(new ApiError('', 500))
    await show()
    await chooseInstall1()

    await click('[data-testid="guide-submit"]')

    expect($('[data-testid="guide-error"]')!.textContent).toBe('Something went wrong')
    expect(reloadPage).not.toHaveBeenCalled()
  })

  it('submitting sends once', async () => {
    const pending = deferred<void>()
    saveNginxGuide.mockReturnValue(pending.promise)
    await show()
    const next = $<HTMLButtonElement>('[data-testid="guide-next"]')!

    next.click()
    next.click()
    await flushPromises()

    expect(saveNginxGuide).toHaveBeenCalledTimes(1)
    pending.resolve()
    await flushPromises()
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('reopen starts from the first step', async () => {
    await show({ nginxExe: '' })
    await chooseInstall1()
    await click('[data-testid="guide-submit"]')
    expect($('[data-testid="guide-error"]')).not.toBeNull()

    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()

    expect($('[data-testid="guide-step1"]')).not.toBeNull()
    expect($('[data-testid="guide-step2"]')).toBeNull()
    expect($('[data-testid="guide-error"]')).toBeNull()
    expect($<HTMLInputElement>('input[type="radio"][value="0"]')!.checked).toBe(true)
  })
})
