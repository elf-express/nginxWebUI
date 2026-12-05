import { post } from '../../shared/http'
import type { AiCandidate, FixRequest, FixResponse } from './types'

export function loadAiStatus(): Promise<{ configured: boolean }> {
  return post('/adminPage/ai/status')
}

/** 伺服器的 JSON 可能省略 null 欄位，這裡補成 source=null、candidates=[] */
export async function requestFix(request: FixRequest, signal?: AbortSignal): Promise<FixResponse> {
  const response = await post<FixResponse>('/adminPage/ai/fixConf', { json: request.json, editMode: String(request.editMode) }, { signal })
  if (response.status === 'fix') {
    return { ...response, source: response.source ?? null, candidates: response.candidates ?? [] }
  }
  return response
}

export function applyFixToSource(source: AiCandidate, original: string, replacement: string): Promise<void> {
  return post('/adminPage/ai/applyFix', { type: source.type, id: source.id, original, replacement })
}
