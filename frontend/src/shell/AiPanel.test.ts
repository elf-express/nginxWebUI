import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AiPanel from './AiPanel.vue'
import { setMessages } from '../shared/i18n'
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
  setMessages({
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
    const wrapper = mount(AiPanel, { props: { ctx: '' } })
    expect(wrapper.text()).toContain('AI chat is not enabled')
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).disabled).toBe(true)
    expect(wrapper.find('[data-testid="ai-panel"]').exists()).toBe(false)
  })

  it('shows a heading and idle guidance once configured', async () => {
    await configured()
    const wrapper = mount(AiPanel, { props: { ctx: '' } })
    expect(wrapper.get('h2').text()).toBe('AI config fix')
    expect(wrapper.text()).toContain('Ask AI when the check fails.')
  })

  it('shows before, after and the write-back target, and applies on click', async () => {
    await configured()
    vi.mocked(requestFix).mockResolvedValueOnce(fix)
    vi.mocked(applyFixToSource).mockResolvedValueOnce(undefined)
    await startFix(request)
    const wrapper = mount(AiPanel, { props: { ctx: '' } })
    expect(wrapper.get('[data-testid="ai-before"]').text()).toBe('ai_e2e_broken on;')
    expect(wrapper.get('[data-testid="ai-after"]').text()).toBe('ai_e2e_fixed on;')
    expect(wrapper.get('[data-testid="ai-source"]').text()).toBe('Apply writes back to: HTTP parameter ai_e2e_broken on')
    for (const button of wrapper.findAll('button')) expect(button.attributes('type')).toBe('button')
    await wrapper.findAll('button').find((b) => b.text().replace(/\s/g, '') === 'Apply')!.trigger('click')
    await flushPromises()
    expect(applyFixToSource).toHaveBeenCalledOnce()
  })

  it('lists candidate links with the context path when nothing can be written back', async () => {
    await configured()
    const template: AiCandidate = { ...source, id: '9', scope: 'template', page: '/adminPage/template', writable: false }
    vi.mocked(requestFix).mockResolvedValueOnce({ ...fix, source: null, candidates: [source, template] })
    await startFix(request)
    const wrapper = mount(AiPanel, { props: { ctx: '/nginx' } })
    const links = wrapper.findAll('a')
    expect(links.map((a) => a.attributes('href'))).toEqual(['/nginx/adminPage/http', '/nginx/adminPage/template'])
    expect(links[1].text()).toBe('Parameter template (not written back): ai_e2e_broken on')
  })

  it('announces analysis and offers retry after an error', async () => {
    await configured()
    let resolve!: (value: FixResponse) => void
    vi.mocked(requestFix).mockReturnValueOnce(new Promise((r) => { resolve = r }))
    const run = startFix(request)
    const wrapper = mount(AiPanel, { props: { ctx: '' } })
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
})
