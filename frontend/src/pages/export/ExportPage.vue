<script setup lang="ts">
import { h, onMounted, ref } from 'vue'
import { Button, message } from 'ant-design-vue'
import { ExportOutlined, UploadOutlined } from '@ant-design/icons-vue'
import FilePickButton from '../../shared/components/FilePickButton.vue'
import PageFrame from '../../shared/components/PageFrame.vue'
import { confirmAction } from '../../shared/confirm'
import { download } from '../../shared/download'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { exportDataUrl, exportLogUrl, fetchPageData, importData } from './api'

const uploadIcon = h(UploadOutlined)
const uploading = ref(false)
const superAdmin = ref<boolean | null>(null)

async function load() {
  try {
    superAdmin.value = (await fetchPageData()).superAdmin
  } catch (error) {
    notifyError(error)
  }
}
onMounted(load)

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
      <template v-if="superAdmin === true">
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
      </template>
      <Button @click="download(exportLogUrl)">
        <template #icon><ExportOutlined /></template>
        {{ t('exportStr.lExport') }}
      </Button>
    </template>
    <p v-if="superAdmin === false" data-role="export-no-permission">{{ t('exportStr.noPermission') }}</p>
  </PageFrame>
</template>

<style scoped>
:deep(.spa-toolbar button) {
  min-width: 8em;
}
</style>
