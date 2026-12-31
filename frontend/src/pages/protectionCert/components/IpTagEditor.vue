<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { Button, Input, message } from 'ant-design-vue'
import { t } from '../../../shared/i18n'
import { addIps, ipStats, matchesFilter, pasteNeedsSplit, splitText, splitTyped, type IpTag } from '../ipTags'
import BatchImportModal from './BatchImportModal.vue'

defineProps<{ readonly?: boolean }>()
const tags = defineModel<IpTag[]>('tags', { required: true })

const filter = ref('')
const typed = ref('')
const importing = ref(false)
const flashIndex = ref<number | null>(null)
let flashTimer: ReturnType<typeof setTimeout> | undefined
let pasteTimer: ReturnType<typeof setTimeout> | undefined

const stats = computed(() => ipStats(tags.value, filter.value))
// 保留原本的 index：移除與閃動都以完整清單的位置為準
const shown = computed(() => {
  const all = tags.value.map((tag, index) => ({ tag, index }))
  return filter.value === '' ? all : all.filter(({ tag }) => matchesFilter(tag, filter.value))
})

function flash(index: number | null): void {
  clearTimeout(flashTimer)
  flashIndex.value = index
  if (index !== null) flashTimer = setTimeout(() => { flashIndex.value = null }, 300)
}

function add(values: string[]): void {
  if (!values.length) return
  const result = addIps(tags.value, values)
  if (result.added > 0) tags.value = result.tags
  flash(result.duplicateIndex)
}

function remove(index: number): void {
  flash(null)
  tags.value = tags.value.filter((_, i) => i !== index)
}

/** 把輸入框裡還沒按 Enter 的內容加入標籤 */
function commitInput(): void {
  add(splitTyped(typed.value))
  typed.value = ''
}

function onKeydown(event: KeyboardEvent): void {
  // 輸入法組字中的 Enter 是選字；Safari 的 isComposing 已是 false，只剩 keyCode 229
  if (event.isComposing || event.keyCode === 229) return
  if (event.key !== 'Enter' && event.key !== ',') return
  event.preventDefault()
  commitInput()
}

// paste 事件發生時輸入框還沒有新內容，等一下再讀
function onPaste(): void {
  clearTimeout(pasteTimer)
  pasteTimer = setTimeout(() => {
    if (!pasteNeedsSplit(typed.value)) return
    add(splitText(typed.value))
    typed.value = ''
  }, 50)
}

function onImport(values: string[]): void {
  const result = addIps(tags.value, values)
  if (result.added === 0) return
  tags.value = result.tags
  message.success(t('denyAllowStr.importedCount', result.added))
}

onBeforeUnmount(() => {
  clearTimeout(flashTimer)
  clearTimeout(pasteTimer)
})

defineExpose({ commitInput })
</script>

<template>
  <div class="ip-tag-wrap">
    <div class="ip-tag-bar">
      <Input
        v-model:value="filter"
        class="ip-tag-search"
        :placeholder="t('denyAllowStr.searchIp')"
        :aria-label="t('denyAllowStr.searchIp')"
        :disabled="readonly"
        autocomplete="off"
      />
      <span class="ip-tag-stats">
        <span>{{ `${t('denyAllowStr.totalIps')}: ${stats.total}` }}</span>
        {{ ' ' }}
        <span v-if="stats.invalid > 0" class="ip-tag-invalid-count">{{ `${t('denyAllowStr.invalidIps')}: ${stats.invalid}` }}</span>
        {{ ' ' }}
        <span v-if="stats.matched !== null">{{ t('denyAllowStr.matchedCount', stats.matched) }}</span>
      </span>
      <Button v-if="!readonly" size="small" class="ip-tag-import" data-action="ip-batch-import" @click="importing = true">
        {{ t('denyAllowStr.batchImport') }}
      </Button>
    </div>
    <div class="ip-tag-container">
      <div v-if="stats.total === 0" class="ip-tag-empty">{{ t('denyAllowStr.inputPlaceholder') }}</div>
      <div v-else-if="!shown.length" class="ip-tag-empty">--</div>
      <span
        v-for="{ tag, index } in shown"
        :key="index"
        :class="['ip-tag', tag.valid ? 'ip-tag-valid' : 'ip-tag-invalid', { 'ip-tag-flash': index === flashIndex }]"
      >
        <span class="ip-tag-text">{{ tag.ip }}</span>
        <button
          v-if="!readonly"
          type="button"
          class="ip-tag-remove"
          :aria-label="t('denyAllowStr.removeIp', tag.ip)"
          @click="remove(index)"
        >×</button>
      </span>
    </div>
    <div class="ip-tag-entry">
      <Input
        v-model:value="typed"
        class="ip-tag-input"
        :placeholder="t('denyAllowStr.inputPlaceholder')"
        :aria-label="t('denyAllowStr.inputPlaceholder')"
        :disabled="readonly"
        autocomplete="off"
        @keydown="onKeydown"
        @paste="onPaste"
      />
    </div>
    <BatchImportModal v-if="!readonly" :open="importing" @import="onImport" @close="importing = false" />
  </div>
</template>

<style scoped>
.ip-tag-wrap { border: 1px solid #E3DFD5; border-radius: 8px; background: #fff; overflow: hidden; }
.ip-tag-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid #EDEAE1; }
.ip-tag-search { width: 200px; }
.ip-tag-stats { color: #52514E; font-size: 12px; }
.ip-tag-invalid-count { color: #C73E3E; }
.ip-tag-import { margin-inline-start: auto; }
.ip-tag-container { min-height: 60px; max-height: 330px; padding: 10px; overflow-y: auto; background: #F5F3EC; }
.ip-tag-empty { padding: 20px 15px; color: #52514E; text-align: center; }
.ip-tag { display: inline-block; max-width: 100%; margin: 3px; padding: 4px 10px; border: 1px solid transparent; border-radius: 12px; font-size: 12px; word-break: break-all; transition: transform 0.2s; }
.ip-tag-valid { color: #fff; background: #4A77A3; }
.ip-tag-invalid { color: #C73E3E; background: #fff; border-color: #C73E3E; }
.ip-tag-flash { transform: scale(1.15); }
.ip-tag-remove { margin-inline-start: 4px; padding: 0 2px; border: 0; color: inherit; background: transparent; font: inherit; cursor: pointer; }
.ip-tag-entry { padding: 6px 10px; border-top: 1px solid #EDEAE1; }
</style>
