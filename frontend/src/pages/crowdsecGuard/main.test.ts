import { expect, it, vi } from 'vitest'

const { bootstrap } = vi.hoisted(() => ({ bootstrap: vi.fn() }))
vi.mock('../../shared/bootstrap', () => ({ bootstrap }))
vi.mock('./GuardPage.vue', () => ({ default: { name: 'GuardPageMock' } }))

it('mounts GuardPage through the shared bootstrap without onFail', async () => {
  const page = (await import('./GuardPage.vue')).default

  await import('./main')

  expect(bootstrap.mock.calls).toEqual([[page, '#crowdsecGuardApp']])
})
