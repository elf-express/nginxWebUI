import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { disableTotp, enableTotp, setupTotp, type TotpResult } from './api'
import TotpDisableModal from './TotpDisableModal.vue'
import TotpResetModal from './TotpResetModal.vue'
import TotpSetupModal from './TotpSetupModal.vue'

vi.mock('./api', () => ({ setupTotp: vi.fn(), enableTotp: vi.fn(), disableTotp: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
enableAutoUnmount(afterEach)

// 假資料，不是真的金鑰；斷言只比布林，失敗時不印出內容
const batch = (n: number) => ({ setupId: `batch-${n}`, key: `FAKE-KEY-${n}`, qr: `data:image/png;base64,FAKE${n}` })
const wrong: TotpResult = { ok: false, expired: false, msg: '驗證碼不正確' }
const expired: TotpResult = { ok: false, expired: true, msg: '取不到金鑰' }

beforeEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const style = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => style(element))
  vi.spyOn(message, 'success').mockImplementation(vi.fn())
  setMessages({ 'adminStr.totpResetImpact': '{0} 不再需要驗證碼', 'adminStr.totpResetDone': '已關閉 {0} 的兩步驗證' })
  vi.mocked(setupTotp).mockResolvedValue(batch(1))
  vi.mocked(enableTotp).mockResolvedValue({ ok: true })
  vi.mocked(disableTotp).mockResolvedValue({ ok: true })
})
afterEach(() => {
  setMessages({})
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>('.ant-modal-wrap ' + selector)
const wrap = () => document.querySelector<HTMLElement>('.ant-modal-wrap')!
const ok = () => find<HTMLButtonElement>('.ant-modal-footer button:last-child')!
const left = () => find<HTMLButtonElement>('.ant-modal-footer button:first-child')!
const title = () => find('.ant-modal-title')!.textContent
const body = () => find('.ant-modal-body')!.textContent!
const retry = () => find<HTMLButtonElement>('.ant-alert-error button')!
/** 失敗訊息的文字，不含「重試」鈕 */
const failedText = () => find('.ant-alert-error .ant-alert-message')?.textContent
/** 常駐的狀態區，不含「還沒開啟」那則提示 */
const live = () => find('[role="status"]:not(.ant-alert)')!
const describedText = () => document.getElementById(wrap().getAttribute('aria-describedby') ?? '')?.textContent

/** 右上角 X、Esc、點遮罩、左鈕 */
const closings: Record<string, () => void> = {
  x: () => find('.ant-modal-close')!.click(),
  esc: () => wrap().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })),
  mask: () => wrap().click(),
  left: () => left().click(),
}

const field = (id: string) => document.getElementById(id) as HTMLInputElement
async function type(id: string, value: string) {
  field(id).value = value
  field(id).dispatchEvent(new Event('input'))
  await flushPromises()
}
async function press(button: HTMLElement) {
  button.click()
  await flushPromises()
}
async function enter(id: string, init: KeyboardEventInit = {}) {
  field(id).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
  await flushPromises()
}
function errorOf(id: string) {
  const input = field(id)
  return {
    invalid: input.getAttribute('aria-invalid'),
    text: document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent,
  }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function openSetup() {
  const wrapper = mount(TotpSetupModal, { props: { id: 'a' } })
  await flushPromises()
  return wrapper
}
async function openDisable() {
  const wrapper = mount(TotpDisableModal, { props: { id: 'a' } })
  await flushPromises()
  return wrapper
}
async function openReset() {
  const wrapper = mount(TotpResetModal, { props: { id: 'b', name: 'ops' } })
  await flushPromises()
  return wrapper
}

describe('setup dialog', () => {
  it('shows progress while the key is being created and can still be closed', async () => {
    vi.mocked(setupTotp).mockReturnValueOnce(deferred<ReturnType<typeof batch>>().promise)
    const wrapper = await openSetup()
    expect(setupTotp).toHaveBeenCalledExactlyOnceWith('a')
    expect(title()).toBe('adminStr.totpSetup')
    expect(body()).toContain('adminStr.totpLoading')
    expect(find('.ant-spin')).not.toBeNull()
    expect(find('#totp-code')).toBeNull()
    expect([ok().disabled, left().disabled]).toEqual([true, false])
    expect(wrap().contains(document.activeElement)).toBe(true)
    for (const close of Object.values(closings)) close()
    expect(wrapper.emitted('close')).toHaveLength(4)
  })

  it('shows the QR code, the key and an empty code field', async () => {
    await openSetup()
    const image = find<HTMLImageElement>('#totp-qr')!
    expect(image.getAttribute('src') === batch(1).qr).toBe(true)
    expect([image.alt, image.width, image.classList.contains('totp-qr')]).toEqual(['adminStr.qr', 200, true])
    const key = find('#totp-secret')!
    expect(key.textContent === batch(1).key).toBe(true)
    expect(key.classList.contains('totp-secret')).toBe(true)
    expect(body().includes('adminStr.privateKey: ')).toBe(true)
    expect(describedText()).toBe('adminStr.totpSetupHelp')
    expect(find('.ant-alert-info')!.textContent).toBe('adminStr.totpPending')

    const input = field('totp-code')
    expect(find('label[for="totp-code"]')!.textContent).toBe('loginStr.authCode')
    expect(['type', 'inputmode', 'maxlength', 'autocomplete'].map(name => input.getAttribute(name)))
      .toEqual(['text', 'numeric', '6', 'one-time-code'])
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
    expect(errorOf('totp-code').invalid).toBeNull()
    expect([left().textContent, ok().textContent]).toEqual(['commonStr.close', 'commonStr.submit'])
    expect([left().disabled, ok().disabled]).toEqual([false, false])
  })

  it('offers a retry when the key cannot be created', async () => {
    vi.mocked(setupTotp).mockRejectedValueOnce(new Error('offline'))
    await openSetup()
    const alert = find('.ant-alert-error')!
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toContain('adminStr.totpLoadFailed')
    expect(document.activeElement!.contains(alert)).toBe(true)
    expect(wrap().contains(document.activeElement)).toBe(true)
    expect(find('#totp-code')).toBeNull()
    expect([ok().disabled, left().disabled]).toEqual([true, false])
    expect(notifyError).not.toHaveBeenCalled()

    await press(retry())
    expect(setupTotp).toHaveBeenCalledTimes(2)
    expect(document.activeElement).toBe(field('totp-code'))
    expect(ok().disabled).toBe(false)
  })

  it.each(['請求失敗', '出錯了'])('shows the server message when the setup is refused: %s', async text => {
    vi.mocked(setupTotp).mockRejectedValueOnce(new ApiError(text))
    await openSetup()
    expect(failedText()).toBe(text)
    expect(body()).not.toContain('adminStr.totpLoadFailed')
    expect(retry().textContent).toBe('commonStr.retry')
    expect([ok().disabled, left().disabled]).toEqual([true, false])
    expect(document.activeElement!.contains(find('.ant-alert-error'))).toBe(true)
    expect(notifyError).not.toHaveBeenCalled()
  })

  it.each([
    ['an empty message', new ApiError('')],
    ['a blank message', new ApiError(' ')],
    ['a connection failure', new TypeError('Failed to fetch')],
  ])('falls back when there is no server message: %s', async (_, error) => {
    vi.mocked(setupTotp).mockRejectedValueOnce(error)
    await openSetup()
    expect(failedText()).toBe('adminStr.totpLoadFailed')
    expect(body()).not.toContain('Failed to fetch')
    expect(retry().textContent).toBe('commonStr.retry')
    expect(ok().disabled).toBe(true)
  })

  it('drops the refusal on retry and ignores the message of an expired setup', async () => {
    const second = deferred<ReturnType<typeof batch>>()
    vi.mocked(setupTotp).mockRejectedValueOnce(new ApiError('請求失敗')).mockReturnValueOnce(second.promise)
    vi.mocked(enableTotp).mockResolvedValueOnce(expired)
    await openSetup()
    expect(failedText()).toBe('請求失敗')

    await press(retry())
    expect(body()).toContain('adminStr.totpLoading')
    expect(body()).not.toContain('請求失敗')
    expect(ok().disabled).toBe(true)

    second.resolve(batch(2))
    await flushPromises()
    await type('totp-code', '308144')
    await press(ok())
    expect(failedText()).toBe('adminStr.totpLoadFailed')
    expect(body()).not.toContain('請求失敗')
    expect(body()).not.toContain('取不到金鑰')
  })

  it('keeps focus in the dialog while retrying', async () => {
    vi.mocked(setupTotp).mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(deferred<ReturnType<typeof batch>>().promise)
    await openSetup()
    retry().focus()
    await press(retry())
    expect(body()).toContain('adminStr.totpLoading')
    expect(wrap().contains(document.activeElement)).toBe(true)
  })

  it('offers a retry when the setup has expired', async () => {
    vi.mocked(enableTotp).mockResolvedValueOnce(expired)
    vi.mocked(setupTotp).mockResolvedValueOnce(batch(1)).mockResolvedValueOnce(batch(2))
    const wrapper = await openSetup()
    await type('totp-code', '308144')
    await press(ok())
    expect(body()).toContain('adminStr.totpLoadFailed')
    expect(document.activeElement!.contains(find('.ant-alert-error'))).toBe(true)
    expect(find('#totp-qr')).toBeNull()
    expect(body().includes(batch(1).key)).toBe(false)
    expect(ok().disabled).toBe(true)
    expect(wrapper.emitted()).toEqual({})

    await press(retry())
    expect(find('#totp-secret')!.textContent === batch(2).key).toBe(true)
    expect(field('totp-code').value).toBe('')
    expect(errorOf('totp-code').invalid).toBeNull()
    await type('totp-code', '111222')
    await press(ok())
    expect(enableTotp).toHaveBeenLastCalledWith('a', 'batch-2', '111222')
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('ignores an earlier batch that arrives after a newer one', async () => {
    const [first, second] = [deferred<ReturnType<typeof batch>>(), deferred<ReturnType<typeof batch>>()]
    vi.mocked(setupTotp).mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await openSetup()
    const button = retry()
    button.click()
    button.click()
    second.resolve(batch(2))
    await flushPromises()
    first.resolve(batch(1))
    await flushPromises()
    expect(find('#totp-secret')!.textContent === batch(2).key).toBe(true)
    await type('totp-code', '308144')
    await press(ok())
    expect(enableTotp).toHaveBeenCalledExactlyOnceWith('a', 'batch-2', '308144')
  })

  it.each([
    ['a key', (request: ReturnType<typeof deferred<ReturnType<typeof batch>>>) => request.resolve(batch(1))],
    ['a failure', (request: ReturnType<typeof deferred<ReturnType<typeof batch>>>) => request.reject(new Error('offline'))],
  ])('ignores %s that arrives after closing', async (_, settle) => {
    const request = deferred<ReturnType<typeof batch>>()
    vi.mocked(setupTotp).mockReturnValueOnce(request.promise)
    const wrapper = await openSetup()
    wrapper.unmount()
    settle(request)
    await flushPromises()
    expect(document.querySelector('.ant-modal-wrap')).toBeNull()
    expect(wrapper.emitted()).toEqual({})
    expect(notifyError).not.toHaveBeenCalled()
    expect(message.success).not.toHaveBeenCalled()
  })

  it('shows no retry when the session has expired', async () => {
    vi.mocked(setupTotp).mockRejectedValueOnce(new SessionExpiredError())
    await openSetup()
    expect(find('.ant-alert-error')).toBeNull()
    expect(ok().disabled).toBe(true)
  })
})

describe.each([
  {
    name: 'setup', id: 'totp-code', open: openSetup, request: enableTotp, args: ['a', 'batch-1', '308144'], done: 'adminStr.totpEnabled',
  },
  {
    name: 'turn off', id: 'totp-off-code', open: openDisable, request: disableTotp, args: ['a', '308144'], done: 'adminStr.totpDisabled',
  },
])('code field of the $name dialog', ({ id, open, request, args, done }) => {
  const send = vi.mocked(request as (...args: string[]) => Promise<TotpResult>)

  it.each(['', '308', '30814a'])('does not send the incomplete code "%s"', async value => {
    await open()
    if (value) await type(id, value)
    left().focus()
    await press(ok())
    expect(send).not.toHaveBeenCalled()
    expect(errorOf(id)).toEqual({ invalid: 'true', text: 'adminStr.totpCodeIncomplete' })
    // antd 的錯誤清單已是 alert，再包一層會讓報讀器唸兩次
    expect(document.getElementById(`${id}-error`)!.closest('[role="alert"]')).not.toBeNull()
    expect(field(id).closest('.ant-form-item')!.querySelectorAll('[role="alert"]')).toHaveLength(1)
    expect(field(id).value).toBe(value)
    expect(document.activeElement).toBe(field(id))
  })

  it('reports success and asks the list to reload', async () => {
    const wrapper = await open()
    await type(id, '308144')
    await press(ok())
    expect(send).toHaveBeenCalledExactlyOnceWith(...args)
    expect(message.success).toHaveBeenCalledExactlyOnceWith(done)
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('keeps a rejected code for another try and clears the error on edit', async () => {
    send.mockResolvedValueOnce(wrong)
    const wrapper = await open()
    const region = live()
    expect(region.textContent).toBe('')
    await type(id, '111111')
    left().focus()
    await press(ok())
    expect(errorOf(id)).toEqual({ invalid: 'true', text: '驗證碼不正確' })
    expect(field(id).value).toBe('111111')
    expect(document.activeElement).toBe(field(id))
    expect(wrapper.emitted()).toEqual({})

    await type(id, '3081')
    expect(errorOf(id)).toEqual({ invalid: null, text: undefined })
    expect(live()).toBe(region)
    expect(region.textContent).toBe('commonStr.errorCleared')

    await type(id, '308144')
    await press(ok())
    expect(region.textContent).toBe('')
    expect(send).toHaveBeenLastCalledWith(...args)
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('falls back to a general message when the server gives none', async () => {
    send.mockResolvedValueOnce({ ok: false, expired: false, msg: '' })
    await open()
    await type(id, '111111')
    await press(ok())
    expect(errorOf(id).text).toBe('commonStr.requestFailed')
  })

  it('notifies a connection failure and keeps the code', async () => {
    const failure = new Error('offline')
    send.mockRejectedValueOnce(failure)
    const wrapper = await open()
    await type(id, '308144')
    await press(ok())
    expect(notifyError).toHaveBeenCalledExactlyOnceWith(failure)
    expect(errorOf(id).invalid).toBeNull()
    expect(field(id).value).toBe('308144')
    expect([field(id).readOnly, left().disabled]).toEqual([false, false])
    expect(wrapper.emitted()).toEqual({})
  })

  it('submits with Enter but not while an input method is composing', async () => {
    await open()
    await type(id, '308144')
    await enter(id, { isComposing: true })
    await enter(id, { keyCode: 229 })
    expect(send).not.toHaveBeenCalled()
    await enter(id)
    expect(send).toHaveBeenCalledOnce()
  })

  it('waits for the end of the composition when the Enter event does not tell', async () => {
    await open()
    await type(id, '308144')
    field(id).dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await enter(id)
    expect(send).not.toHaveBeenCalled()
    field(id).dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await enter(id)
    expect(send).toHaveBeenCalledOnce()
  })
})

describe('turn off dialog for the own account', () => {
  it('asks for the code', async () => {
    const wrapper = await openDisable()
    expect(title()).toBe('adminStr.totpDisable')
    expect(describedText()).toBe('adminStr.totpDisableHelp')
    const input = field('totp-off-code')
    expect(find('label[for="totp-off-code"]')!.textContent).toBe('loginStr.authCode')
    expect(['type', 'inputmode', 'maxlength', 'autocomplete'].map(name => input.getAttribute(name)))
      .toEqual(['text', 'numeric', '6', 'one-time-code'])
    expect(document.activeElement).toBe(input)
    expect([left().textContent, ok().textContent]).toEqual(['commonStr.cancel', 'commonStr.submit'])
    for (const close of Object.values(closings)) close()
    expect(wrapper.emitted('close')).toHaveLength(4)
  })
})

describe('turn off dialog for another account', () => {
  it('explains the impact and starts on Cancel', async () => {
    const wrapper = await openReset()
    expect(title()).toBe('adminStr.totpDisable')
    expect(describedText()).toBe('ops 不再需要驗證碼')
    expect(find('input')).toBeNull()
    expect([left().textContent, ok().textContent]).toEqual(['commonStr.cancel', 'adminStr.totpDisable'])
    expect(ok().classList.contains('ant-btn-dangerous')).toBe(true)
    expect(document.activeElement).toBe(left())
    for (const close of Object.values(closings)) close()
    expect(wrapper.emitted('close')).toHaveLength(4)
    expect(disableTotp).not.toHaveBeenCalled()
  })

  it('turns it off without a code', async () => {
    const wrapper = await openReset()
    await press(ok())
    expect(disableTotp).toHaveBeenCalledExactlyOnceWith('b')
    expect(message.success).toHaveBeenCalledExactlyOnceWith('已關閉 ops 的兩步驗證')
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it.each([
    ['the server message', () => Promise.resolve(wrong), '驗證碼不正確'],
    ['a general message without one', () => Promise.resolve({ ...wrong, msg: '' }), 'commonStr.requestFailed'],
    ['a general message when offline', () => Promise.reject(new Error('offline')), 'commonStr.requestFailed'],
  ])('shows %s in the dialog', async (_, reply, text) => {
    vi.mocked(disableTotp).mockImplementationOnce(reply)
    const wrapper = await openReset()
    await press(ok())
    const alert = find('.ant-alert-error')!
    expect(alert.textContent).toBe(text)
    expect(alert.getAttribute('role')).toBe('alert')
    expect(document.activeElement!.contains(alert)).toBe(true)
    expect(wrap().contains(document.activeElement)).toBe(true)
    expect(notifyError).not.toHaveBeenCalled()
    expect(wrapper.emitted()).toEqual({})
    await press(ok())
    expect(find('.ant-alert-error')).toBeNull()
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('stays quiet when the session has expired', async () => {
    vi.mocked(disableTotp).mockRejectedValueOnce(new SessionExpiredError())
    await openReset()
    await press(ok())
    expect(find('.ant-alert-error')).toBeNull()
  })
})

describe.each([
  { name: 'setup', id: 'totp-code', open: openSetup, request: enableTotp },
  { name: 'turn off', id: 'totp-off-code', open: openDisable, request: disableTotp },
  { name: 'turn off for another account', id: '', open: openReset, request: disableTotp },
])('submitting the $name dialog', ({ id, open, request }) => {
  const send = vi.mocked(request as () => Promise<TotpResult>)

  it('cannot be closed while submitting', async () => {
    const reply = deferred<TotpResult>()
    send.mockReturnValueOnce(reply.promise)
    const wrapper = await open()
    if (id) await type(id, '308144')
    await press(ok())
    expect(ok().classList.contains('ant-btn-loading')).toBe(true)
    expect(left().disabled).toBe(true)
    expect(find('[aria-busy="true"]')).not.toBeNull()
    if (id) expect(field(id).readOnly).toBe(true)
    for (const close of Object.values(closings)) close()
    await press(ok())
    if (id) await enter(id)
    expect(wrapper.emitted()).toEqual({})
    expect(send).toHaveBeenCalledOnce()

    reply.resolve(wrong)
    await flushPromises()
    expect([ok().classList.contains('ant-btn-loading'), left().disabled]).toEqual([false, false])
    closings.esc()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it.each([
    ['a success', (reply: ReturnType<typeof deferred<TotpResult>>) => reply.resolve({ ok: true })],
    ['a refusal', (reply: ReturnType<typeof deferred<TotpResult>>) => reply.resolve(wrong)],
    ['a failure', (reply: ReturnType<typeof deferred<TotpResult>>) => reply.reject(new Error('offline'))],
  ])('ignores %s that arrives after the dialog is gone', async (_, settle) => {
    const reply = deferred<TotpResult>()
    send.mockReturnValueOnce(reply.promise)
    const wrapper = await open()
    if (id) await type(id, '308144')
    await press(ok())
    wrapper.unmount()
    settle(reply)
    await flushPromises()
    expect(wrapper.emitted()).toEqual({})
    expect(message.success).not.toHaveBeenCalled()
    expect(notifyError).not.toHaveBeenCalled()
  })
})
