<script setup lang="ts">
import { h, ref } from 'vue'
import { Button, message } from 'ant-design-vue'
import { ExportOutlined, UploadOutlined } from '@ant-design/icons-vue'
import FilePickButton from '../../shared/components/FilePickButton.vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { confirmAction } from '../../shared/confirm'
import { download } from '../../shared/download'
import { t } from '../../shared/i18n'
import { exportDataUrl, exportLogUrl, importData } from './api'

const uploadIcon = h(UploadOutlined)
const uploading = ref(false)

function picked(file: File | null) {
  if (uploading.value) return
  if (!file) {
    message.warning(t('exportStr.selectFile'))
    return
  }
  confirmAction('exportStr.confirm', async () => {
    if (uploading.value) return
    uploading.value = true
    try {
      await importData(file)
      message.success(t('exportStr.importSuccess'))
    } finally {
      uploading.value = false
    }
  })
}
</script>

<template>
  <PageFrame title-key="menuStr.export">
    <template #toolbar>
      <Button type="primary" @click="download(exportDataUrl)">
        <template #icon><ExportOutlined /></template>
        {{ t('exportStr.dExport') }}
      </Button>
      <FilePickButton
        :label="t('exportStr.dImport')"
        :icon="uploadIcon"
        :loading="uploading"
        :disabled="uploading"
        @picked="picked"
      />
      <Button @click="download(exportLogUrl)">
        <template #icon><ExportOutlined /></template>
        {{ t('exportStr.lExport') }}
      </Button>
    </template>
  </PageFrame>
</template>

<style scoped>
:deep(.spa-toolbar button) {
  min-width: 8em;
}
</style>
