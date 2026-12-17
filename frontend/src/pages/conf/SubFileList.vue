<script setup lang="ts">
import { ref } from 'vue'
import CodeEditor from '../../shared/components/CodeEditor.vue'
import type { ConfFile } from './types'

const files = defineModel<ConfFile[]>('files', { required: true })
const props = defineProps<{ readonly: boolean }>()
const expanded = ref(new Set<string>())

function toggle(name: string) {
  if (expanded.value.has(name)) expanded.value.delete(name)
  else expanded.value.add(name)
}

function edit(index: number, conf: string) {
  if (!props.readonly) files.value = files.value.map((file, i) => i === index ? { ...file, conf } : file)
}
</script>

<template>
  <div>
    <div v-for="(file, index) in files" :key="file.name" class="sub-file" :data-sub-name="file.name">
      <button type="button" class="sub-title" :aria-expanded="expanded.has(file.name)"
        @click="toggle(file.name)" @keydown.enter.prevent="toggle(file.name)">{{ file.name }} ▼</button>
      <CodeEditor v-show="expanded.has(file.name)" :model-value="file.conf" :readonly="readonly" :visible="expanded.has(file.name)"
        :aria-label="file.name" @update:model-value="edit(index, $event)" />
    </div>
  </div>
</template>

<style scoped>
.sub-title { cursor: pointer; margin: 4px 0; }
</style>
