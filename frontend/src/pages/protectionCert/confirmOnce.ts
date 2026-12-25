/**
 * 連按按鈕可能疊出多個確認框。回傳的函式包住確認後的動作：其中一個確認框送出後，
 * 同一輪開的其他確認框全部失效；取消不影響其他確認框，送出後再開的確認框也照常可用。
 */
export function createConfirmOnce() {
  let round = 0
  return <A extends unknown[]>(action: (...args: A) => Promise<void>) => {
    const opened = round
    return async (...args: A): Promise<void> => {
      if (opened !== round) return
      round += 1
      await action(...args)
    }
  }
}
