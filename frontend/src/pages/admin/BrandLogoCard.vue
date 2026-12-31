<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import { Button, Card, message } from 'ant-design-vue'
import FilePickButton from '../../shared/components/FilePickButton.vue'
import { confirmAction } from '../../shared/confirm'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { resetLogo, uploadLogo, type AdminPageData } from './api'
import { checkLogoFile, LOGO_ACCEPT, logoUrl } from './logo'

const props = withDefaults(defineProps<{
  brand: Pick<AdminPageData, 'brandLogoSet' | 'projectName'> | null
  reloadPage?: () => void
}>(), { reloadPage: () => window.location.reload() })

const file = shallowRef<File | null>(null)
const busy = ref(false)
const imageUrl = logoUrl(Date.now())

async function updateLogo(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try {
    await action()
  } catch (error) {
    busy.value = false
    notifyError(error)
    return
  }
  message.success(t('commonStr.success'))
  window.setTimeout(props.reloadPage, 800)
}

function uploadSelectedLogo() {
  const selected = file.value
  const warning = checkLogoFile(selected)
  if (warning) {
    message.warning(t(warning))
  } else if (selected) {
    void updateLogo(() => uploadLogo(selected))
  }
}

function confirmReset() {
  confirmAction('commonStr.confirmDel', () => updateLogo(resetLogo))
}
</script>

<template>
  <Card :title="t('adminStr.brandLogo')" size="small">
    <p class="setting-tip">{{ t('adminStr.brandLogoTip') }}</p>
    <div v-if="brand" id="logoPreview" class="logo-preview">
      <img v-if="brand.brandLogoSet" :src="imageUrl" :alt="brand.projectName" />
      <span v-else>{{ brand.projectName }}</span>
    </div>
    <div class="logo-file">
      <FilePickButton :label="t('commonStr.selectFile')" :accept="LOGO_ACCEPT" :disabled="busy" @picked="file = $event" />
      <span v-if="file" class="file-name" :title="file.name">{{ file.name }}</span>
    </div>
    <div class="card-actions">
      <Button type="primary" :disabled="busy" @click="uploadSelectedLogo">{{ t('commonStr.upload') }}</Button>
      <Button danger :disabled="busy" @click="confirmReset">{{ t('adminStr.brandLogoReset') }}</Button>
    </div>
  </Card>
</template>

<style scoped>
.setting-tip { margin: 0 0 12px; color: #52514E; font-size: 12px; line-height: 1.6; }
.logo-preview {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 200px;
  height: 40px;
  margin-bottom: 12px;
  overflow: hidden;
  background: #FFFFFF;
  color: #141413;
  font-size: 16px;
}
.logo-preview img { max-width: 100%; max-height: 100%; object-fit: contain; }
.logo-file, .card-actions { display: flex; align-items: center; gap: 8px; }
.logo-file { margin-bottom: 8px; }
.file-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-actions { flex-wrap: wrap; }
</style>
