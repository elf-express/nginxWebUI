import { notifyError } from '../../shared/notify'
import type { ConfPaths, SaveCmdResult } from './types'

type ResultListener = (sent: ConfPaths, result: SaveCmdResult) => void

export interface PathSaver {
  schedule(paths: ConfPaths): void
  saveNow(paths: ConfPaths): Promise<SaveCmdResult>
  flush(): Promise<void>
  dispose(): void
  onResult(listener: ResultListener): void
}

export function createPathSaver(save: (paths: ConfPaths) => Promise<SaveCmdResult>, delayMs = 500): PathSaver {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: ConfPaths | undefined
  let inFlight: Promise<SaveCmdResult> | undefined
  let listener: ResultListener | undefined

  function discardPending() {
    clearTimeout(timer)
    pending = undefined
  }

  async function send(paths: ConfPaths): Promise<SaveCmdResult> {
    try {
      const result = await save(paths)
      listener?.(paths, result)
      return result
    } catch (error) {
      notifyError(error)
      return {}
    }
  }

  function saveNow(paths: ConfPaths) {
    discardPending()
    // saveCmd writes all three fields. Each new request must follow the previous write.
    const request = inFlight ? inFlight.then(() => send(paths)) : send(paths)
    inFlight = request
    void request.then(() => {
      if (inFlight === request) inFlight = undefined
    })
    return request
  }

  async function flush() {
    // More input can arrive while a write is in flight.
    while (pending || inFlight) {
      await (pending ? saveNow(pending) : inFlight)
    }
  }

  return {
    schedule(paths) {
      clearTimeout(timer)
      pending = paths
      timer = setTimeout(() => { if (pending) void saveNow(pending) }, delayMs)
    },
    saveNow,
    flush,
    dispose() {
      discardPending()
      listener = undefined
    },
    onResult(fn) { listener = fn },
  }
}

export function invalidFields(sent: ConfPaths, result: SaveCmdResult): (keyof ConfPaths)[] {
  const keys: (keyof ConfPaths)[] = ['nginxExe', 'nginxDir', 'nginxPath']
  return keys.filter(key => sent[key] !== '' && !Object.hasOwn(result, key))
}
