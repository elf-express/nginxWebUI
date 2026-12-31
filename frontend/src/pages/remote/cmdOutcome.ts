export type CmdOutcome =
  | { kind: 'rejected'; msg: string }
  | { kind: 'received'; text: string }
  | { kind: 'unknown'; msg: string }

/** success=false 是整批被拒絕、沒有執行；回應不合格式時無法確認是否已執行 */
export function classifyCmd(json: unknown): CmdOutcome {
  const body = (typeof json === 'object' && json !== null ? json : {}) as { success?: unknown; msg?: unknown; obj?: unknown }
  if (body.success === true && typeof body.obj === 'string') return { kind: 'received', text: body.obj }
  const msg = typeof body.msg === 'string' ? body.msg : ''
  return { kind: body.success === false ? 'rejected' : 'unknown', msg }
}
