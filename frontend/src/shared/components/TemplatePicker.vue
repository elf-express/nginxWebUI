<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Alert, Button, Input, Modal } from 'ant-design-vue'
import { t } from '../i18n'
import { okLabel } from '../okLabel'
import { fetchGroupI18n, fetchTemplates, filterTemplates, groupTemplates, type TemplateOption } from '../templates'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ select: [template: TemplateOption]; close: [] }>()

const templates = ref<TemplateOption[]>([])
const groupI18n = ref<Record<string, string>>({})
const loading = ref(false)
const failed = ref(false)
const keyword = ref('')
const selectedId = ref<string>()
const searchRef = ref<{ focus: () => void }>()
const listRef = ref<HTMLElement>()
let loadSeq = 0

const groups = computed(() => groupTemplates(filterTemplates(templates.value, keyword.value, groupI18n.value), groupI18n.value))
/** 畫面上的順序（組內順序攤平），鍵盤上下移動依此 */
const visible = computed(() => groups.value.flatMap(group => group.items))
const selected = computed(() => visible.value.find(item => item.id === selectedId.value))
/** roving tabindex：選中項 0；沒選中時第一項 0，Tab 才進得了清單 */
const tabStopId = computed(() => selected.value?.id ?? visible.value[0]?.id)

async function load() {
  const seq = ++loadSeq
  loading.value = true
  failed.value = false
  try {
    const [list, i18n] = await Promise.all([fetchTemplates(), fetchGroupI18n()])
    if (seq !== loadSeq) return
    templates.value = list
    groupI18n.value = i18n
  } catch (error) {
    if (seq !== loadSeq) return
    console.error(error)
    failed.value = true
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(() => props.open, open => {
  if (!open) {
    loadSeq++
    return
  }
  keyword.value = ''
  selectedId.value = undefined
  templates.value = []
  void load()
  // Modal 內容在下一輪才掛上，等它出現再 focus
  void nextTick(() => setTimeout(() => searchRef.value?.focus()))
}, { immediate: true })

function optionEl(id: string | undefined): HTMLElement | undefined {
  if (!id || !listRef.value) return undefined
  return Array.from(listRef.value.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.dataset.id === id)
}

async function focusOption(id: string | undefined) {
  await nextTick()
  optionEl(id)?.focus()
}

function choose(item: TemplateOption | undefined) {
  if (!item) return
  emit('select', item)
  emit('close')
}

function onSearchKeydown(event: KeyboardEvent) {
  if (event.key === 'Tab' && !event.shiftKey && tabStopId.value) {
    event.preventDefault()
    void focusOption(tabStopId.value)
  }
}

function onListKeydown(event: KeyboardEvent) {
  const items = visible.value
  if (!items.length) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const current = items.findIndex(item => item.id === selectedId.value)
    let next: number
    if (current < 0) next = 0
    else next = event.key === 'ArrowDown' ? Math.min(current + 1, items.length - 1) : Math.max(current - 1, 0)
    selectedId.value = items[next].id
    void focusOption(selectedId.value)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    choose(selected.value)
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    // 自己處理，不讓 Modal 再觸發一次 cancel
    event.stopPropagation()
    emit('close')
  }
}
</script>

<template>
  <Modal :open="open" :title="t('templatePickerStr.title')" :width="560" @cancel="emit('close')">
    <div class="template-picker" @keydown="onKeydown">
      <Input
        ref="searchRef"
        v-model:value="keyword"
        allow-clear
        :placeholder="t('templatePickerStr.search')"
        :aria-label="t('templatePickerStr.search')"
        @keydown="onSearchKeydown"
      />
      <div v-if="loading" class="template-picker-state" role="status">{{ t('templatePickerStr.loading') }}</div>
      <div v-else-if="failed" class="template-picker-state">
        <Alert type="error" show-icon :message="t('templatePickerStr.loadFailed')" />
        <Button class="template-picker-reload" @click="load">{{ t('spaStr.reload') }}</Button>
      </div>
      <div v-else-if="!visible.length" class="template-picker-state">{{ t('templatePickerStr.empty') }}</div>
      <div
        v-else
        ref="listRef"
        class="template-picker-list"
        role="listbox"
        :aria-label="t('templatePickerStr.title')"
        @keydown="onListKeydown"
      >
        <div v-for="group in groups" :key="group.key" role="group" :aria-label="group.label">
          <div class="template-picker-group" role="presentation">{{ group.label }}</div>
          <div
            v-for="item in group.items"
            :key="item.id"
            role="option"
            class="template-picker-option"
            :class="{ 'is-selected': item.id === selectedId }"
            :data-id="item.id"
            :aria-selected="item.id === selectedId ? 'true' : 'false'"
            :tabindex="item.id === tabStopId ? 0 : -1"
            @click="selectedId = item.id"
            @dblclick="choose(item)"
          >{{ item.name }}</div>
        </div>
      </div>
    </div>
    <template #footer>
      <div @keydown="onKeydown">
        <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
        <Button type="primary" :disabled="!selected" @click="choose(selected)">{{ okLabel() }}</Button>
      </div>
    </template>
  </Modal>
</template>

<style scoped>
.template-picker-state { padding: 24px 0; text-align: center; color: rgba(0, 0, 0, 0.45); }
.template-picker-reload { margin-top: 12px; }
.template-picker-list { margin-top: 12px; max-height: 50vh; overflow: auto; }
.template-picker-group { padding: 8px 8px 4px; font-size: 12px; font-weight: 600; color: rgba(0, 0, 0, 0.45); }
.template-picker-option { padding: 6px 12px; border-radius: 4px; cursor: pointer; }
.template-picker-option:hover { background: rgba(0, 0, 0, 0.04); }
.template-picker-option.is-selected { background: #e6f4ff; }
.template-picker-option:focus-visible { outline: 2px solid #1677ff; outline-offset: -2px; }
</style>
