<script setup lang="ts">
import { Modal } from 'ant-design-vue'
import { t } from '../shared/i18n'
defineProps<{ open: boolean; modules: readonly string[] }>()
const emit = defineEmits<{ 'update:open': [boolean] }>()
</script>

<template>
  <Modal :open="open" :title="t('nginxStr.moduleList')" :footer="null" @cancel="emit('update:open', false)">
    <table>
      <thead><tr><th scope="col">#</th><th scope="col">{{ t('nginxStr.modules') }}</th></tr></thead>
      <tbody><tr v-for="(moduleName, index) in modules" :key="index"><td>{{ index + 1 }}</td><td>{{ moduleName }}</td></tr></tbody>
    </table>
  </Modal>
</template>
