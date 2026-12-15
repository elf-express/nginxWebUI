<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { CheckableTag, Input, Select, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import ParamListEditor from '../../shared/components/ParamListEditor.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { fromParamJson, toParamJson, type ParamRow } from '../../shared/params'
import { fetchAllowedDefs, saveTemplate, type GroupOption, type TemplateDetail } from './api'
import { allowedAfterFailure, DEF_LABELS, DEF_TAGS, DEF_TIPS, isDefTag, joinDefs, legendParts, parseDefs, type DefTag } from './def'

const CUSTOM = '_custom'

const props = defineProps<{ detail?: TemplateDetail; groupOptions: GroupOption[] }>()
const emit = defineEmits<{ saved: []; cancel: [] }>()

// 舊頁 area: min(850px, 92vw)；FormModal 的 width 只收數字
const width = Math.min(850, Math.round(window.innerWidth * 0.92))
const template = props.detail?.template
const firstGroup = props.groupOptions[0]?.key ?? CUSTOM
const knownGroup = (key: string) => props.groupOptions.some(option => option.key === key)
const initialGroup = template?.groupName ?? ''

const name = ref(template?.name ?? '')
const groupSel = ref(initialGroup ? (knownGroup(initialGroup) ? initialGroup : CUSTOM) : firstGroup)
const groupCustom = ref(groupSel.value === CUSTOM ? initialGroup : '')
const defs = ref<DefTag[]>(parseDefs(template?.def).map(value => value.toLowerCase()).filter(isDefTag))
const rows = ref<ParamRow[]>(fromParamJson(JSON.stringify(props.detail?.paramList ?? [])))
const allowed = ref<string[] | 'all'>('all')
const submitting = ref(false)

const groupSelectOptions = computed(() => [
  ...props.groupOptions.map(option => ({ value: option.key, label: option.desc ? `${option.label} — ${option.desc}` : option.label })),
  { value: CUSTOM, label: t('templateGroup.custom') },
])
const legend = legendParts(t('templateStr.defLegend'))

function isAllowed(tag: DefTag): boolean {
  return allowed.value === 'all' || allowed.value.includes(tag)
}

function toggle(tag: DefTag, on: boolean) {
  if (!isAllowed(tag)) return
  defs.value = on ? [...defs.value, tag] : defs.value.filter(value => value !== tag)
}

function onGroupChange(value: unknown) {
  groupSel.value = String(value)
  if (groupSel.value !== CUSTOM) groupCustom.value = ''
}

/** 一般列的指令名稱（略過空白名稱與模板引用列） */
function paramNames(): string[] {
  return rows.value.filter(row => !row.templateValue).map(row => row.name.trim()).filter(Boolean)
}

let seq = 0
/** 依目前參數向後端取允許層級，並取消已不允許的勾選 */
async function refreshAllowed(): Promise<void> {
  const current = ++seq
  const names = paramNames()
  let next: string[] | 'all'
  try {
    const list = await fetchAllowedDefs(names)
    next = list === null ? 'all' : list.map(value => value.toLowerCase())
  } catch {
    next = allowedAfterFailure(names.length > 0)
  }
  if (current !== seq) return
  allowed.value = next
  defs.value = defs.value.filter(isAllowed)
}

async function submit() {
  if (submitting.value) return
  if (!name.value) {
    message.warning(t('templateStr.noname'))
    return
  }
  const groupName = groupSel.value === CUSTOM ? groupCustom.value.trim() : groupSel.value
  if (!groupName) {
    message.warning(t('templateStr.groupRequired'))
    return
  }
  submitting.value = true
  try {
    // 存檔前再向後端對齊允許層級
    await refreshAllowed()
    await saveTemplate({
      id: template?.id ?? '',
      name: name.value,
      groupName,
      def: joinDefs(defs.value),
      paramJson: toParamJson(rows.value, false),
    })
    emit('saved')
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}

// 編輯既有模板時 ParamListEditor 不會送 namesChanged，開啟時自己算一次
onMounted(refreshAllowed)
</script>

<template>
  <FormModal
    open
    :title="t(template ? 'templateStr.edit' : 'templateStr.add')"
    :width="width"
    :submitting="submitting"
    @submit="submit"
    @cancel="!submitting && emit('cancel')"
  >
    <div class="template-form">
      <label for="groupName">{{ t('templateStr.group') }}</label>
      <div>
        <Select
          id="groupName"
          :value="groupSel"
          :options="groupSelectOptions"
          :disabled="submitting"
          :virtual="false"
          class="group-select"
          @update:value="onGroupChange"
        />
        <Input
          v-if="groupSel === CUSTOM"
          id="groupNameCustom"
          v-model:value="groupCustom"
          class="group-custom"
          :disabled="submitting"
          :placeholder="t('templateStr.groupCustomPlaceholder')"
          :aria-label="t('templateStr.groupCustomPlaceholder')"
          autocomplete="off"
        />
        <div class="form-tip">{{ t('templateStr.groupTip') }}</div>
      </div>

      <label for="name">{{ t('templateStr.name') }}</label>
      <Input id="name" v-model:value="name" :disabled="submitting" autocomplete="off" />

      <span id="defTagsLabel" class="form-label">{{ t('templateStr.def') }}</span>
      <div>
        <div id="defTags" class="def-tags" role="group" aria-labelledby="defTagsLabel">
          <CheckableTag
            v-for="tag in DEF_TAGS"
            :key="tag"
            :checked="defs.includes(tag)"
            :class="{ 'def-tag-disabled': !isAllowed(tag) }"
            :title="isAllowed(tag) ? t(DEF_TIPS[tag]) : t('templateStr.defDisabledTip')"
            class="def-tag"
            @change="(on: boolean) => toggle(tag, on)"
          >
            <input
              type="checkbox"
              name="defTag"
              class="def-input"
              :value="tag"
              :checked="defs.includes(tag)"
              :disabled="!isAllowed(tag)"
              :aria-label="t(DEF_LABELS[tag])"
            >
            {{ t(DEF_LABELS[tag]) }}
            <span class="def-tag-code">{{ tag }}</span>
          </CheckableTag>
        </div>
        <div class="def-legend">
          <template v-for="(part, i) in legend" :key="i">
            <strong v-if="part.bold">{{ part.text }}</strong>
            <template v-else>{{ part.text }}</template>
          </template>
        </div>
        <div class="form-tip">{{ t('templateStr.defTip') }}</div>
      </div>
    </div>

    <div id="paramList">
      <ParamListEditor v-model="rows" @names-changed="refreshAllowed" />
    </div>
  </FormModal>
</template>

<style scoped>
.template-form {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 16px;
  margin-bottom: 16px;
}
.template-form > label,
.form-label { line-height: 32px; text-align: right; }
.group-select { width: 100%; }
.group-custom { margin-top: 8px; }
.form-tip { margin-top: 6px; font-size: 12px; color: #737373; line-height: 1.5; }
.def-tags { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.def-tag {
  position: relative;
  margin: 0;
  padding: 4px 12px;
  border: 1px solid #d0d5dd;
  border-radius: 16px;
  font-size: 13px;
  user-select: none;
}
.def-tag:has(.def-input:focus-visible) { outline: 2px solid #1e9fff; outline-offset: 1px; }
.def-tag-disabled { opacity: 0.45; cursor: not-allowed; }
.def-tag-code { margin-left: 4px; font-family: Consolas, Monaco, "Courier New", monospace; font-size: 11px; opacity: 0.7; }
/* 隱藏但可用鍵盤聚焦；點擊冒泡到標籤，由標籤統一切換 */
.def-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: inherit;
}
.def-legend {
  margin-top: 8px;
  padding: 8px 10px;
  background: #f8fafc;
  border-radius: 6px;
  font-size: 12px;
  color: #595959;
  line-height: 1.65;
}

@media (max-width: 680px) {
  .template-form { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .template-form > label,
  .form-label { text-align: left; }
}
</style>
