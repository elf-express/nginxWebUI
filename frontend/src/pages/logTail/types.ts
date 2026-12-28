/** The complete bounded snapshot returned by the saved-log endpoint. */
export interface LogTailData {
  state: 'ready' | 'missing' | 'unreadable'
  path: string
  lines: string[]
  limit: 500
  /** Which kind of log the path holds, and so which columns its lines have. */
  role: 'access' | 'error'
}
