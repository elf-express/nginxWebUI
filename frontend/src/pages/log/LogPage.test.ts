import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Modal, message } from 'ant-design-vue'
import { SessionExpiredError, get, post } from '../../shared/http'
import { download } from '../../shared/download'
import { notifyError } from '../../shared/notify'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import LogTailPage from '../logTail/LogTailPage.vue'
import type { LogEntry } from './api'
import LogPage from './LogPage.vue'

const { viewerMounted } = vi.hoisted(() => ({ viewerMounted: vi.fn() }))
vi.mock('../../shared/http', async (original) => ({
  ...await original<typeof import('../../shared/http')>(), get: vi.fn(), post: vi.fn(),
}))
vi.mock('../../shared/download', () => ({ download: vi.fn() }))
vi.mock('../../shared/notify', () => ({ notifyError: vi.fn() }))
// 檢視器有自己的測試；替身只記掛載次數，並畫出頁面放進頁首的內容
vi.mock('../logTail/LogTailPage.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    // 動態載入靠這個旗標取 default
    __esModule: true,
    default: defineComponent({
      name: 'LogTailPage',
      props: { id: String, embedded: Boolean },
      emits: ['state'],
      setup(props, { slots }) {
        viewerMounted(props.id)
        return () => h('div', { 'data-testid': 'viewer' }, [slots['path-extra']?.(), slots.actions?.()])
      },
    }),
  }
})

const auto: LogEntry = { id: 'auto-1', path: '/var/log/nginx/access.log', source: 'auto', role: 'access' }
const manual: LogEntry = { id: 'a&b#', path: '/server/custom.log', source: 'manual', role: 'access' }
const errorLog: LogEntry = { id: 'auto-2', path: '/var/log/nginx/error.log', source: 'auto', role: 'error' }
const mountPage = () => mount(LogPage, { global: { stubs: { ServerFilePicker: true } } })
let page: ReturnType<typeof mountPage>
let logs: LogEntry[]

async function open(entries: LogEntry[] = logs) {
  logs = entries
  page = mountPage()
  await flushPromises()
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }))
  const getStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getStyle(element))
  vi.spyOn(Modal, 'confirm').mockImplementation(vi.fn())
  vi.spyOn(message, 'warning').mockImplementation(vi.fn())
  logs = [auto, manual]
  vi.mocked(get).mockImplementation(async (url) =>
    url.endsWith('/list') ? { logs: [...logs] } : { id: manual.id, path: manual.path })
})

afterEach(() => {
  page.unmount()
  Modal.destroyAll()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const tabs = () => page.findAll('[role="tab"]')
const tabTexts = () => tabs().map((tab) => tab.text())
const selected = () => tabs().filter((tab) => tab.attributes('aria-selected') === 'true').map((tab) => tab.text())
const viewer = () => page.getComponent(LogTailPage)
const byId = (id: string) => page.find(`[data-testid="${id}"]`)
const primaryButtons = () => page.findAll('.ant-btn-primary')
const listCalls = () => vi.mocked(get).mock.calls.filter(([url]) => url === '/adminPage/log/list')

async function select(index: number) {
  await tabs()[index].trigger('click')
  await flushPromises()
}

async function click(id: string) {
  await byId(id).trigger('click')
  await flushPromises()
}

async function sendState(state: string) {
  viewer().vm.$emit('state', state)
  await flushPromises()
}

async function submit() {
  document.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!.click()
  await flushPromises()
}

async function savePath(path: string) {
  const input = document.querySelector<HTMLInputElement>('#log-path')!
  input.value = path
  input.dispatchEvent(new Event('input'))
  await submit()
}

it('uses the selected server file when adding and reloads after save', async () => {
  await open()
  await click('log-add')
  await submit()
  expect(message.warning).toHaveBeenCalledWith('commonStr.noDir')
  expect(post).not.toHaveBeenCalled()
  document.querySelector<HTMLButtonElement>('button[aria-label="commonStr.selectFile"]')!.click()
  await flushPromises()
  const picker = page.getComponent(ServerFilePicker)
  expect(picker.props('open')).toBe(true)
  picker.vm.$emit('select', '/chosen')
  picker.vm.$emit('close')
  await flushPromises()
  logs = [auto, manual, { ...manual, id: 'new', path: '/chosen' }]
  await submit()
  expect(post).toHaveBeenCalledWith('/adminPage/log/addOver', { id: '', path: '/chosen' })
  expect(get).toHaveBeenCalledTimes(2)
  expect(selected()).toEqual(['chosen'])
  expect(viewer().props('id')).toBe('new')
})

// 後端的清單遇到相同路徑只留自動那筆
it('adding a path that an auto tab already has selects that tab', async () => {
  await open()
  await select(1)
  await click('log-add')

  await savePath(auto.path)

  expect(post).toHaveBeenCalledWith('/adminPage/log/addOver', { id: '', path: auto.path })
  expect(listCalls()).toHaveLength(2)
  expect(tabTexts()).toEqual(['access.log', 'custom.log'])
  expect(selected()).toEqual(['access.log'])
})

it('editing keeps the log selected after its path changes', async () => {
  // Arrange
  await open([auto, errorLog, manual])
  await select(2)
  // Act
  await click('tab-edit')
  logs = [auto, errorLog, { ...manual, path: '/server/moved.log' }]
  await savePath('/server/moved.log')
  // Assert
  expect(post).toHaveBeenCalledWith('/adminPage/log/addOver', { id: manual.id, path: '/server/moved.log' })
  expect(selected()).toEqual(['moved.log'])
  expect(viewerMounted.mock.calls).toEqual([[auto.id], [manual.id], [manual.id]])
  // 改成自動分頁已有的路徑，手動那筆就不在清單裡
  await click('tab-edit')
  logs = [auto, errorLog]
  await savePath(errorLog.path)
  expect(selected()).toEqual(['error.log'])
})

it('keeps the selected tab when the saved path is not in the list', async () => {
  await open()
  await select(1)
  await click('log-add')

  await savePath('/not/listed.log')

  expect(listCalls()).toHaveLength(2)
  expect(selected()).toEqual(['custom.log'])
})

it('add dialog title is logStr.add', async () => {
  const title = () => document.querySelector('.ant-modal-title')!.textContent
  await open()
  await select(1)

  await click('log-add')
  expect(title()).toBe('logStr.add')
  document.querySelector<HTMLButtonElement>('.ant-modal-close')!.click()
  await flushPromises()
  await click('tab-edit')
  expect(title()).toBe('commonStr.edit')
})

it('keeps the editor open on save error and reports detail errors', async () => {
  await open()
  await select(1)
  const error = new Error('failed')
  vi.mocked(get).mockRejectedValueOnce(error)
  await click('tab-edit')
  expect(notifyError).toHaveBeenCalledWith(error)
  await click('tab-edit')
  expect(get).toHaveBeenCalledWith('/adminPage/log/detail', { id: manual.id })
  vi.mocked(post).mockRejectedValueOnce(error)
  await submit()
  expect(notifyError).toHaveBeenCalledTimes(2)
  expect(document.querySelector<HTMLInputElement>('#log-path')!.value).toBe(manual.path)
  document.querySelector<HTMLButtonElement>('.ant-modal-close')!.click()
  await flushPromises()
  expect(document.querySelector('#log-path')).toBeNull()
})

it('disables adding, editing and deleting while the details load', async () => {
  // Arrange
  await open([manual])
  let answer!: (value: unknown) => void
  vi.mocked(get).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
  const disabled = () => ['log-add', 'tab-edit', 'tab-delete', 'tab-download']
    .filter((id) => byId(id).attributes('disabled') !== undefined)
  // Act
  await click('tab-edit')
  // Assert
  expect(disabled()).toEqual(['log-add', 'tab-edit', 'tab-delete'])
  answer({ id: manual.id, path: manual.path })
  await flushPromises()
  expect(disabled()).toEqual([])
})

it('confirms removal and selects the next tab', async () => {
  // Arrange
  const a: LogEntry = { ...manual, id: 'a', path: '/server/a.log' }
  const b: LogEntry = { ...manual, id: 'b', path: '/server/b.log' }
  await open([auto, errorLog, a, b])
  await select(2)
  const confirmRemoval = async (rest: LogEntry[]) => {
    logs = rest
    await vi.mocked(Modal.confirm).mock.lastCall![0].onOk!()
    await flushPromises()
  }
  // Act
  await click('tab-delete')
  // Assert
  expect(post).not.toHaveBeenCalled()
  await confirmRemoval([auto, errorLog, b])
  expect(post).toHaveBeenCalledWith('/adminPage/log/del', { id: 'a' })
  expect(listCalls()).toHaveLength(2)
  expect(tabTexts()).toEqual(['access.log', 'error.log', 'b.log'])
  expect(selected()).toEqual(['b.log'])

  await click('tab-delete')
  await confirmRemoval([auto, errorLog])
  expect(post).toHaveBeenLastCalledWith('/adminPage/log/del', { id: 'b' })
  expect(tabTexts()).toEqual(['access.log', 'error.log'])
  expect(selected()).toEqual(['error.log'])
})

it('removing the only log shows the empty hint', async () => {
  await open([manual])

  await click('tab-delete')
  logs = []
  await vi.mocked(Modal.confirm).mock.lastCall![0].onOk!()
  await flushPromises()

  expect(byId('log-empty').exists()).toBe(true)
  expect(byId('log-tabs').exists()).toBe(false)
})

it('a failed or cancelled removal changes nothing', async () => {
  // Arrange
  await open()
  await select(1)
  const error = new Error('failed')
  vi.mocked(post).mockRejectedValueOnce(error)
  // Act
  await click('tab-delete')
  await vi.mocked(Modal.confirm).mock.lastCall![0].onOk!()
  // Assert
  expect(notifyError).toHaveBeenCalledWith(error)
  expect(post).toHaveBeenCalledTimes(1)
  // 取消要按真的確認視窗
  vi.mocked(Modal.confirm).mockRestore()
  await click('tab-delete')
  document.querySelector<HTMLButtonElement>('.ant-modal-confirm-btns .ant-btn:not(.ant-btn-primary)')!.click()
  await flushPromises()
  expect(post).toHaveBeenCalledTimes(1)
  expect(listCalls()).toHaveLength(1)
  expect(selected()).toEqual(['custom.log'])
})

it('download uses the tab id and is disabled when the file is missing or unreadable', async () => {
  await open()
  await select(1)
  const disabled = () => byId('tab-download').attributes('disabled') !== undefined
  expect(disabled()).toBe(false)

  await click('tab-download')
  expect(vi.mocked(download).mock.calls).toEqual([['/adminPage/log/down', { id: manual.id }]])

  for (const [state, expected] of [['missing', true], ['ready', false], ['unreadable', true]] as const) {
    await sendState(state)
    expect(disabled(), state).toBe(expected)
  }
})

it('a new viewer starts with the download enabled', async () => {
  // Arrange
  await open()
  await sendState('missing')
  expect(byId('tab-download').attributes('disabled')).toBeDefined()
  // Act
  await select(1)
  // Assert
  expect(byId('tab-download').attributes('disabled')).toBeUndefined()
  await select(0)
  expect(byId('tab-download').attributes('disabled')).toBeUndefined()
})

it('one tab per log, first selected, viewer embedded', async () => {
  await open()

  expect(tabTexts()).toEqual(['access.log', 'custom.log'])
  expect(selected()).toEqual(['access.log'])
  expect(page.findAllComponents(LogTailPage)).toHaveLength(1)
  expect(viewer().props()).toEqual({ id: auto.id, embedded: true })
  expect(page.get('[role="tablist"]').attributes('aria-label')).toBe('logStr.logTabs')
  expect(document.querySelector('iframe, .ant-modal')).toBeNull()
  expect(page.find('iframe, table, input[type="checkbox"]').exists()).toBe(false)
  expect(page.text()).not.toContain('commonStr.delAll')
  expect(page.text()).not.toContain('logStr.tail')
})

it('selecting a tab remounts the viewer with that id', async () => {
  await open()

  await select(1)

  expect(selected()).toEqual(['custom.log'])
  expect(viewerMounted.mock.calls).toEqual([[auto.id], [manual.id]])
  expect(page.findAllComponents(LogTailPage)).toHaveLength(1)
  expect(viewer().props('id')).toBe(manual.id)
  await select(0)
  expect(viewerMounted.mock.calls).toEqual([[auto.id], [manual.id], [auto.id]])
})

// 後端的 guid 只綁一個路徑，改了路徑仍用舊的檢視器會被拒絕
it('remounts the viewer when the path changes, not on a plain reload', async () => {
  // Arrange
  await open()
  await select(1)
  const save = async () => {
    await click('tab-edit')
    await submit()
  }
  // Act
  await save()
  // Assert
  expect(viewerMounted).toHaveBeenCalledTimes(2)
  logs = [auto, { ...manual, path: '/server/moved.log' }]
  await save()
  expect(selected()).toEqual(['moved.log'])
  expect(viewerMounted.mock.calls).toEqual([[auto.id], [manual.id], [manual.id]])
})

it('auto tab shows the source tag and download only', async () => {
  // Arrange
  await open()
  const source = byId('tab-source')
  const shownTips = () => [...document.querySelectorAll<HTMLElement>('.ant-tooltip')]
    .filter((tip) => !tip.classList.contains('ant-tooltip-hidden') && tip.style.display !== 'none')
    .map((tip) => tip.textContent)
  // Assert
  expect(source.text()).toBe('logStr.sourceAuto')
  expect(source.attributes('tabindex')).toBe('0')
  expect(tabs()[0].get('[title]').attributes('title')).toBe(auto.path)
  expect(['tab-download', 'tab-edit', 'tab-delete'].map((id) => byId(id).exists())).toEqual([true, false, false])
  expect(shownTips()).toEqual([])
  await source.trigger('focus')
  await vi.waitFor(() => expect(shownTips()).toEqual(['logStr.autoSourceHint']))
  await source.trigger('blur')
  await vi.waitFor(() => expect(shownTips()).toEqual([]))
  await source.trigger('mouseenter')
  await vi.waitFor(() => expect(shownTips()).toEqual(['logStr.autoSourceHint']))

  await select(1)
  expect(byId('tab-source').text()).toBe('logStr.sourceManual')
  expect(byId('tab-source').attributes('tabindex')).toBeUndefined()
  expect(tabs()[1].get('[title]').attributes('title')).toBe(manual.path)
  expect(['tab-download', 'tab-edit', 'tab-delete'].map((id) => byId(id).text()))
    .toEqual(['logStr.download', 'commonStr.edit', 'commonStr.del'])
})

it('a log without a path still has a tab name', async () => {
  await open([{ ...manual, path: '' }])

  expect(tabTexts()).toEqual(['logStr.path'])
})

it('empty list shows the hint and a single add button', async () => {
  await open([])

  expect(byId('log-empty').text()).toContain('logStr.noLogs')
  expect(byId('log-empty').text()).toContain('logStr.noLogsHint')
  expect(byId('log-tabs').exists()).toBe(false)
  expect(primaryButtons().map((button) => button.text())).toEqual(['logStr.add'])
  await click('log-add')
  expect(document.querySelector('#log-path')).not.toBeNull()
})

it('add button sits at the end of the tab bar', async () => {
  await open()

  expect(page.get('[data-testid="log-tabs"] [role="tablist"] > :last-child').find('[data-testid="log-add"]').exists()).toBe(true)
  expect(primaryButtons().map((button) => button.text())).toEqual(['logStr.add'])
})

it('shows a status without tabs while the first list loads', async () => {
  // Arrange
  let answer!: (value: unknown) => void
  vi.mocked(get).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
  // Act
  await open()
  // Assert
  expect(page.get('[role="status"]').text()).toBe('logStr.loading')
  expect(byId('log-tabs').exists()).toBe(false)
  expect(byId('log-empty').exists()).toBe(false)
  answer({ logs })
  await flushPromises()
  expect(page.find('[role="status"]').exists()).toBe(false)
  expect(tabs()).toHaveLength(2)
  expect(page.get('[role="tablist"]').attributes('aria-label')).toBe('logStr.logTabs')
})

it('list failure shows the page error and reload', async () => {
  // Arrange
  vi.mocked(get).mockRejectedValueOnce(new Error('500'))
  await open()
  expect(page.get('.ant-alert-error').text()).toContain('spaStr.loadFailed')
  expect(byId('log-tabs').exists()).toBe(false)
  expect(byId('log-empty').exists()).toBe(false)
  const reload = page.get('.ant-alert-error button')
  expect(reload.text()).toBe('spaStr.reload')
  // Act
  await reload.trigger('click')
  await flushPromises()
  // Assert
  expect(listCalls()).toHaveLength(2)
  expect(page.find('.ant-alert-error').exists()).toBe(false)
  expect(tabs()).toHaveLength(2)
})

it('an expired session is not a load failure', async () => {
  vi.mocked(get).mockRejectedValueOnce(new SessionExpiredError())

  await open()

  expect(page.find('.ant-alert-error').exists()).toBe(false)
  expect(byId('log-empty').exists()).toBe(false)
})

it.each(['answer', 'failure'])('only the last list request counts: late %s', async (kind) => {
  // Arrange
  await open()
  await select(1)
  let settle!: () => void
  vi.mocked(get).mockReturnValueOnce(new Promise((resolve, reject) => {
    settle = () => (kind === 'answer' ? resolve({ logs: [] }) : reject(new Error('late')))
  }))
  const remove = async () => {
    await click('tab-delete')
    void vi.mocked(Modal.confirm).mock.lastCall![0].onOk!()
    await flushPromises()
  }
  await remove()
  await remove()
  // Act
  settle()
  await flushPromises()
  // Assert
  expect(listCalls()).toHaveLength(3)
  expect(tabTexts()).toEqual(['access.log', 'custom.log'])
  expect(selected()).toEqual(['access.log'])
  expect(page.find('.ant-alert-error').exists()).toBe(false)
})

/** 焦點要掛在 document 上才會移動 */
async function openAttached() {
  logs = [auto, errorLog, manual]
  page = mount(LogPage, { attachTo: document.body, global: { stubs: { ServerFilePicker: true } } })
  await flushPromises()
}

/** 送出按鍵，回傳預設行為有沒有被擋掉 */
async function press(target: Element, key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
  target.dispatchEvent(event)
  await flushPromises()
  return event.defaultPrevented
}

it.each([
  ['ArrowRight', [errorLog, manual, auto]],
  ['ArrowLeft', [manual, errorLog, auto]],
])('%s selects and focuses the neighbouring tab, wrapping around', async (key, order) => {
  await openAttached()
  ;(tabs()[0].element as HTMLElement).focus()

  for (const log of order) {
    expect(await press(document.activeElement!, key)).toBe(true)
    const tab = tabs()[logs.indexOf(log)]
    expect(tab.attributes('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tab.element)
    expect(viewer().props('id')).toBe(log.id)
  }
  expect(viewerMounted).toHaveBeenCalledTimes(4)
})

it('leaves arrow keys alone outside the tabs, with a modifier, and leaves other keys alone', async () => {
  await openAttached()
  await select(2)
  const tab = tabs()[2].element
  const cases: [Element, string, KeyboardEventInit?][] = [
    ...[byId('log-add').element, byId('viewer').element, byId('tab-download').element]
      .flatMap((target): [Element, string][] => [[target, 'ArrowRight'], [target, 'ArrowLeft']]),
    ...(['ctrlKey', 'altKey', 'metaKey', 'shiftKey'] as const).map((name): [Element, string, KeyboardEventInit] =>
      [tab, 'ArrowLeft', { [name]: true }]),
    [tab, 'ArrowDown'],
    [tab, 'Home'],
  ]

  for (const [target, key, modifiers] of cases) {
    expect(await press(target, key, modifiers), `${target.className} ${key} ${JSON.stringify(modifiers)}`).toBe(false)
    expect(selected()).toEqual(['custom.log'])
  }
})

// 重新載入模組才會再跑一次動態載入，放在最後
it('viewer chunk failure shows the message in its place', async () => {
  // Arrange
  // 正式環境由 bootstrap 的 errorHandler 記錄；沒設的話 Vue 在開發模式會改成再丟一次
  const errorHandler = vi.fn()
  vi.resetModules()
  vi.doMock('../logTail/LogTailPage.vue', () => { throw new Error('chunk 404') })
  const { get: freshGet } = await import('../../shared/http')
  vi.mocked(freshGet).mockResolvedValue({ logs })
  const FreshPage = (await import('./LogPage.vue')).default
  // Act
  page = mount(FreshPage, { global: { stubs: { ServerFilePicker: true }, config: { errorHandler } } }) as typeof page
  // Assert
  await vi.waitFor(() => expect(page.find('[role="tabpanel"] .ant-alert-error').exists()).toBe(true))
  expect(page.get('[role="tabpanel"] .ant-alert-error').text()).toBe('spaStr.loadFailed')
  expect(tabs()).toHaveLength(2)
  expect(errorHandler).toHaveBeenCalledTimes(1)
})
