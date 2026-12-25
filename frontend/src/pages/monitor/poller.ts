import { SessionExpiredError } from '../../shared/http'

/** load 在上一次回應後 1 秒再發 */
export const LOAD_DELAY_MS = 1000
/** network 在上一次回應後 2 秒再發 */
export const NETWORK_DELAY_MS = 2000

export interface PollerOptions<T> {
  request: () => Promise<T>
  delayMs: number
  onData: (data: T) => void
  /** 失敗時呼叫一次並停止；登入失效（http.ts 會導向登入頁）不呼叫 */
  onError: (error: unknown) => void
  /** 預設讀 document.hidden */
  isHidden?: () => boolean
}

export interface Poller {
  /** 立刻請求一次 */
  start: () => void
  /** 清掉計時器，在途的回應不再處理 */
  stop: () => void
  /** stop 後 start */
  restart: () => void
  /** 掛在 visibilitychange：隱藏時清掉待跑計時器，回到前景且沒有在途與待跑時立刻請求 */
  onVisibilityChange: () => void
}

/**
 * 不重疊的輪詢（E-624）：上一次成功回應後 delayMs 再發，同時最多一個請求在途；
 * 分頁隱藏時不排下一次，失敗就停止，按重新載入時由呼叫端 restart。
 */
export function createPoller<T>(options: PollerOptions<T>): Poller {
  const { request, delayMs, onData, onError } = options
  const isHidden = options.isHidden ?? (() => document.hidden)
  let running = false
  let inFlight = false
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 每次 start／stop 加一，舊的回應對不上就丟掉 */
  let generation = 0

  function clearTimer(): void {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  function run(): void {
    const id = generation
    inFlight = true
    request().then(
      (data) => {
        if (id !== generation) return
        inFlight = false
        onData(data)
        if (running && !isHidden()) timer = setTimeout(() => {
          timer = undefined
          run()
        }, delayMs)
      },
      (error: unknown) => {
        if (id !== generation) return
        inFlight = false
        running = false
        if (!(error instanceof SessionExpiredError)) onError(error)
      },
    )
  }

  function stop(): void {
    generation++
    running = false
    inFlight = false
    clearTimer()
  }

  function start(): void {
    stop()
    running = true
    run()
  }

  function onVisibilityChange(): void {
    if (!running) return
    if (isHidden()) {
      clearTimer()
    } else if (!inFlight && timer === undefined) {
      run()
    }
  }

  return { start, stop, restart: start, onVisibilityChange }
}
