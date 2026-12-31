<script setup lang="ts">
import { computed } from 'vue'
import { Button, Modal, Table } from 'ant-design-vue'
import TruncatedTip from '../../shared/components/TruncatedTip.vue'
import { t } from '../../shared/i18n'
import type { ConnResult } from './types'
const props = defineProps<{ open: boolean; results: ConnResult[] }>()
const emit = defineEmits<{ close: [] }>()
const ok = computed(() => props.results.filter(row => row.status === 'OK').length)
const columns = computed(() => [
  { title: t('confStr.testConnServer'), dataIndex: 'server', width: '29%' },
  { title: t('confStr.testConnLocation'), dataIndex: 'location', width: '20%' },
  { title: t('confStr.testConnDest'), dataIndex: 'destination', width: '35%' },
  { title: t('confStr.testConnStatus'), dataIndex: 'status', width: '16%', align: 'center' as const },
])
const rows = computed(() => props.results.map((row, key) => ({ ...row, key })))
</script>
<template>
  <Modal :open="open" :title="t('confStr.testConn')" :width="1040" :style="{ maxWidth: 'calc(100vw - 24px)' }" @cancel="emit('close')">
    <Table :columns="columns" :data-source="rows" :pagination="false" table-layout="fixed" :scroll="{ x: 880 }"
      :row-class-name="(row: ConnResult) => row.status === 'OK' ? '' : 'conn-fail'">
      <template #bodyCell="{ column, text }">
        <span v-if="column.dataIndex === 'status'" :class="text === 'OK' ? 'ok' : 'fail'">{{ text === 'OK' ? '✔ OK' : '✘ FAIL' }}</span>
        <TruncatedTip v-else :text="text" v-slot="{ setEl, tabindex }">
          <div :ref="setEl" class="conn-text" :class="`conn-${column.dataIndex}`" :tabindex="tabindex">{{ text }}</div>
        </TruncatedTip>
      </template>
    </Table>
    <p>{{ t('confStr.testConnSummary') }}: {{ ok }} OK / {{ results.length - ok }} FAIL</p>
    <template #footer><Button @click="emit('close')">{{ t('commonStr.close') }}</Button></template>
  </Modal>
</template>
<style scoped>
:deep(.conn-fail > td) { background: #FAF3E3; }
:deep(.ant-table-cell) { white-space: nowrap; }
.conn-text { overflow: hidden; text-overflow: ellipsis; }
.conn-server { font-weight: 500; }
.conn-location, .conn-destination { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.ok { color: #5D7044; }
.fail { color: #C73E3E; }
</style>
