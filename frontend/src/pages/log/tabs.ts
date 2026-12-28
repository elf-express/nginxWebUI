const segments = (path: string) => path.split(/[\\/]+/).filter(Boolean)

/** 分頁標籤：檔名；同名的各自往上加目錄，加到跟其他同名的不一樣為止 */
export function tabLabels(paths: string[]): string[] {
  const all = paths.map(segments)
  const tail = (parts: string[], depth: number) => parts.slice(-depth).join('/')
  return all.map((parts, i) => {
    for (let depth = 1; depth <= parts.length; depth++) {
      const label = tail(parts, depth)
      if (all.every((other, j) => j === i || tail(other, depth) !== label)) return label
    }
    // 目錄用完仍分不出來（完全相同、是別人的尾段）或沒有檔名：用原路徑
    return paths[i]
  })
}

/** 刪掉一個分頁後要選哪個：後一個，沒有就前一個，都沒有是 undefined */
export function selectAfterRemove(ids: string[], removed: string): string | undefined {
  const index = ids.indexOf(removed)
  return ids[index + 1] ?? ids[index - 1]
}
