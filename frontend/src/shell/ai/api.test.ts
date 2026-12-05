import { beforeEach, describe, expect, it, vi } from 'vitest'
import { post } from '../../shared/http'
import { requestFix } from './api'

vi.mock('../../shared/http', () => ({ post: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

describe('ai api', () => {
  it('normalizes a fix response that lacks source and candidates', async () => {
    vi.mocked(post).mockResolvedValueOnce({ status: 'fix', explanation: 'e', main: true, file: 'nginx.conf', line: 1, original: 'a;', replacement: 'b;' })
    const result = await requestFix({ json: '{}', editMode: false })
    expect(result).toMatchObject({ status: 'fix', source: null, candidates: [] })
  })

  it('passes other statuses through and sends editMode as a string', async () => {
    vi.mocked(post).mockResolvedValueOnce({ status: 'passed' })
    const signal = new AbortController().signal
    expect(await requestFix({ json: '{}', editMode: true }, signal)).toEqual({ status: 'passed' })
    expect(post).toHaveBeenCalledWith('/adminPage/ai/fixConf', { json: '{}', editMode: 'true' }, { signal })
  })
})
