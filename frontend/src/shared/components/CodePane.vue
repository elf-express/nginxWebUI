<script setup lang="ts">
import { computed, ref } from 'vue'
import { lineNumbers } from '../block/blockDraft'

const props = defineProps<{ text: string; ariaLabel: string }>()

const gutter = ref<HTMLElement>()
// 結尾的換行後面沒有內容，畫面不會多一行，行號也不算它
const lines = computed(() => lineNumbers(props.text.replace(/\n$/, '')))

function syncScroll(event: Event): void {
  if (gutter.value) gutter.value.scrollTop = (event.target as HTMLElement).scrollTop
}

/** 全選只選內容，不選到整頁、標題與行號 */
function selectAll(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a') return
  event.preventDefault()
  window.getSelection()?.selectAllChildren(event.currentTarget as HTMLElement)
}

/** 瀏覽器複製時會丟掉最後一個換行，自己放進剪貼簿，複製到的才等於原文 */
function copyExact(event: ClipboardEvent): void {
  const selection = window.getSelection()
  if (!event.clipboardData || !selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  // 選到內容以外的範圍不處理，否則會帶到行號
  if (range.collapsed || !(event.currentTarget as HTMLElement).contains(range.commonAncestorContainer)) return
  event.clipboardData.setData('text/plain', range.toString())
  event.preventDefault()
}
</script>

<template>
  <div class="code-pane">
    <pre ref="gutter" class="code-lines" aria-hidden="true">{{ lines }}</pre>
    <!-- 內容自己就是捲動容器，聚焦後方向鍵才捲得動 -->
    <pre
      class="code-text" tabindex="0" role="region" :aria-label="ariaLabel"
      @scroll="syncScroll" @keydown="selectAll" @copy="copyExact"
    >{{ text }}</pre>
  </div>
</template>

<style scoped>
.code-pane { flex: 1; min-height: 0; display: flex; border: 1px solid #E3DFD5; border-radius: 6px; overflow: hidden; }
.code-lines, .code-text {
  margin: 0; padding: 8px 10px; white-space: pre;
  font: 12px/20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
/* 下方多留空間：內容有水平捲軸時可捲得比行號多，少了這段捲到底會對不齊 */
.code-lines {
  flex: none; box-sizing: border-box; min-width: 42px; padding: 8px 10px 40px 0; overflow: hidden;
  background: #F0EEE6; color: #52514E; text-align: right; user-select: none;
}
.code-text { flex: 1; min-width: 0; overflow: auto; }
/* 往內畫，才不會被外框裁掉 */
.code-text:focus-visible { outline: 2px solid #C6613F; outline-offset: -2px; border-radius: 0 6px 6px 0; }
</style>
