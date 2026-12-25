import { expect, it, vi } from 'vitest'

const { bootstrap } = vi.hoisted(() => ({ bootstrap: vi.fn() }))
vi.mock('../../shared/bootstrap', () => ({ bootstrap }))
vi.mock('./MonitorPage.vue', () => ({ default: { name: 'MonitorPageMock' } }))

it('mounts MonitorPage through the shared bootstrap', async () => {
  const page = (await import('./MonitorPage.vue')).default

  await import('./main')

  expect(bootstrap.mock.calls).toEqual([[page]])
})
