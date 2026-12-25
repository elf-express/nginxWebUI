import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Modal, message } from 'ant-design-vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../../shared/http'
import { setMessages } from '../../../shared/i18n'
import { fetchAsnProfile, setAsnProfile } from '../api'
import AsnCatalog from '../components/AsnCatalog.vue'
import AsnIntents from '../components/AsnIntents.vue'
import AsnLegacyRules from '../components/AsnLegacyRules.vue'
import type { AsnProfile, AsnProfileInfo } from '../types'
import AsnTab from './AsnTab.vue'

vi.mock('../api', () => ({ fetchAsnProfile: vi.fn(), setAsnProfile: vi.fn() }))
enableAutoUnmount(afterEach)

const info = (profile: AsnProfile, crowdsecConfigured = false): AsnProfileInfo => ({ profile, crowdsecConfigured })

beforeEach(() => {
  setMessages({})
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'error').mockImplementation(vi.fn())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(fetchAsnProfile).mockReset().mockResolvedValue(info('light'))
  vi.mocked(setAsnProfile).mockReset().mockResolvedValue()
})
afterEach(() => { vi.restoreAllMocks() })

const AModal = {
  props: ['open', 'title'], emits: ['cancel'],
  template: '<div v-if="open" class="dlg"><button class="x" @click="$emit(\'cancel\')" /><footer><slot name="footer" /></footer></div>',
}
const sourceUrls = { lens: 'https://l/', meta: 'https://m/', blocks: 'https://b/', tools: 'https://t/' }
async function tab(props: { superAdmin?: boolean } = {}) {
  const w = mount(AsnTab, {
    // 沒有接上 document 的 radio 不會觸發原生 change
    attachTo: document.body,
    props: { sourceUrls, superAdmin: true, ...props },
    global: { stubs: { AModal, AsnCatalog: true, AsnIntents: true, AsnLegacyRules: true } },
  })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof tab>>
const radios = (w: W) => w.findAll<HTMLInputElement>('input[type=radio]')
/** 原生 radio 的選取狀態：畫面以它為準，瀏覽器也靠它決定再點一次會不會觸發 change */
const checked = (w: W) => radios(w).map((r) => r.element.checked)
async function pick(w: W, index: number) {
  radios(w)[index].element.click()
  await flushPromises()
}
async function press(w: W, text: string) {
  await w.findAll('.dlg footer button').find((b) => b.text() === text)!.trigger('click')
  await flushPromises()
}

it('banners by profile and crowdsec', async () => {
  const light = await tab()
  expect(light.text()).toContain('asnStr.phase1Banner')
  expect(light.text()).toContain('asnStr.crowdsecRequired')
  expect(light.text()).not.toContain('asnStr.bulkPushWarn')
  for (const profile of ['manual', 'strict'] as const) {
    vi.mocked(fetchAsnProfile).mockResolvedValue(info(profile, true))
    const w = await tab()
    expect(w.text()).toContain('asnStr.phase1Banner')
    expect(w.text()).not.toContain('asnStr.crowdsecRequired')
    expect(w.text()).toContain('asnStr.bulkPushWarn')
  }
})

it('profile radios and tip', async () => {
  const w = await tab()
  expect(w.findAll('.ant-radio-wrapper').map((r) => r.text())).toEqual(['asnStr.profileLight', 'asnStr.profileManual', 'asnStr.profileStrict'])
  expect(checked(w)).toEqual([true, false, false])
  expect(w.get('#asn-profile-label').text()).toBe('asnStr.profile')
  expect(w.get('[role=radiogroup]').attributes('aria-labelledby')).toBe('asn-profile-label')
  expect(w.get('.asn-profile-tip').text()).toBe('asnStr.profileLightTip')
  vi.mocked(fetchAsnProfile).mockResolvedValue(info('strict', true))
  const strict = await tab()
  expect(checked(strict)).toEqual([false, false, true])
  expect(strict.get('.asn-profile-tip').text()).toBe('asnStr.profileStrictTip')
  expect(strict.getComponent(AsnCatalog).props()).toMatchObject({ profile: 'strict', duration: '24h', superAdmin: true })
  expect(strict.getComponent(AsnIntents).props()).toMatchObject({
    profile: 'strict', crowdsecConfigured: true, duration: '24h', superAdmin: true, version: 0,
  })
  expect(strict.getComponent(AsnLegacyRules).props()).toEqual({ superAdmin: true })
})

it('manual sends setProfile without confirm', async () => {
  const w = await tab()
  vi.mocked(fetchAsnProfile).mockResolvedValue(info('manual'))
  await pick(w, 1)
  expect(setAsnProfile).toHaveBeenCalledExactlyOnceWith('manual', undefined)
  expect(Modal.confirm).not.toHaveBeenCalled()
  expect(w.find('.dlg').exists()).toBe(false)
  expect(checked(w)).toEqual([false, true, false])
  expect(w.text()).toContain('asnStr.bulkPushWarn')
  expect(w.get('.asn-profile-tip').text()).toBe('asnStr.profileManualTip')
})

it('close or x reverts radio and sends nothing', async () => {
  vi.mocked(fetchAsnProfile).mockResolvedValue(info('manual', true))
  const w = await tab()
  for (const close of [() => press(w, 'commonStr.close'), () => w.get('.dlg .x').trigger('click')]) {
    await pick(w, 0)
    expect(w.findAll('.dlg footer button')).toHaveLength(3)
    expect(checked(w)).toEqual([true, false, false])
    await close()
    await flushPromises()
    expect(w.find('.dlg').exists()).toBe(false)
    expect(checked(w)).toEqual([false, true, false])
  }
  expect(setAsnProfile).not.toHaveBeenCalled()
  expect(fetchAsnProfile).toHaveBeenCalledTimes(1)
})

it('revoke sends light with revokeMode', async () => {
  vi.mocked(fetchAsnProfile).mockResolvedValue(info('manual', true))
  const w = await tab()
  await pick(w, 0)
  vi.mocked(fetchAsnProfile).mockResolvedValue(info('light', true))
  await press(w, 'asnStr.switchLightRevoke')
  expect(setAsnProfile).toHaveBeenCalledExactlyOnceWith('light', 'revoke')
  expect(checked(w)).toEqual([true, false, false])
})

it('keep is the only choice without crowdsec and sends once', async () => {
  vi.mocked(fetchAsnProfile).mockResolvedValue(info('strict', false))
  const w = await tab()
  await pick(w, 0)
  expect(w.findAll('.dlg footer button').map((b) => b.text())).toEqual(['asnStr.switchLightKeep', 'commonStr.close'])
  const keep = w.get<HTMLButtonElement>('.dlg footer button').element
  keep.click()
  keep.click()
  await flushPromises()
  expect(setAsnProfile).toHaveBeenCalledExactlyOnceWith('light', 'keep')
})

it('profile reloaded after any result', async () => {
  const w = await tab()
  await pick(w, 1)
  expect(fetchAsnProfile).toHaveBeenCalledTimes(2)
  // 伺服器說還是 light：以重讀的結果為準
  expect(checked(w)).toEqual([true, false, false])
  expect(message.error).not.toHaveBeenCalled()
  vi.mocked(setAsnProfile).mockRejectedValueOnce(new ApiError('nope'))
  await pick(w, 2)
  expect(message.error).toHaveBeenCalledExactlyOnceWith('nope')
  expect(fetchAsnProfile).toHaveBeenCalledTimes(3)
  expect(checked(w)).toEqual([true, false, false])
  // 切回 light 會一併撤銷意圖，所以意圖表跟著重讀
  expect(w.getComponent(AsnIntents).props('version')).toBe(2)
  // 失敗後仍可再選
  vi.mocked(fetchAsnProfile).mockResolvedValue(info('strict'))
  await pick(w, 2)
  expect(setAsnProfile).toHaveBeenCalledTimes(3)
  expect(checked(w)).toEqual([false, false, true])
})

it('radios disabled while sending', async () => {
  let done!: () => void
  vi.mocked(setAsnProfile).mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
  const w = await tab()
  await pick(w, 1)
  expect(radios(w).every((r) => r.element.disabled)).toBe(true)
  await pick(w, 2)
  expect(setAsnProfile).toHaveBeenCalledTimes(1)
  done()
  await flushPromises()
  expect(radios(w).some((r) => r.element.disabled)).toBe(false)
})

it('profile load failure shows errorInfo and reload', async () => {
  vi.mocked(fetchAsnProfile).mockRejectedValueOnce(new ApiError('', 500))
  const w = await tab()
  expect(w.get('.ant-alert-error').text()).toContain('commonStr.errorInfo')
  expect(radios(w)).toHaveLength(0)
  expect(w.get('[data-action=asn-profile-reload]').text()).toBe('spaStr.reload')
  await w.get('[data-action=asn-profile-reload]').trigger('click')
  await flushPromises()
  expect(w.find('.ant-alert-error').exists()).toBe(false)
  expect(checked(w)).toEqual([true, false, false])
})

it('reload failure after a successful switch keeps the new profile', async () => {
  const w = await tab()
  vi.mocked(fetchAsnProfile).mockRejectedValueOnce(new ApiError('', 500))
  await pick(w, 1)
  expect(w.find('.ant-alert-error').exists()).toBe(true)
  expect(checked(w)).toEqual([false, true, false])
  expect(w.getComponent(AsnCatalog).props('profile')).toBe('manual')
})

it('late profile reply does not replace a newer one', async () => {
  let late!: (value: AsnProfileInfo) => void
  vi.mocked(fetchAsnProfile).mockRejectedValueOnce(new ApiError('', 500))
  const w = await tab()
  vi.mocked(fetchAsnProfile)
    .mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
    .mockResolvedValueOnce(info('strict'))
  const button = w.get<HTMLButtonElement>('[data-action=asn-profile-reload]').element
  button.click()
  button.click()
  await flushPromises()
  late(info('light'))
  await flushPromises()
  expect(checked(w)).toEqual([false, false, true])
})

it('children share duration and intents-changed bumps version', async () => {
  const w = await tab()
  w.getComponent(AsnIntents).vm.$emit('update:duration', '48h')
  w.getComponent(AsnCatalog).vm.$emit('intents-changed')
  await flushPromises()
  expect(w.getComponent(AsnCatalog).props('duration')).toBe('48h')
  expect(w.getComponent(AsnIntents).props()).toMatchObject({ duration: '48h', version: 1 })
})

it('sources four links with rel', async () => {
  const w = await tab()
  // 原始 textContent：text() 會去頭尾空白。冒號後與分隔點兩側的空白同舊頁
  expect(w.get('.asn-sources').element.textContent).toBe(
    'asnStr.sources: asnStr.sourceLens · asnStr.sourceMeta · asnStr.sourceBlocks · asnStr.sourceTools')
  expect(w.findAll('.asn-sources a').map((a) => [a.text(), a.attributes('href'), a.attributes('target'), a.attributes('rel')])).toEqual([
    ['asnStr.sourceLens', 'https://l/', '_blank', 'noopener noreferrer'],
    ['asnStr.sourceMeta', 'https://m/', '_blank', 'noopener noreferrer'],
    ['asnStr.sourceBlocks', 'https://b/', '_blank', 'noopener noreferrer'],
    ['asnStr.sourceTools', 'https://t/', '_blank', 'noopener noreferrer'],
  ])
})

it('limited disables radios', async () => {
  const w = await tab({ superAdmin: false })
  expect(radios(w).map((r) => r.element.disabled)).toEqual([true, true, true])
  expect(w.getComponent(AsnCatalog).props('superAdmin')).toBe(false)
  expect(w.getComponent(AsnIntents).props('superAdmin')).toBe(false)
  expect(w.getComponent(AsnLegacyRules).props('superAdmin')).toBe(false)
})
