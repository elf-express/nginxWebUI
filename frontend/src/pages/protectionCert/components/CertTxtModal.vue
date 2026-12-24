<script setup lang="ts">
import { Button, Modal, type TableColumnsType } from 'ant-design-vue'
import PlainTable from '../../../shared/components/PlainTable.vue'
import { t } from '../../../shared/i18n'
import type { CertTxtRecord } from '../types'

defineProps<{ open: boolean; records: CertTxtRecord[] }>()
const emit = defineEmits<{ close: [] }>()

const columns: TableColumnsType = [
  { title: t('certStr.records'), dataIndex: 'domain' },
  { title: t('certStr.recordsType'), dataIndex: 'type' },
  { title: t('certStr.recordsValue'), dataIndex: 'value' },
]
</script>

<template>
  <Modal :open="open" :title="t('certStr.hostRecords')" :width="800" :style="{ maxWidth: '90vw' }" @cancel="emit('close')">
    <p>{{ t('certStr.dnsDescr') }}</p>
    <PlainTable class="cert-txt-table" :columns="columns" :records="records" row-key="domain" />
    <template #footer>
      <Button data-action="cert-txt-close" @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.cert-txt-table :deep(.ant-table-cell) { overflow-wrap: anywhere; }
</style>
