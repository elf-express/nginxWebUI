import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AiPanel from './AiPanel.vue'
import { setShellMessages } from './i18n'
import { applyFixToSource, loadAiStatus, requestFix } from './ai/api'
import { loadStatus, resetAiFix, startFix } from './ai/store'
import type { AiCandidate, FixResponse } from './ai/types'

vi.mock('./ai/api', () => ({ loadAiStatus: vi.fn(), requestFix: vi.fn(), applyFixToSource: vi.fn() }))

const source: AiCandidate = { type: 'http', id: '7', line: 'ai_e2e_broken on', scope: 'http', page: '/adminPage/http', writable: true }
const fix: FixResponse = { status: 'fix', explanation: 'Unknown directive.', main: true, file: 'nginx.conf', line: 3, original: 'ai_e2e_broken on;', replacement: 'ai_e2e_fixed on;', source, candidates: [source] }
const request = { json: '{}', editMode: false }

beforeEach(() => {
  vi.clearAllMocks()
  resetAiFix()
  setShellMessages({
    'shellStr.aiUnavailable': 'AI chat is not enabled', 'shellStr.aiPanel': 'AI chat panel',
    'aiStr.panelTitle': 'AI config fix', 'aiStr.idle': 'Ask AI when the check fails.', 'aiStr.analyzing': 'Analyzing',
    'aiStr.location': 'File {0}, line {1}', 'aiStr.before': 'Before', 'aiStr.after': 'After', 'aiStr.deleted': '(delete this text)',
    'aiStr.writeBack': 'Apply writes back to: {0} {1}', 'aiStr.candidatesTitle': 'This line may come from:', 'aiStr.noCandidates': 'None found.',
    'aiStr.candidateItem': '{0}: {1}', 'aiStr.apply': 'Apply', 'aiStr.dismiss': 'Dismiss', 'aiStr.retry': 'Retry',
    'aiStr.scopeHttp': 'HTTP parameter', 'aiStr.scopeTemplate': 'Parameter template (not written back)', 'aiStr.errRequest': 'Could not get a fix from AI.',
  })
})
afterEach(() => { document.body.innerHTML = '' })

async function configured(): Promise<void> {
  vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured: true })
  await loadStatus()
}

describe('AI panel', () => {
  it('keeps the E-379 placeholder until AI is configured', () => {
    const wrapper = mount(AiPanel)
    expect(wrapper.text()).toContain('AI chat is not enabled')
    const textarea = wrapper.get('textarea').element as HTMLTextAreaElement
    expect(textarea.disabled).toBe(true)
    // 說明文字只出現一次，停用的輸入框不再重複同一句
    expect(textarea.placeholder).toBe('')
    expect(textarea.getAttribute('aria-label')).toBe('AI chat is not enabled')
    expect(wrapper.find('[data-testid="ai-panel"]').exists()).toBe(false)
  })

  it('status failure shows retry', async () => {
    setShellMessages({ 'shellStr.loadError': 'Unable to load information', 'shellStr.retry': 'Retry', 'shellStr.aiUnavailable': 'AI chat is not enabled', 'aiStr.panelTitle': 'AI config fix' })
    vi.mocked(loadAiStatus).mockRejectedValueOnce(new Error('offline'))
    await loadStatus()
    const wrapper = mount(AiPanel)
    expect(wrapper.text()).toContain('AI chat is not enabled')
    expect(wrapper.get('[role="alert"]').text()).toContain('Unable to load information')
    vi.mocked(loadAiStatus).mockResolvedValueOnce({ configured: true })
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(loadAiStatus).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('h2').text()).toBe('AI config fix')
  })

  it('shows a heading and idle guidance once configured', async () => {
    await configured()
    const wrapper = mount(AiPanel)
    expect(wrapper.get('h2').text()).toBe('AI config fix')
    expect(wrapper.text()).toContain('Ask AI when the check fails.')
  })

  it('shows before, after and the write-back target, and applies on click', async () => {
    await configured()
    vi.mocked(requestFix).mockResolvedValueOnce(fix)
    vi.mocked(applyFixToSource).mockResolvedValueOnce(undefined)
    await startFix(request)
    const wrapper = mount(AiPanel)
    expect(wrapper.get('[data-testid="ai-before"]').text()).toBe('ai_e2e_broken on;')
    expect(wrapper.get('[data-testid="ai-after"]').text()).toBe('ai_e2e_fixed on;')
    expect(wrapper.get('[data-testid="ai-source"]').text()).toBe('Apply writes back to: HTTP parameter ai_e2e_broken on')
    for (const button of wrapper.findAll('button')) expect(button.attributes('type')).toBe('button')
    await wrapper.findAll('button').find((b) => b.text().replace(/\s/g, '') === 'Apply')!.trigger('click')
    await flushPromises()
    expect(applyFixToSource).toHaveBeenCalledOnce()
  })

  it('candidate link uses page as is', async () => {
    await configured()
    const template: AiCandidate = { ...source, id: '9', scope: 'template', page: '/adminPage/template', writable: false }
    vi.mocked(requestFix).mockResolvedValueOnce({ ...fix, source: null, candidates: [source, template] })
    await startFix(request)
    const wrapper = mount(AiPanel)
    const links = wrapper.findAll('a')
    expect(links.map((a) => a.attributes('href'))).toEqual(['/adminPage/http', '/adminPage/template'])
    expect(links[1].text()).toBe('Parameter template (not written back): ai_e2e_broken on')
  })

  it('announces analysis and offers retry after an error', async () => {
    await configured()
    let resolve!: (value: FixResponse) => void
    vi.mocked(requestFix).mockReturnValueOnce(new Promise((r) => { resolve = r }))
    const run = startFix(request)
    const wrapper = mount(AiPanel)
    expect(wrapper.get('[role="status"]').text()).toContain('Analyzing')
    resolve({ status: 'error', code: 'TIMEOUT', message: 'The AI service timed out.', detail: '' })
    await run
    await flushPromises()
    expect(wrapper.text()).toContain('The AI service timed out.')
    vi.mocked(requestFix).mockResolvedValueOnce(fix)
    await wrapper.findAll('button').find((b) => b.text().replace(/\s/g, '') === 'Retry')!.trigger('click')
    await flushPromises()
    expect(requestFix).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="ai-before"]').exists()).toBe(true)
  })

  it('shows the success alert when the check passes', async () => {
    await configured()
    setShellMessages({ 'aiStr.passed': 'nginx -t found no errors.' })
    vi.mocked(requestFix).mockResolvedValueOnce({ status: 'passed' })
    await startFix(request)
    const wrapper = mount(AiPanel)
    expect(wrapper.text()).toContain('nginx -t found no errors.')
  })

  it('shows the deleted marker when the replacement is empty', async () => {
    await configured()
    vi.mocked(requestFix).mockResolvedValueOnce({ ...fix, replacement: '' })
    await startFix(request)
    const wrapper = mount(AiPanel)
    expect(wrapper.get('[data-testid="ai-after"]').text()).toBe('(delete this text)')
  })

  it('shows the error detail block and the empty candidates note', async () => {
    await configured()
    vi.mocked(requestFix).mockResolvedValueOnce({ status: 'error', code: 'HTTP', message: 'Bad reply.', detail: 'raw detail text' })
    await startFix(request)
    const wrapper = mount(AiPanel)
    expect(wrapper.get('pre.ai-panel-code').text()).toBe('raw detail text')
    vi.mocked(requestFix).mockResolvedValueOnce({ ...fix, source: null, candidates: [] })
    await startFix(request)
    await flushPromises()
    expect(wrapper.text()).toContain('None found.')
  })

  describe('applied phase', () => {
    beforeEach(() => {
      setShellMessages({ 'aiStr.apply': 'Apply', 'aiStr.dismiss': 'Dismiss', 'aiStr.panelTitle': 'AI config fix', 'aiStr.candidateItem': '{0}: {1}', 'aiStr.scopeHttp': 'HTTP parameter', 'aiStr.applied': 'Applied.', 'aiStr.overwriteWarn': 'Only the editor changed.', 'aiStr.editModeNote': 'Edit mode note.' })
    })

    it('shows only the confirmation after a write-back', async () => {
      await configured()
      vi.mocked(requestFix).mockResolvedValueOnce(fix)
      vi.mocked(applyFixToSource).mockResolvedValueOnce(undefined)
      await startFix(request)
      const wrapper = mount(AiPanel)
      await wrapper.findAll('button').find((b) => b.text().replace(/\s/g, '') === 'Apply')!.trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('Applied.')
      expect(wrapper.text()).not.toContain('Only the editor changed.')
      expect(wrapper.text()).not.toContain('Edit mode note.')
    })

    it('warns and lists candidates when nothing was written back', async () => {
      await configured()
      vi.mocked(requestFix).mockResolvedValueOnce({ ...fix, source: null, candidates: [source] })
      await startFix(request)
      const wrapper = mount(AiPanel)
      await wrapper.findAll('button').find((b) => b.text().replace(/\s/g, '') === 'Apply')!.trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('Only the editor changed.')
      expect(wrapper.get('a').attributes('href')).toBe('/adminPage/http')
    })

    it('shows the edit-mode note in edit mode', async () => {
      await configured()
      vi.mocked(requestFix).mockResolvedValueOnce(fix)
      await startFix({ json: '{}', editMode: true })
      const wrapper = mount(AiPanel)
      await wrapper.findAll('button').find((b) => b.text().replace(/\s/g, '') === 'Apply')!.trigger('click')
      await flushPromises()
      expect(applyFixToSource).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('Applied.')
      expect(wrapper.text()).toContain('Edit mode note.')
    })

    it('shows the not-found error with Retry instead of Applied when the conf page cannot apply', async () => {
      setShellMessages({ 'aiStr.apply': 'Apply', 'aiStr.dismiss': 'Dismiss', 'aiStr.applied': 'Applied.', 'aiStr.applyNotFound': 'Could not find the text to change.', 'aiStr.retry': 'Retry' })
      await configured()
      vi.mocked(requestFix).mockResolvedValueOnce({ ...fix, source: null })
      await startFix({ json: '{}', editMode: true })
      const notFound = (e: Event) => { (e as CustomEvent<{ handled?: boolean }>).detail.handled = false }
      window.addEventListener('nwu:ai-conf-apply', notFound)
      try {
        const wrapper = mount(AiPanel)
        await wrapper.findAll('button').find((b) => b.text().replace(/\s/g, '') === 'Apply')!.trigger('click')
        await flushPromises()
        expect(wrapper.text()).toContain('Could not find the text to change.')
        expect(wrapper.text()).not.toContain('Applied.')
        expect(wrapper.findAll('button').some((b) => b.text().replace(/\s/g, '') === 'Retry')).toBe(true)
      } finally {
        window.removeEventListener('nwu:ai-conf-apply', notFound)
      }
    })
  })
})
