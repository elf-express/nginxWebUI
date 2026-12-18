export const CODE_EDITOR_OPTIONS = {
  mode: 'nginx',
  theme: 'monokai',
  lineNumbers: true,
  lineWrapping: false,
  tabSize: 4,
  indentUnit: 4,
  matchBrackets: true,
}

export interface CodeMirrorLike {
  getValue(): string
  setValue(value: string): void
  on(event: 'change', callback: () => void): void
  refresh(): void
  toTextArea(): void
  getWrapperElement(): HTMLElement
}

type CodeMirrorGlobal = {
  fromTextArea(element: HTMLTextAreaElement, options: object): CodeMirrorLike
}

export function codeMirrorGlobal(): CodeMirrorGlobal | null {
  return (window as Window & { CodeMirror?: CodeMirrorGlobal }).CodeMirror ?? null
}
