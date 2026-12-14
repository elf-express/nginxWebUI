export interface LogForm {
  id: string
  path: string
}

export function validateLog(form: LogForm): string | null {
  return form.path.trim() ? null : 'commonStr.noDir'
}
