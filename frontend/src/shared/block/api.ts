import { postRaw, type JsonResult, type Params } from '../http'
import type { BlockContext, BlockKind } from './blockDraft'

export function parseBlock(kind: BlockKind, text: string, context: BlockContext): Promise<JsonResult<{ header: string; body: string }>> {
  return postRaw(`/adminPage/${kind}/parseBlock`, { text, context })
}

/** stream 專用；upstream 的預覽在前端組字串 */
export function previewBlock(id: string, header: string, rawContent: string): Promise<JsonResult<string>> {
  return postRaw('/adminPage/stream/previewBlock', { id, header, rawContent })
}

export function saveBlock(kind: BlockKind, data: Params): Promise<JsonResult<unknown>> {
  return postRaw(`/adminPage/${kind}/saveBlock`, data)
}
