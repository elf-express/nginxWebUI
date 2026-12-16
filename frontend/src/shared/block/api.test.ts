import { beforeEach, expect, it, vi } from 'vitest'
import { postRaw } from '../http'
import { parseBlock, previewBlock, saveBlock } from './api'

vi.mock('../http', () => ({ postRaw: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

it('parseBlock puts the kind in the URL and sends text with context', async () => {
  await parseBlock('upstream', 'server 127.0.0.1:80;', 'http-upstream')
  expect(postRaw).toHaveBeenLastCalledWith('/adminPage/upstream/parseBlock', {
    text: 'server 127.0.0.1:80;',
    context: 'http-upstream',
  })
  await parseBlock('stream', 'proxy_pass x;', 'stream-child')
  expect(postRaw).toHaveBeenLastCalledWith('/adminPage/stream/parseBlock', {
    text: 'proxy_pass x;',
    context: 'stream-child',
  })
})

it('previewBlock always targets the stream endpoint', async () => {
  await previewBlock('7', 'server s', 'body\n')
  expect(postRaw).toHaveBeenLastCalledWith('/adminPage/stream/previewBlock', {
    id: '7',
    header: 'server s',
    rawContent: 'body\n',
  })
})

it('saveBlock forwards the payload unchanged to the kind endpoint', async () => {
  const data = { id: '7', header: 'server s', content: 'body' }
  await saveBlock('upstream', data)
  expect(postRaw).toHaveBeenLastCalledWith('/adminPage/upstream/saveBlock', data)
  await saveBlock('stream', data)
  expect(postRaw).toHaveBeenLastCalledWith('/adminPage/stream/saveBlock', data)
  for (const call of vi.mocked(postRaw).mock.calls) {
    expect(call[0]).toMatch(/^\/adminPage\/(?:upstream|stream)\/saveBlock$/)
  }
})
