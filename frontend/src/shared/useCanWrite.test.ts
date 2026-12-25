import { beforeEach, expect, it, vi } from 'vitest'
import { fetchCanWrite } from './role'
import { useCanWrite } from './useCanWrite'

vi.mock('./role', () => ({ fetchCanWrite: vi.fn() }))
beforeEach(() => vi.resetAllMocks())

it('starts read only and unsettled', async () => {
  let resolve!: (value: boolean) => void
  vi.mocked(fetchCanWrite).mockReturnValueOnce(new Promise<boolean>(r => { resolve = r }))
  const { canWrite, roleSettled, loadRole } = useCanWrite()
  expect([canWrite.value, roleSettled.value]).toEqual([false, false])
  expect(fetchCanWrite).not.toHaveBeenCalled()
  const loading = loadRole()
  expect([canWrite.value, roleSettled.value]).toEqual([false, false])
  resolve(true)
  await loading
  expect(roleSettled.value).toBe(true)
})

it('true after the role resolves', async () => {
  vi.mocked(fetchCanWrite).mockResolvedValueOnce(true)
  const { canWrite, roleSettled, loadRole } = useCanWrite()
  const other = useCanWrite()
  await loadRole()
  expect([canWrite.value, roleSettled.value]).toEqual([true, true])
  // 每次呼叫各有一份狀態
  expect([other.canWrite.value, other.roleSettled.value]).toEqual([false, false])
})

it('settles read only on false', async () => {
  vi.mocked(fetchCanWrite).mockResolvedValueOnce(false)
  const { canWrite, roleSettled, loadRole } = useCanWrite()
  await loadRole()
  expect([canWrite.value, roleSettled.value]).toEqual([false, true])
})

it('loadRole returns the same promise', async () => {
  vi.mocked(fetchCanWrite).mockResolvedValue(true)
  const { loadRole } = useCanWrite()
  const first = loadRole()
  expect(loadRole()).toBe(first)
  await first
  expect(loadRole()).toBe(first)
  expect(fetchCanWrite).toHaveBeenCalledTimes(1)
})

it('rejected role keeps read only', async () => {
  vi.mocked(fetchCanWrite).mockRejectedValueOnce(new Error('x'))
  const { canWrite, roleSettled, loadRole } = useCanWrite()
  await expect(loadRole()).resolves.toBeUndefined()
  expect([canWrite.value, roleSettled.value]).toEqual([false, true])
})
