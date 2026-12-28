import { beforeEach, expect, it, vi } from 'vitest'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('../../shared/http', () => ({ get, post }))

import { fetchLogList } from './api'

beforeEach(() => {
  get.mockReset()
  post.mockReset()
})

it('reads the log list with a GET and returns logs', async () => {
  const logs = [
    { id: 'auto-1', path: '/var/log/nginx/access.log', source: 'auto', role: 'access' },
    { id: '7', path: '/srv/error.log', source: 'manual', role: 'error' },
  ]
  get.mockResolvedValue({ logs })

  await expect(fetchLogList()).resolves.toEqual(logs)

  expect(get.mock.calls).toEqual([['/adminPage/log/list']])
  expect(post).not.toHaveBeenCalled()
})
