import { flushPromises, mount } from '@vue/test-utils'
import { Select, message } from 'ant-design-vue'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionExpiredError } from '../../shared/http'
import type { WafApplyStatus, WafCategory, WafRule, WafRules } from './api'

vi.mock('../../shared/i18n', () => ({
  t: (k: string, ...a: (string | number)[]) => (a.length ? `${k}(${a.join(',')})` : k),
  getLang: () => 'zh_TW',
}))

const { applyWaf, fetchServers, fetchWafApplyStatus, fetchWafRules, notifyError } = vi.hoisted(() => ({
  applyWaf: vi.fn(),
  fetchServers: vi.fn(),
  fetchWafApplyStatus: vi.fn(),
  fetchWafRules: vi.fn(),
  notifyError: vi.fn(),
}))
vi.mock('../../shared/notify', () => ({ notifyError }))
vi.mock('./api', () => ({ applyWaf, fetchServers, fetchWafApplyStatus, fetchWafRules }))

import WafRulesTab from './WafRulesTab.vue'

const PHPUNIT = 'crowdsecurity/vpatch-CVE-2017-9841'
const NO_ORIGINAL = 'crowdsecurity/vpatch-no-original'

// hits 預設 1：沒開「顯示全部」也會列出
const rule = (p: Partial<WafRule>): WafRule => ({
  key: '942100', source: 'crs', category: 'crs-sqli', label: '', description: '', cves: [], hits: 1,
  action: 'count', setting: null, excludedServerIds: [], ...p,
})
const cat = (key: string, source: WafCategory['source']): WafCategory => ({
  key, source, ruleCount: 1, hits: 1, action: source === 'crs' ? 'count' : 'block', setting: null, excludedServerIds: [],
})
const DATA: WafRules = {
  available: true,
  rules: [
    rule({ label: 'SQL Injection Attack Detected via libinjection' }),
    rule({ key: '942200', label: '  ', description: 'Only a description' }),
    rule({ key: '999900', category: 'crs-x', label: 'Unknown family' }),
    rule({ key: PHPUNIT, source: 'vpatch', category: 'vpatch:PHPUnit', label: 'PHPUnit - RCE', description: 'PHPUnit RCE', cves: ['CVE-2017-9841'] }),
    rule({ key: NO_ORIGINAL, source: 'vpatch', category: 'vpatch:_other' }),
  ],
  categories: [cat('vpatch:PHPUnit', 'vpatch'), cat('vpatch:_other', 'vpatch'), cat('crs-sqli', 'crs'), cat('crs-x', 'crs')],
  skippedNames: {},
  last: { state: 'none' },
  inSync: true,
}

beforeAll(() => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never
  // ant Table 會查虛擬元素的樣式，jsdom 沒實作並印警告；只查元素本身
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => real(el))
})

beforeEach(() => {
  vi.clearAllMocks()
  // clearAllMocks 不清 mock…Once 的佇列，失敗的測試會把剩下的回應留給下一個
  fetchWafRules.mockReset().mockResolvedValue(DATA)
  fetchServers.mockResolvedValue([{ id: 's1', name: 'site1' }])
})

async function mountTab(focus = '') {
  const w = mount(WafRulesTab, { props: { focus, focusSeq: 0 }, attachTo: document.body })
  await flushPromises()
  return w
}
type Wrapper = Awaited<ReturnType<typeof mountTab>>

const row = (w: Wrapper, key: string) => w.get(`tr.ant-table-row[data-row-key="${key}"]`)

/** 展開類別後取得規則欄 */
async function ruleCell(w: Wrapper, category: string, key: string) {
  const icon = row(w, category).get('.ant-table-row-expand-icon')
  if (icon.attributes('aria-expanded') !== 'true') {
    await icon.trigger('click')
    await flushPromises()
  }
  return row(w, key).get('td')
}

describe('WafRulesTab plain language', () => {
  it('shows plain names and help for categories', async () => {
    const w = await mountTab()
    const cell = (key: string) => row(w, key).findAll('td')[1]

    expect(cell('crs-sqli').get('.waf-cat-name').text()).toBe('crowdsecWafStr.plainCatCrsSqli')
    expect(cell('crs-sqli').get('.waf-cat-help').text()).toBe('crowdsecWafStr.plainCatCrsSqliHelp')
    expect(cell('vpatch:PHPUnit').get('.waf-cat-name').text()).toBe('PHPUnit')
    expect(cell('vpatch:PHPUnit').get('.waf-cat-help').text()).toBe('crowdsecWafStr.plainCatVpatchHelp')
    expect(cell('vpatch:_other').get('.waf-cat-name').text()).toBe('crowdsecWafStr.catOther')
    expect(cell('vpatch:_other').get('.waf-cat-help').text()).toBe('crowdsecWafStr.plainCatVpatchHelp')
    w.unmount()
  })

  it('names an unknown category as other, without help', async () => {
    const w = await mountTab()

    expect(row(w, 'crs-x').get('.waf-cat-name').text()).toBe('crowdsecWafStr.catOther')
    expect(row(w, 'crs-x').find('.waf-cat-help').exists()).toBe(false)
    const cell = await ruleCell(w, 'crs-x', '999900')
    expect(cell.get('.waf-rule-title').text()).toBe('crowdsecWafStr.plainUnknownTitle(999900)')
    expect(cell.get('.waf-rule-text').text()).toBe('crowdsecWafStr.plainUnknown')
    w.unmount()
  })

  it.each([
    ['crs-sqli', '942100', 'plainFamilyTitle(crowdsecWafStr.plainCatCrsSqli,942100)', 'plainCatCrsSqliRule'],
    ['vpatch:PHPUnit', PHPUNIT, 'plainTitleWithProduct(PHPUnit)', 'plainTextWithProductCve(PHPUnit,CVE-2017-9841)'],
    ['vpatch:_other', NO_ORIGINAL, 'plainCatVpatch', 'plainCatVpatchHelp'],
  ])('shows plain title and sentence for rules: %s', async (category, key, title, text) => {
    const w = await mountTab()
    const cell = await ruleCell(w, category, key)

    expect(cell.get('.waf-rule-title').text()).toBe(`crowdsecWafStr.${title}`)
    expect(cell.get('.waf-rule-text').text()).toBe(`crowdsecWafStr.${text}`)
    w.unmount()
  })

  it('keeps rule id and CVE tags', async () => {
    const w = await mountTab()
    const cell = await ruleCell(w, 'vpatch:PHPUnit', PHPUNIT)

    expect(cell.get('.waf-rule-key').text()).toBe(PHPUNIT)
    expect(cell.findAll('.waf-cve').map((c) => c.text())).toEqual(['CVE-2017-9841'])
    const order = ['waf-rule-key', 'waf-rule-title', 'waf-rule-text', 'waf-cve', 'waf-rule-original']
    expect([...cell.element.children].map((e) => order.find((c) => e.classList.contains(c))).filter(Boolean)).toEqual(order)
    expect((await ruleCell(w, 'crs-sqli', '942100')).find('.waf-cve').exists()).toBe(false)
    w.unmount()
  })

  it.each([
    ['crs-sqli', '942100', ['originalName'], ['SQL Injection Attack Detected via libinjection']],
    ['crs-sqli', '942200', ['originalDescription'], ['Only a description']],
    ['vpatch:PHPUnit', PHPUNIT, ['originalName', 'originalDescription'], ['PHPUnit - RCE', 'PHPUnit RCE']],
  ])('shows only non-empty original fields: %s %s', async (category, key, names, values) => {
    const w = await mountTab()
    const original = (await ruleCell(w, category, key)).get('details.waf-rule-original')

    expect(original.attributes('open')).toBeUndefined()
    expect(original.get('summary').text()).toBe('crowdsecWafStr.originalEnglish')
    expect(original.get('summary').attributes('aria-label')).toBe(`crowdsecWafStr.originalEnglishRule(${key})`)
    expect(original.findAll('dt').map((d) => d.text())).toEqual(names.map((n) => `crowdsecWafStr.${n}`))
    expect(original.findAll('dd').map((d) => d.text())).toEqual(values)
    expect(original.text()).not.toContain('crowdsecWafStr.originalMissing')
    w.unmount()
  })

  it('says the original is missing when label and description are both empty', async () => {
    const w = await mountTab()
    const original = (await ruleCell(w, 'vpatch:_other', NO_ORIGINAL)).get('details.waf-rule-original')

    expect(original.find('dl').exists()).toBe(false)
    expect(original.text()).toContain('crowdsecWafStr.originalMissing')
    w.unmount()
  })
})

/** 自己決定何時回應的請求 */
function deferred<T>() {
  let resolve = (_: T) => {}
  let reject = (_: Error) => {}
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
type Deferred<T> = ReturnType<typeof deferred<T>>

describe('WafRulesTab load states', () => {
  const searchBox = (w: Wrapper) => w.get('.waf-search input')
  const rowKeys = (w: Wrapper) => w.findAll('tr.ant-table-row').map((r) => r.attributes('data-row-key'))
  const emptyTexts = (w: Wrapper) => w.findAll('.waf-section').map((s) => {
    const placeholder = s.find('.ant-table-placeholder')
    return placeholder.exists() ? placeholder.text() : null
  })
  const announced = (w: Wrapper) => w.get('.waf-live').text()

  async function retry(w: Wrapper) {
    await w.get('button.waf-retry').trigger('click')
    await flushPromises()
  }

  it('shows loading text', async () => {
    const list = deferred<WafRules>()
    fetchWafRules.mockReturnValueOnce(list.promise)
    const w = await mountTab()

    expect(w.get('.waf-loading').attributes('aria-busy')).toBe('true')
    expect(w.get('.waf-loading [role="status"]').text()).toBe('crowdsecWafStr.plainListLoading')

    list.resolve(DATA)
    await flushPromises()
    expect(w.find('.waf-loading').exists()).toBe(false)
    expect(rowKeys(w)).toContain('crs-sqli')
    expect(w.get('.waf-live').attributes('aria-live')).toBe('polite')
    expect(announced(w)).toBe('')
    w.unmount()
  })

  it('retries after an error and announces recovery', async () => {
    fetchWafRules.mockRejectedValueOnce(new Error('lapi down'))
    const w = await mountTab()
    const live = w.get('.waf-live').element

    expect(w.get('.waf-error .ant-alert-message').text()).toBe('crowdsecWafStr.plainListError')
    expect(w.get('.waf-error .ant-alert-description').text()).toBe('lapi down')
    expect(w.get('button.waf-retry').attributes('type')).toBe('button')
    expect(w.get('button.waf-retry').text()).toBe('commonStr.wafRetry')
    expect(w.find('.waf-section').exists()).toBe(false)
    expect(announced(w)).toBe('')

    await retry(w)
    expect(w.find('.waf-error').exists()).toBe(false)
    expect(w.get('[data-source="vpatch"]').find('tr[data-row-key="vpatch:PHPUnit"]').exists()).toBe(true)
    expect(w.get('[data-source="crs"]').find('tr[data-row-key="crs-sqli"]').exists()).toBe(true)
    expect(announced(w)).toBe('crowdsecWafStr.plainListRecovered')
    // 宣布區要一直是同一個節點，讀屏才會念出變動
    expect(w.get('.waf-live').element).toBe(live)
    w.unmount()
  })

  it('does not announce recovery when the retry fails again', async () => {
    fetchWafRules.mockRejectedValueOnce(new Error('first')).mockRejectedValueOnce(new Error('second'))
    const w = await mountTab()

    await retry(w)

    expect(w.get('.waf-error .ant-alert-description').text()).toBe('second')
    expect(announced(w)).toBe('')
    w.unmount()
  })

  it('stays silent when the session expired during a retry', async () => {
    fetchWafRules.mockRejectedValueOnce(new Error('first')).mockRejectedValueOnce(new SessionExpiredError())
    const w = await mountTab()

    await retry(w)

    expect(w.find('.waf-error').exists()).toBe(false)
    expect(announced(w)).toBe('')
    w.unmount()
  })

  it.each([
    ['succeeds', () => fetchWafRules.mockResolvedValueOnce(DATA), false],
    ['fails again', () => fetchWafRules.mockRejectedValueOnce(new Error('second')), true],
  ])('keeps keyboard focus in the tab when the retry %s', async (_, nextReply, failed) => {
    fetchWafRules.mockRejectedValueOnce(new Error('first'))
    nextReply()
    const w = await mountTab()
    const button = w.get('button.waf-retry').element as HTMLButtonElement
    button.focus()
    expect(document.activeElement).toBe(button)

    await retry(w)

    expect(w.find('.waf-error').exists()).toBe(failed)
    expect(document.activeElement).toBe(w.get('section.waf-rules').element)
    w.unmount()
  })

  it('switches the empty text with the view mode', async () => {
    fetchWafRules.mockResolvedValue({ ...DATA, rules: DATA.rules.map((r) => ({ ...r, hits: 0 })) })
    const w = await mountTab()
    expect(emptyTexts(w)).toEqual(['crowdsecWafStr.emptyHits', 'crowdsecWafStr.emptyHits'])

    await searchBox(w).setValue('no-such-rule')
    expect(emptyTexts(w)).toEqual(['crowdsecWafStr.plainListEmpty', 'crowdsecWafStr.plainListEmpty'])

    await searchBox(w).setValue('')
    expect(emptyTexts(w)).toEqual(['crowdsecWafStr.emptyHits', 'crowdsecWafStr.emptyHits'])

    await w.get('.waf-show-all-switch').trigger('click')
    expect(emptyTexts(w)).toEqual([null, null])

    await searchBox(w).setValue('no-such-rule')
    expect(emptyTexts(w)).toEqual(['crowdsecWafStr.plainListEmpty', 'crowdsecWafStr.plainListEmpty'])
    w.unmount()
  })

  it('names the expand button with the category', async () => {
    const w = await mountTab()
    const button = row(w, 'crs-sqli').get('button.ant-table-row-expand-icon')

    expect(button.attributes()).toMatchObject({
      type: 'button', 'aria-expanded': 'false', 'aria-label': 'crowdsecWafStr.expandCategory(crowdsecWafStr.plainCatCrsSqli)',
    })
    expect(button.classes()).toContain('ant-table-row-expand-icon-collapsed')
    expect(row(w, 'vpatch:PHPUnit').get('.ant-table-row-expand-icon').attributes('aria-label')).toBe('crowdsecWafStr.expandCategory(PHPUnit)')

    await button.trigger('click')
    const opened = row(w, 'crs-sqli').get('button.ant-table-row-expand-icon')
    expect(opened.attributes()).toMatchObject({
      'aria-expanded': 'true', 'aria-label': 'crowdsecWafStr.collapseCategory(crowdsecWafStr.plainCatCrsSqli)',
    })
    expect(opened.classes()).toContain('ant-table-row-expand-icon-expanded')
    expect(w.find('tr[data-row-key="942100"]').exists()).toBe(true)

    await opened.trigger('click')
    expect(row(w, 'crs-sqli').get('.ant-table-row-expand-icon').attributes('aria-expanded')).toBe('false')
    w.unmount()
  })

  it('focuses the linked rule once the first load succeeds on retry', async () => {
    fetchWafRules.mockRejectedValueOnce(new Error('lapi down'))
    const w = await mountTab(PHPUNIT)

    await retry(w)

    expect((searchBox(w).element as HTMLInputElement).value).toBe(PHPUNIT)
    expect(w.get('.waf-show-all-switch').attributes('aria-checked')).toBe('true')
    expect(rowKeys(w)).toEqual(['vpatch:PHPUnit', PHPUNIT])
    w.unmount()
  })

  it('keeps the tables, search and expansion while reloading after apply', async () => {
    fetchWafRules.mockResolvedValue({ ...DATA, inSync: false })
    applyWaf.mockResolvedValue({ requestId: 'r1' })
    const w = await mountTab(PHPUNIT)
    await searchBox(w).setValue('942')
    await ruleCell(w, 'crs-sqli', '942100')
    const list = deferred<WafRules>()
    fetchWafRules.mockReturnValueOnce(list.promise)

    await w.get('.waf-apply').trigger('click')
    await vi.waitFor(() => expect(w.findAll('.ant-spin-text').map((s) => s.text())).toEqual(Array(2).fill('crowdsecWafStr.plainListLoading')))
    expect(rowKeys(w)).toEqual(['crs-sqli', '942100', '942200'])

    list.resolve(DATA)
    await vi.waitFor(() => expect(w.find('.ant-spin-text').exists()).toBe(false))
    expect((searchBox(w).element as HTMLInputElement).value).toBe('942')
    expect(rowKeys(w)).toEqual(['crs-sqli', '942100', '942200'])
    expect(announced(w)).toBe('')
    w.unmount()
  })
})

describe('WafRulesTab apply', () => {
  const POLL_MS = 2000
  const PENDING: WafApplyStatus = { state: 'pending', requestId: 'r1' }
  const OUT_OF_SYNC: WafRules = { ...DATA, inSync: false }

  // 只換掉輪詢用的計時器，不真的等 2 秒
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    applyWaf.mockReset().mockResolvedValue({ requestId: 'r1' })
    fetchWafApplyStatus.mockReset().mockResolvedValue(PENDING)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function clickApply(w: Wrapper) {
    await w.get('.waf-apply').trigger('click')
    await flushPromises()
  }
  async function nextPoll(times = 1) {
    await vi.advanceTimersByTimeAsync(POLL_MS * times)
    await flushPromises()
  }
  const applying = (w: Wrapper) => w.get('.waf-apply').classes().includes('ant-btn-loading')

  /** 改下拉選單的值；selector 是選單所在的列與 class */
  async function choose(w: Wrapper, key: string, cls: string, value: string | string[]) {
    const root = row(w, key).get(`.${cls}`).element
    w.findAllComponents(Select).find((c) => c.element === root)!.vm.$emit('change', value)
    await flushPromises()
  }

  it('says there is nothing to apply without changes', async () => {
    const info = vi.spyOn(message, 'info').mockReturnValue(undefined as never)
    const w = await mountTab()

    await clickApply(w)

    expect(info).toHaveBeenCalledExactlyOnceWith('crowdsecWafStr.noChanges')
    expect(applyWaf).not.toHaveBeenCalled()
    w.unmount()
  })

  it('counts edited actions and exclusions and sends only those', async () => {
    fetchWafRules.mockResolvedValue({ ...DATA, skippedNames: { s1: ['*.example.com'] } })
    const w = await mountTab()
    await ruleCell(w, 'crs-sqli', '942100')
    expect(w.find('.waf-changes').exists()).toBe(false)

    await choose(w, 'crs-sqli', 'waf-cat-action', 'log')
    await choose(w, 'vpatch:PHPUnit', 'waf-cat-exclude', ['s1'])
    await choose(w, '942100', 'waf-rule-action', 'off')
    await choose(w, '942200', 'waf-rule-exclude', ['s1'])
    expect(w.get('.waf-changes').text()).toBe('crowdsecWafStr.changes(4)')
    // 排除的站台有不支援的網域時，在那一列提醒
    expect(row(w, 'vpatch:PHPUnit').get('.waf-skipped').text()).toBe('crowdsecWafStr.skippedNames(*.example.com)')
    expect(row(w, '942200').get('.waf-skipped').text()).toBe('crowdsecWafStr.skippedNames(*.example.com)')

    await choose(w, '942100', 'waf-rule-action', 'inherit')
    expect(w.get('.waf-changes').text()).toBe('crowdsecWafStr.changes(3)')

    await clickApply(w)
    expect(JSON.parse(applyWaf.mock.calls[0][0])).toEqual([
      { scope: 'category', ruleKey: 'crs-sqli', action: 'log', excludedServerIds: '' },
      { scope: 'category', ruleKey: 'vpatch:PHPUnit', action: 'block', excludedServerIds: 's1' },
      { scope: 'rule', ruleKey: '942200', action: 'inherit', excludedServerIds: 's1' },
    ])
    expect(w.find('.waf-changes').exists()).toBe(false)
    w.unmount()
  })

  it('polls until the apply succeeds, then refreshes the sync state', async () => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const w = await mountTab()
    expect(w.find('.waf-not-applied').exists()).toBe(true)

    await clickApply(w)
    expect(applying(w)).toBe(true)
    expect(w.get('.waf-status').text()).toBe('crowdsecWafStr.applying')
    expect(fetchWafApplyStatus).not.toHaveBeenCalled()

    await nextPoll()
    expect(fetchWafApplyStatus).toHaveBeenCalledExactlyOnceWith('r1')
    expect(applying(w)).toBe(true)

    fetchWafApplyStatus.mockResolvedValue({ state: 'ok', requestId: 'r1', at: '12:00' })
    fetchWafRules.mockResolvedValue(DATA)
    await nextPoll()
    expect(w.get('.waf-status').text()).toBe('crowdsecWafStr.applyOk(12:00)')
    expect(w.find('.waf-not-applied').exists()).toBe(false)
    expect(applying(w)).toBe(false)

    await nextPoll(3)
    expect(fetchWafApplyStatus).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('shows why the apply failed, even if the sync state cannot be read', async () => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const w = await mountTab()
    await clickApply(w)
    fetchWafApplyStatus.mockResolvedValue({ state: 'failed', requestId: 'r1', message: 'bad yaml' })
    fetchWafRules.mockRejectedValue(new Error('offline'))

    await nextPoll()

    expect(w.get('.waf-status').text()).toBe('crowdsecWafStr.applyFailed(bad yaml)')
    expect(w.find('.waf-not-applied').exists()).toBe(true)
    expect(w.find('.waf-error').exists()).toBe(false)
    expect(applying(w)).toBe(false)
    w.unmount()
  })

  it('gives up polling after 15 tries', async () => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const w = await mountTab()
    await clickApply(w)

    await nextPoll(14)
    expect(w.get('.waf-status').text()).toBe('crowdsecWafStr.applying')

    await nextPoll()
    expect(w.get('.waf-status').text()).toBe('crowdsecWafStr.applyPending')
    expect(applying(w)).toBe(false)

    await nextPoll(3)
    expect(fetchWafApplyStatus).toHaveBeenCalledTimes(15)
    w.unmount()
  })

  it('stops polling and reports when the status cannot be read', async () => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const w = await mountTab()
    await clickApply(w)
    const err = new Error('status down')
    fetchWafApplyStatus.mockRejectedValue(err)

    await nextPoll(3)

    expect(fetchWafApplyStatus).toHaveBeenCalledOnce()
    expect(notifyError).toHaveBeenCalledExactlyOnceWith(err)
    expect(w.get('.waf-status').text()).toBe('crowdsecWafStr.applyPending')
    expect(applying(w)).toBe(false)
    w.unmount()
  })

  it('reports a rejected apply and does not poll', async () => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const err = new Error('denied')
    applyWaf.mockRejectedValue(err)
    const w = await mountTab()

    await clickApply(w)
    await nextPoll()

    expect(notifyError).toHaveBeenCalledExactlyOnceWith(err)
    expect(fetchWafApplyStatus).not.toHaveBeenCalled()
    expect(applying(w)).toBe(false)
    w.unmount()
  })

  it('warns when the linked rule does not exist', async () => {
    const warning = vi.spyOn(message, 'warning').mockReturnValue(undefined as never)
    const w = await mountTab('no-such-rule')

    expect(warning).toHaveBeenCalledExactlyOnceWith('crowdsecWafStr.ruleNotFound(no-such-rule)')
    expect((w.get('.waf-search input').element as HTMLInputElement).value).toBe('')
    w.unmount()
  })

  it('resumes polling an apply that is still pending', async () => {
    fetchWafRules.mockResolvedValue({ ...DATA, last: { state: 'pending', requestId: 'r9' } })
    fetchWafApplyStatus.mockResolvedValue({ state: 'ok', requestId: 'r9', at: '12:00' })
    const w = await mountTab()
    expect(applying(w)).toBe(true)
    expect(w.get('.waf-status').text()).toBe('crowdsecWafStr.applying')

    await nextPoll()

    expect(fetchWafApplyStatus).toHaveBeenCalledExactlyOnceWith('r9')
    expect(w.get('.waf-status').text()).toBe('crowdsecWafStr.applyOk(12:00)')
    expect(applying(w)).toBe(false)
    w.unmount()
  })

  it('ignores a rule list that arrives after unmount', async () => {
    const warning = vi.spyOn(message, 'warning').mockReturnValue(undefined as never)
    const list = deferred<WafRules>()
    fetchWafRules.mockReturnValueOnce(list.promise)
    const w = await mountTab('no-such-rule')

    w.unmount()
    list.resolve({ ...DATA, last: { state: 'pending', requestId: 'r9' } })
    await flushPromises()
    await nextPoll()

    expect(warning).not.toHaveBeenCalled()
    expect(fetchWafApplyStatus).not.toHaveBeenCalled()
  })

  it.each([
    ['resolved', (d: Deferred<{ requestId: string }>) => d.resolve({ requestId: 'r1' })],
    ['rejected', (d: Deferred<{ requestId: string }>) => d.reject(new Error('denied'))],
  ])('stops when the apply is %s after unmount', async (_, settle) => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const apply = deferred<{ requestId: string }>()
    applyWaf.mockReturnValue(apply.promise)
    const w = await mountTab()
    await clickApply(w)

    w.unmount()
    settle(apply)
    await flushPromises()
    await nextPoll()

    expect(fetchWafRules).toHaveBeenCalledOnce()
    expect(fetchWafApplyStatus).not.toHaveBeenCalled()
    expect(notifyError).not.toHaveBeenCalled()
  })

  it.each([
    ['resolved', (d: Deferred<WafApplyStatus>) => d.resolve({ state: 'ok', requestId: 'r1' })],
    ['rejected', (d: Deferred<WafApplyStatus>) => d.reject(new Error('status down'))],
  ])('stops when a status request is %s after unmount', async (_, settle) => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const reply = deferred<WafApplyStatus>()
    fetchWafApplyStatus.mockReturnValue(reply.promise)
    const w = await mountTab()
    await clickApply(w)
    await nextPoll()
    expect(fetchWafRules).toHaveBeenCalledTimes(2)

    w.unmount()
    settle(reply)
    await flushPromises()
    await nextPoll()

    expect(fetchWafRules).toHaveBeenCalledTimes(2)
    expect(fetchWafApplyStatus).toHaveBeenCalledOnce()
    expect(notifyError).not.toHaveBeenCalled()
  })

  it('does not start polling when unmounted during the reload after apply', async () => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const w = await mountTab()
    const list = deferred<WafRules>()
    fetchWafRules.mockReturnValueOnce(list.promise)
    await clickApply(w)

    w.unmount()
    list.resolve(OUT_OF_SYNC)
    await flushPromises()
    await nextPoll()

    expect(fetchWafApplyStatus).not.toHaveBeenCalled()
  })

  it('cancels the next poll on unmount', async () => {
    fetchWafRules.mockResolvedValue(OUT_OF_SYNC)
    const w = await mountTab()
    await clickApply(w)

    w.unmount()
    await nextPoll()

    expect(fetchWafApplyStatus).not.toHaveBeenCalled()
  })
})
