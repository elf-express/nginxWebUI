export interface ConfPaths {
  nginxPath: string
  nginxExe: string
  nginxDir: string
}

export interface ConfPageData extends ConfPaths {
  decompose: boolean
  tmp: string
}

export interface ConfFile {
  name: string
  conf: string
}

export interface ConfExt {
  conf: string
  fileList: ConfFile[]
}

export type SaveCmdResult = Partial<ConfPaths>

export interface BakRow {
  id: string
  time: string
}

export interface BakDetail extends BakRow {
  content: string
}

export interface ConfJson {
  nginxPath: string
  nginxContent: string
  subContent: string[]
  subName: string[]
}

export interface DiagMatch {
  detail: string
  descKey: string
  tipKey: string
}

export interface CheckDetail {
  passed: boolean
  timedOut: boolean
  html: string
}

export interface ConnResult {
  server: string
  location: string
  destination: string
  status: string
}
