import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

/**
 * 元素文字被截斷（scrollWidth 大於 clientWidth）時回 true。
 * 焦點還在元素上時保留 true，離開後才重量，避免焦點掉出所在的對話框。
 */
export function useTruncated(el: Ref<HTMLElement | null>, text: () => string): Ref<boolean> {
  const active = ref(false)
  let observer: ResizeObserver | undefined
  let watched: HTMLElement | null = null

  const truncated = (node: HTMLElement) => node.scrollWidth > node.clientWidth

  function onBlur() {
    if (watched) active.value = truncated(watched)
  }

  function measure() {
    const node = el.value
    if (!node) return
    if (truncated(node)) active.value = true
    else if (document.activeElement !== node) active.value = false
  }

  onMounted(() => {
    watched = el.value
    watched?.addEventListener('blur', onBlur)
    measure()
    if (typeof ResizeObserver === 'undefined') window.addEventListener('resize', measure)
    else if (watched) {
      observer = new ResizeObserver(measure)
      observer.observe(watched)
    }
  })
  // 文字改變不會改變元素寬度，ResizeObserver 收不到，所以自己重量
  watch(text, () => nextTick(measure))
  onBeforeUnmount(() => {
    observer?.disconnect()
    window.removeEventListener('resize', measure)
    watched?.removeEventListener('blur', onBlur)
  })

  return active
}
