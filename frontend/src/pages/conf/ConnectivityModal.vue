<script setup lang="ts">
import { computed } from 'vue'
import { Button, Modal, Table } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import type { ConnResult } from './types'
const props = defineProps<{ open: boolean; results: ConnResult[] }>()
const emit = defineEmits<{ close: [] }>()
const ok = computed(() => props.results.filter(row => row.status === 'OK').length)
const columns = computed(() => [
  { title: t('confStr.testConnServer'), dataIndex: 'server' },
  { title: t('confStr.testConnLocation'), dataIndex: 'location' },
  { title: t('confStr.testConnDest'), dataIndex: 'destination' },
  { title: t('confStr.testConnStatus'), dataIndex: 'status' },
])
const rows = computed(() => props.results.map((row, key) => ({ ...row, key })))
</script>
<template>
  <Modal :open="open" :title="t('confStr.testConn')" @cancel="emit('close')">
    <Table :columns="columns" :data-source="rows" :pagination="false"
      :row-class-name="(row: ConnResult) => row.status === 'OK' ? '' : 'conn-fail'">
      <template #bodyCell="{ column, text }">
        <span v-if="column.dataIndex === 'status'" :class="text === 'OK' ? 'ok' : 'fail'">{{ text === 'OK' ? '✔ OK' : '✘ FAIL' }}</span>
      </template>
    </Table>
    <p>{{ t('confStr.testConnSummary') }}: {{ ok }} OK / {{ results.length - ok }} FAIL</p>
    <template #footer><Button @click="emit('close')">{{ t('commonStr.close') }}</Button></template>
  </Modal>
</template>
<style scoped>
:deep(.conn-fail > td) { background: #fff3e0; }
.ok { color: green; }
.fail { color: red; }
</style>
