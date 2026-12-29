import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { message } from 'ant-design-vue'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { setMessages } from '../../shared/i18n'
import type { TargetApplied, TargetPreview } from './api'

const { previewTargets, applyTargets } = vi.hoisted(() => ({
  previewTargets: vi.fn<typeof import('./api').previewTargets>(),
  applyTargets: vi.fn<typeof import('./api').applyTargets>(),
}))
vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof import('./api')>()), previewTargets, applyTargets }))

import WafTargetDialog from './WafTargetDialog.vue'

const IP = '198.51.100.24'
const RANGE = '203.0.113.0/28'
const mixed: TargetPreview = { items: [{ value: IP, kind: 'ip' }, { value: RANGE, kind: 'range' }], ips: 1, ranges: 1 }
const done = (value: string): TargetApplied['done'][number] => ({ value, skipped: false, allowExact: true })

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
  setMessages({
    'commonStr.wafRetry': '重試',
    'crowdsecGuardStr.wafPasteTargets': '貼上 IP 或網段',
    'crowdsecGuardStr.wafBanIp': '封鎖 IP',
    'crowdsecGuardStr.wafAllowIp': '放行 IP',
    'crowdsecGuardStr.wafConfirmBan': '確認封鎖',
    'crowdsecGuardStr.wafConfirmAllow': '確認放行',
    'crowdsecGuardStr.wafPasteHelp': '每行輸入一個 IP 位址或 CIDR 網段',
    'crowdsecGuardStr.wafTargetEmpty': '請至少輸入一個 IP 位址或 CIDR 網段',
    'crowdsecGuardStr.wafTargetInvalid': '第 {0} 行請輸入有效的 IP 位址或 CIDR 網段',
    'crowdsecGuardStr.wafReviewLoading': '正在檢查受影響的 IP 與網段…',
    'crowdsecGuardStr.wafReviewError': '無法確認受影響的 IP 與網段',
    'crowdsecGuardStr.wafAffected': '受影響的 IP 與網段',
    'crowdsecGuardStr.wafAffectedIps': '受影響的 IP：{0}',
    'crowdsecGuardStr.wafAffectedRanges': '受影響的網段：{0}',
    'crowdsecGuardStr.wafRangeImpact': '會影響 {0} 內的所有位址',
    'crowdsecGuardStr.wafAllowImpact': '放行會將這些項目加入既有白名單',
    'crowdsecGuardStr.wafNoAffected': '沒有需要變更的 IP 或網段',
    'crowdsecGuardStr.wafApplyingTargets': '正在處理…',
    'crowdsecGuardStr.wafAppliedTargets': '已處理 {0} 個項目',
    'crowdsecGuardStr.wafApplyPartial': '已處理 {0} 個項目，有 {1} 個項目無法處理',
    'crowdsecGuardStr.wafApplyError': '無法處理選取的項目',
    'crowdsecGuardStr.wlNeedApply': '白名單要到「設定檔」套用後才對國家封鎖與黑名單生效。',
  })
})

// 動畫跑完才卸載：Vue 卸載時不會取消已排的進場計時器，jsdom 拆掉後才觸發會出錯。
// afterEach 後註冊的先跑，所以會在 enableAutoUnmount 卸載之前等完
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 })
const wrap = () => document.querySelector<HTMLElement>('.waf-target-dialog')
const settled = () => !wrap() || wrap()!.style.display === 'none' || !wrap()!.querySelector('.ant-modal')?.className.includes('ant-zoom-')
const outside: HTMLElement[] = []
enableAutoUnmount(afterEach)
afterEach(async () => {
  await until(() => expect(settled()).toBe(true))
  outside.splice(0).forEach((el) => el.remove())
  message.destroy()
  vi.restoreAllMocks()
})

beforeEach(() => {
  previewTargets.mockReset().mockResolvedValue(mixed)
  applyTargets.mockReset()
})

// Modal 掛在 body 底下，一律從 document 找
function el<T extends HTMLElement = HTMLElement>(name: string): T {
  const found = document.querySelector<T>(`.waf-target-dialog .waf-target-${name}`)
  if (!found) throw new Error(`waf-target-${name} is not on screen`)
  return found
}
const has = (name: string) => document.querySelector(`.waf-target-dialog .waf-target-${name}`) !== null
const text = (name: string) => el(name).textContent!.trim()
const title = () => document.querySelector('.waf-target-dialog .ant-modal-title')!.textContent
const items = () => [...document.querySelectorAll('.waf-target-dialog .waf-target-item')].map((i) => i.querySelector('code')!.textContent)
const disabled = (name: string) => el<HTMLButtonElement>(name).disabled
const click = async (name: string) => { el(name).click(); await flushPromises() }
const type = async (name: string, value: string) => {
  const field = el<HTMLTextAreaElement | HTMLInputElement>(name)
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}
const pressEsc = async () => {
  wrap()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
  await flushPromises()
}

type Props = { action?: 'ban' | 'allow'; targets?: string; trigger?: HTMLElement; open?: boolean }
async function show(props: Props = {}, animated = false) {
  const wrapper = mount(WafTargetDialog, {
    props: {
      open: true, action: 'ban', targets: `${IP}\n${RANGE}`, ...props,
      'onUpdate:open': (open: boolean) => { void wrapper.setProps({ open }) },
    },
    global: animated ? { stubs: { transition: false } } : {},
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

describe('WafTargetDialog', () => {
  it('shows empty error without request', async () => {
    await show({ targets: '  \n ' })
    const field = el('lines')
    expect(document.getElementById(field.getAttribute('aria-describedby')!)!.textContent).toBe('每行輸入一個 IP 位址或 CIDR 網段')

    el('review').focus()
    await click('review')

    expect(previewTargets).not.toHaveBeenCalled()
    expect(text('error')).toBe('請至少輸入一個 IP 位址或 CIDR 網段')
    expect(el('error').getAttribute('role')).toBe('alert')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(field.getAttribute('aria-describedby')!.split(' ')).toContain(el('error').id)
    expect(disabled('review')).toBe(true)
    // 按鈕停用後焦點不能掉出視窗
    expect(document.activeElement).toBe(field)

    await type('lines', IP)
    expect(has('error')).toBe(false)
    expect(disabled('review')).toBe(false)
  })

  it('marks invalid line from preview', async () => {
    previewTargets.mockResolvedValue({ items: [], ips: 0, ranges: 0, invalidLine: 2 })
    // 行號是照送出的原文算的，前面的空行不能先去掉
    await show({ targets: '\n203.0.113.999' })
    await click('review')
    expect(previewTargets).toHaveBeenCalledWith('ban', '\n203.0.113.999')
    expect(title()).toBe('貼上 IP 或網段')
    expect(text('error')).toBe('第 2 行請輸入有效的 IP 位址或 CIDR 網段')
    expect(el('lines').getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(el('lines'))
    expect(has('confirm')).toBe(false)
  })

  it('lists items and range impact', async () => {
    const request = deferred<TargetPreview>()
    previewTargets.mockReturnValue(request.promise)
    await show()
    await click('review')
    expect(title()).toBe('確認封鎖')
    expect(text('busy')).toBe('正在檢查受影響的 IP 與網段…')
    expect(el('busy').querySelector('.ant-spin')?.getAttribute('aria-hidden')).toBe('true')
    expect(disabled('confirm')).toBe(true)

    request.resolve(mixed)
    await flushPromises()

    expect(has('busy')).toBe(false)
    expect(text('counts')).toBe('受影響的 IP：1 · 受影響的網段：1')
    expect(items()).toEqual([IP, RANGE])
    const rows = [...document.querySelectorAll('.waf-target-item')].map((i) => i.textContent)
    expect(rows[0]).not.toContain('會影響')
    expect(rows[1]).toContain('會影響 203.0.113.0/28 內的所有位址')
    expect(has('alert')).toBe(false)
    expect(disabled('confirm')).toBe(false)
  })

  it('shows no affected', async () => {
    previewTargets.mockResolvedValue({ items: [], ips: 0, ranges: 0 })
    await show()
    await click('review')
    expect(text('none')).toBe('沒有需要變更的 IP 或網段')
    expect(has('items')).toBe(false)
    expect(disabled('confirm')).toBe(true)
  })

  it('retries preview after failure', async () => {
    previewTargets.mockRejectedValueOnce(new ApiError('一次最多 200 個項目'))
    await show()
    await click('review')
    expect(text('alert')).toContain('無法確認受影響的 IP 與網段')
    expect(text('alert')).toContain('一次最多 200 個項目')
    expect(disabled('confirm')).toBe(true)

    await click('retry')

    expect(previewTargets).toHaveBeenCalledTimes(2)
    expect(has('alert')).toBe(false)
    expect(items()).toEqual([IP, RANGE])
  })

  it('retriesOnlyFailedTargets', async () => {
    applyTargets.mockResolvedValueOnce({ done: [done(IP)], failed: [{ value: RANGE, msg: 'CrowdSec 連不上' }] })
    const w = await show()
    await type('reason', ' scanner ')
    await click('review')
    await click('confirm')
    expect(applyTargets).toHaveBeenLastCalledWith('ban', `${IP}\n${RANGE}`, '4h', 'scanner')
    expect(text('alert')).toContain('已處理 1 個項目，有 1 個項目無法處理')
    expect(items()).toEqual([RANGE])
    expect(text('items')).toContain('CrowdSec 連不上')
    expect(text('counts')).toBe('受影響的 IP：0 · 受影響的網段：1')
    expect(w.emitted('applied')).toHaveLength(1)
    expect(w.emitted('update:open')).toBeUndefined()

    // 回上一步也不會把已成功的再送一次
    await click('back')
    expect(el<HTMLTextAreaElement>('lines').value).toBe(RANGE)
    previewTargets.mockResolvedValue({ items: [mixed.items[1]], ips: 0, ranges: 1 })
    await click('review')

    applyTargets.mockResolvedValueOnce({ done: [], failed: [{ value: RANGE, msg: '' }] })
    await click('confirm')
    expect(applyTargets).toHaveBeenLastCalledWith('ban', RANGE, '4h', 'scanner')
    expect(text('alert')).toBe('無法處理選取的項目')
    expect(items()).toEqual([RANGE])
    expect(w.emitted('applied')).toHaveLength(1)

    applyTargets.mockResolvedValueOnce({ done: [done(RANGE)], failed: [] })
    await click('confirm')
    expect(applyTargets).toHaveBeenLastCalledWith('ban', RANGE, '4h', 'scanner')
    expect(w.emitted('applied')).toHaveLength(2)
    expect(w.emitted('update:open')).toEqual([[false]])
  })

  it('appends need apply after allow', async () => {
    const success = vi.spyOn(message, 'success')
    applyTargets.mockResolvedValue({ done: [done(IP), done(RANGE)], failed: [] })
    const w = await show({ action: 'allow' })
    expect(has('duration')).toBe(false)
    expect(has('reason')).toBe(false)
    await click('review')
    expect(title()).toBe('確認放行')
    expect(text('impact')).toBe('放行會將這些項目加入既有白名單')
    expect(has('alert')).toBe(false)

    await click('confirm')

    expect(applyTargets).toHaveBeenCalledWith('allow', `${IP}\n${RANGE}`, '4h', '')
    await until(() => expect(document.querySelector('.ant-message')?.textContent).toContain('已處理 2 個項目 白名單要到「設定檔」套用後才對國家封鎖與黑名單生效。'))
    expect(success).toHaveBeenCalledWith(expect.any(String), 8)
    expect(w.emitted('applied')).toHaveLength(1)
    expect(w.emitted('update:open')).toEqual([[false]])
  })

  it('returns focus to trigger on close', async () => {
    const trigger = document.body.appendChild(document.createElement('button'))
    const other = document.body.appendChild(document.createElement('button'))
    outside.push(trigger, other)
    // 開啟時焦點不在觸發按鈕：確認還的是 trigger，不是 Modal 自己記的元素
    other.focus()
    const w = await show({ open: false, trigger }, true)
    await w.setProps({ open: true })
    await until(() => expect(wrap()?.contains(document.activeElement)).toBe(true))
    await click('review')
    await click('cancel')
    expect(w.emitted('update:open')).toEqual([[false]])
    await until(() => expect(document.activeElement).toBe(trigger))
  })

  it.each([
    { state: 'disabled', lands: 'the container' },
    { state: 'enabled', lands: 'the trigger' },
  ])('focuses $lands on close when the trigger is $state', async ({ state }) => {
    const panel = document.body.appendChild(document.createElement('div'))
    panel.tabIndex = 0
    const trigger = panel.appendChild(document.createElement('button'))
    const other = document.body.appendChild(document.createElement('button'))
    outside.push(panel, other)
    other.focus()
    const w = await show({ open: false, trigger }, true)
    await w.setProps({ open: true })
    await until(() => expect(wrap()?.contains(document.activeElement)).toBe(true))
    trigger.disabled = state === 'disabled'
    await click('cancel')
    await until(() => expect(document.activeElement).toBe(trigger.disabled ? panel : trigger))
  })

  it('uses the action picked in the dialog', async () => {
    const w = await show()
    el('action').querySelector('.ant-select-selector')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await flushPromises()
    const allow = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')].find((o) => o.textContent === '放行 IP')!
    allow.click()
    await flushPromises()
    expect(has('duration')).toBe(false)
    await click('review')
    expect(previewTargets).toHaveBeenCalledWith('allow', `${IP}\n${RANGE}`)
    expect(title()).toBe('確認放行')
    expect(w.props('action')).toBe('ban')
  })

  it('drops a preview that arrives after going back or closing', async () => {
    const first = deferred<TargetPreview>()
    const second = deferred<TargetPreview>()
    previewTargets.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const w = await show()
    await click('review')
    await click('back')
    first.resolve({ items: [], ips: 0, ranges: 0, invalidLine: 1 })
    await flushPromises()
    expect(has('error')).toBe(false)

    await click('review')
    await pressEsc()
    expect(w.emitted('update:open')).toEqual([[false]])
    await w.setProps({ open: true })
    second.resolve({ items: [], ips: 0, ranges: 0, invalidLine: 1 })
    await flushPromises()
    expect(title()).toBe('貼上 IP 或網段')
    expect(has('error')).toBe(false)
  })

  it('stays open and sends once while applying', async () => {
    const request = deferred<TargetApplied>()
    applyTargets.mockReturnValue(request.promise)
    const w = await show()
    await click('review')
    el('confirm').click()
    el('confirm').click()
    await flushPromises()
    expect(applyTargets).toHaveBeenCalledTimes(1)
    expect(text('busy')).toBe('正在處理…')
    expect(['cancel', 'back', 'confirm'].map(disabled)).toEqual([true, true, true])

    await pressEsc()
    wrap()!.click()
    await flushPromises()
    expect(document.querySelector('.waf-target-dialog .ant-modal-close')).toBeNull()
    expect(w.emitted('update:open')).toBeUndefined()

    request.resolve({ done: [], failed: [] })
    await flushPromises()
    expect(['cancel', 'back', 'confirm'].map(disabled)).toEqual([false, false, false])
  })

  it('keeps the list when the apply request fails', async () => {
    applyTargets.mockRejectedValue(new ApiError('權限不足'))
    const w = await show()
    await click('review')
    await click('confirm')
    expect(text('alert')).toContain('無法處理選取的項目')
    expect(text('alert')).toContain('權限不足')
    expect(items()).toEqual([IP, RANGE])
    expect(has('retry')).toBe(false)
    expect(disabled('confirm')).toBe(false)
    expect(w.emitted('applied')).toBeUndefined()
  })

  it('leaves the busy state without an error when the session expired', async () => {
    previewTargets.mockRejectedValue(new SessionExpiredError('login'))
    await show()
    await click('review')
    expect(has('busy')).toBe(false)
    expect(has('alert')).toBe(false)
    expect(disabled('confirm')).toBe(true)
  })

  it('starts over with the new props on every open', async () => {
    const w = await show()
    await type('duration', '7d')
    await type('reason', 'x')
    await click('review')
    await click('cancel')
    await w.setProps({ open: true, targets: '198.51.100.51' })
    expect(title()).toBe('貼上 IP 或網段')
    expect(el<HTMLTextAreaElement>('lines').value).toBe('198.51.100.51')
    expect(el<HTMLInputElement>('duration').value).toBe('4h')
    expect(el<HTMLInputElement>('reason').value).toBe('')
  })
})
