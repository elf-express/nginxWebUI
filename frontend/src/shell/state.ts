import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

export interface ShellPreferences { leftCollapsed: boolean; rightCollapsed: boolean }
const leftKey = 'nwu.shell.leftCollapsed'
const rightKey = 'nwu.shell.rightCollapsed'

export function readPreferences(storage: Storage | null): ShellPreferences {
  const read = (key: string): boolean => {
    try { return storage?.getItem(key) === 'true' } catch { return false }
  }
  return { leftCollapsed: read(leftKey), rightCollapsed: read(rightKey) }
}
export function writePreferences(storage: Storage | null, prefs: ShellPreferences): void {
  try {
    storage?.setItem(leftKey, String(prefs.leftCollapsed))
    storage?.setItem(rightKey, String(prefs.rightCollapsed))
  } catch { /* 寫入失敗時略過 */ }
}
export function computeLayout(width: number, prefs: ShellPreferences): { top: number; left: number; right: number } {
  return { top: 60, left: width < 768 ? 0 : prefs.leftCollapsed ? 64 : 200, right: width < 1280 || prefs.rightCollapsed ? 0 : 300 }
}
function storageOrNull(): Storage | null {
  try { return window.localStorage } catch { return null }
}
export function useShellState() {
  const storage = storageOrNull()
  const initial = readPreferences(storage)
  const leftCollapsed = ref(initial.leftCollapsed)
  const rightCollapsed = ref(initial.rightCollapsed)
  const leftDrawerOpen = ref(false)
  const rightDrawerOpen = ref(false)
  const width = ref(window.innerWidth)
  const isMobile = computed(() => width.value < 768)
  const isNarrow = computed(() => width.value < 1280)
  const layout = computed(() => computeLayout(width.value, { leftCollapsed: leftCollapsed.value, rightCollapsed: rightCollapsed.value }))
  function persist(): void { writePreferences(storage, { leftCollapsed: leftCollapsed.value, rightCollapsed: rightCollapsed.value }) }
  function toggleLeft(): void {
    if (isMobile.value) { leftDrawerOpen.value = !leftDrawerOpen.value; if (leftDrawerOpen.value) rightDrawerOpen.value = false }
    else { leftCollapsed.value = !leftCollapsed.value; persist() }
  }
  function toggleRight(): void {
    if (isNarrow.value) { rightDrawerOpen.value = !rightDrawerOpen.value; if (rightDrawerOpen.value) leftDrawerOpen.value = false }
    else { rightCollapsed.value = !rightCollapsed.value; persist() }
  }
  function showRight(): void {
    if (isNarrow.value) { rightDrawerOpen.value = true; leftDrawerOpen.value = false }
    else if (rightCollapsed.value) { rightCollapsed.value = false; persist() }
  }
  function resize(): void {
    width.value = window.innerWidth
    if (!isMobile.value) leftDrawerOpen.value = false
    if (!isNarrow.value) rightDrawerOpen.value = false
  }
  onMounted(() => window.addEventListener('resize', resize))
  onBeforeUnmount(() => window.removeEventListener('resize', resize))
  return { leftCollapsed, rightCollapsed, leftDrawerOpen, rightDrawerOpen, isMobile, isNarrow, layout, toggleLeft, toggleRight, showRight }
}
