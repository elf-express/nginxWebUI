export interface HttpItem {
  id: string
  name: string
  value?: string | null
  enable: boolean
}

export interface HttpGroup {
  groupName: string
  displayName: string
  description: string
  moduleNote?: string | null
  items: HttpItem[]
}

export interface HttpMapRow {
  id: string
  header: string
  body: string
  legacy: boolean
  enable: boolean
}

export interface HttpPageData {
  groups: HttpGroup[]
  maps: HttpMapRow[]
  lockedGroups: string[]
  mutexGroups: string[]
  isLinux: boolean
  missingRequiredModules: string[]
}

export interface HttpDetail {
  id: string
  name: string
  value?: string | null
}

export interface PanelRow {
  id: string
  name: string
  value: string
  groupName: string
  checked: boolean
  locked: boolean
  mutex: boolean
  moduleMissing: boolean
}
