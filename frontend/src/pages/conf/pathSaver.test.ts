import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPathSaver, invalidFields } from './pathSaver'
import { notifyError } from '../../shared/notify'
import type { SaveCmdResult } from './types'

vi.mock('../../shared/notify')
const paths = { nginxPath: '/old', nginxExe: '/bin/nginx', nginxDir: '' }
const latest = { ...paths, nginxPath: '/new' }

function deferred() {
  let resolve!: (r: SaveCmdResult) => void
  const promise = new Promise<SaveCmdResult>(done => { resolve = done })
  return { promise, resolve }
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
it('debounces typing into one save', async () => {
  const save = vi.fn(async () => paths)
  const saver = createPathSaver(save)
  saver.schedule(paths)
  await vi.advanceTimersByTimeAsync(100)
  saver.schedule({ ...paths, nginxPath: '/intermediate' })
  await vi.advanceTimersByTimeAsync(100)
  saver.schedule(latest)
  await vi.advanceTimersByTimeAsync(499)
  expect(save).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(save).toHaveBeenCalledExactlyOnceWith(latest)
})
it('saveNow sends immediately', async () => {
  const save = vi.fn(async () => latest)
  const saver = createPathSaver(save)
  saver.schedule(paths)
  expect(await saver.saveNow(latest)).toEqual(latest)
  await vi.advanceTimersByTimeAsync(500)
  expect(save).toHaveBeenCalledExactlyOnceWith(latest)
})
it.each([100, 500])('flush waits for pending or in-flight save after %i ms', async delay => {
  const gate = deferred()
  const save = vi.fn(() => gate.promise)
  const saver = createPathSaver(save)
  const done = vi.fn()
  saver.schedule(paths)
  await vi.advanceTimersByTimeAsync(delay)
  const flushed = saver.flush().then(done)
  expect(save).toHaveBeenCalledExactlyOnceWith(paths)
  await Promise.resolve()
  expect(done).not.toHaveBeenCalled()
  gate.resolve(paths)
  await flushed
  expect(done).toHaveBeenCalledOnce()
})
it('serializes edits that arrive during a flush', async () => {
  const gate = deferred()
  const save = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(latest)
  const saver = createPathSaver(save)
  const result = vi.fn()
  saver.onResult(result)
  saver.schedule(paths)
  const flushed = saver.flush()
  saver.schedule(latest)
  expect(save).toHaveBeenCalledTimes(1)
  gate.resolve(paths)
  await flushed
  expect(save).toHaveBeenLastCalledWith(latest)
  expect(result).toHaveBeenLastCalledWith(latest, latest)
})
it('flush without pending resolves and dispose cancels scheduled save', async () => {
  const save = vi.fn()
  const saver = createPathSaver(save)
  saver.schedule(paths)
  saver.dispose()
  await saver.flush()
  await vi.advanceTimersByTimeAsync(500)
  expect(save).not.toHaveBeenCalled()
})
it('notifies on failure and allows flush to finish', async () => {
  const err = Error('network')
  const saver = createPathSaver(vi.fn().mockRejectedValue(err))
  saver.schedule(paths)
  await saver.flush()
  expect(notifyError).toHaveBeenCalledWith(err)
})
it('invalidFields only for non-empty missing keys', () => {
  expect(invalidFields({ ...paths, nginxExe: '/bin/sh' }, { nginxPath: paths.nginxPath })).toEqual(['nginxExe'])
})
it('partial result reaches the listener without a notification', async () => {
  vi.mocked(notifyError).mockClear()
  const partial = { nginxPath: paths.nginxPath }
  const save = vi.fn(async () => partial)
  const saver = createPathSaver(save)
  const listener = vi.fn()
  saver.onResult(listener)
  const sentPaths = { ...paths, nginxExe: '/bin/sh' }
  await saver.saveNow(sentPaths)
  expect(listener).toHaveBeenCalledExactlyOnceWith(sentPaths, partial)
  expect(notifyError).not.toHaveBeenCalled()
  expect(invalidFields(sentPaths, partial)).toEqual(['nginxExe'])
})
