<script setup lang="ts">
import { ref } from 'vue'
import { Button, Input } from 'ant-design-vue'
import { FolderOpenOutlined } from '@ant-design/icons-vue'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { t } from '../../shared/i18n'
import type { ConfPaths } from './types'

type Field = keyof ConfPaths
const model = defineModel<ConfPaths>({ required: true })
const props = defineProps<{ invalid: Field[]; show: Field[]; canWrite: boolean; beforePick?: () => Promise<void> }>()
const emit = defineEmits<{ input: [paths: ConfPaths]; picked: [key: Field, paths: ConfPaths] }>()
const picking = ref<Field>()
const labels = { nginxExe: 'confStr.nginxExe', nginxDir: 'confStr.nginxDir', nginxPath: 'confStr.target' }

function input(key: Field, value: string) {
  const updated = { ...model.value, [key]: value }
  model.value = updated
  emit('input', updated)
}

async function openPicker(key: Field) {
  if (props.beforePick) await props.beforePick()
  picking.value = key
}

function pick(value: string) {
  const key = picking.value
  if (!key) return
  const updated = { ...model.value, [key]: value }
  model.value = updated
  emit('picked', key, updated)
}
</script>

<template>
  <div class="path-fields">
    <div v-for="key in show" :key="key" class="path-field">
      <label :id="'conf-label-' + key" :for="'conf-' + key">
        <span v-if="key !== 'nginxDir'" class="required" aria-hidden="true">*</span>{{ t(labels[key]) }}：
      </label>
      <div class="path-input">
        <Input :id="'conf-' + key" :value="model[key]" :disabled="!canWrite" :aria-required="key !== 'nginxDir'"
          :aria-invalid="invalid.includes(key)" :aria-describedby="invalid.includes(key) ? 'conf-error-' + key : undefined"
          @update:value="input(key, $event)" />
        <Button :data-action="'pick-' + key" :disabled="!canWrite" :aria-label="t('commonStr.selectPath')" @click="openPicker(key)">
          <template #icon><FolderOpenOutlined /></template>
        </Button>
      </div>
      <div v-if="invalid.includes(key)" :id="'conf-error-' + key" class="field-error" role="alert">{{ t('confStr.nginxPathInvalid') }}</div>
    </div>
    <ServerFilePicker :open="!!picking" @select="pick" @close="picking = undefined" />
  </div>
</template>

<style scoped>
.path-fields { display: grid; grid-template-columns: 1.05fr 1fr 1.25fr; gap: 12px; margin-bottom: 12px; }
.path-field { min-width: 0; }
.path-field label { font-size: 12.5px; font-weight: 500; }
.path-input { display: flex; gap: 4px; }
.required, .field-error { color: #b42318; }
@media (max-width: 999px) {
  .path-fields { grid-template-columns: 1fr 1fr; }
  .path-field:last-child { grid-column: 1 / -1; }
}
@media (max-width: 639px) {
  .path-fields { grid-template-columns: 1fr; }
  .path-field:last-child { grid-column: auto; }
}
</style>
