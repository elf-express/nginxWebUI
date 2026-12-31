<script setup lang="ts">
import { h, ref, watch } from 'vue'
import { Button, Checkbox, Modal, Tag, message } from 'ant-design-vue'
import { LockOutlined } from '@ant-design/icons-vue'
import NginxResultView from '../../shared/components/NginxResultView.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { confirmAction } from '../../shared/confirm'
import { saveEnable } from './api'
import type { HttpPageData, PanelRow } from './types'
import { panelRows, checkedCount, mutexOverflow } from './view'

const props = defineProps<{ open: boolean; data: HttpPageData; canWrite: boolean }>()
const emit = defineEmits<{ saved: []; close: [] }>()
const rows = ref<PanelRow[]>([])
const submitting = ref(false)
watch(
  () => props.open,
  (open) => {
    if (open) rows.value = panelRows(props.data)
  },
  { immediate: true },
)

async function save() {
  if (submitting.value) return
  submitting.value = true
  try {
    const result = await saveEnable(rows.value.filter((row) => row.checked).map((row) => row.id))
    if (result.success) {
      message.success(result.obj)
      emit('saved')
      emit('close')
    } else {
      Modal.error({
        content: h(NginxResultView, { raw: result.msg || t('commonStr.errorInfo') }),
        okText: t('commonStr.close'),
      })
    }
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
function submit() {
  if (mutexOverflow(rows.value)) confirmAction('serverStr.httpParamMutexWarn', save)
  else void save()
}
</script>
<template>
  <Modal :open="open" :title="t('serverStr.httpParm')" width="85vw" @cancel="emit('close')">
    <p>{{ t('serverStr.httpParamDesc') }}</p>
    <p style="color: #C73E3E">{{ t('serverStr.httpParamGlobalHint') }}</p>
    <div class="panel">
      <div class="list">
        <label
          v-for="row in rows"
          :key="row.id"
          class="panel-row"
          :data-group="row.groupName"
          :data-http-id="row.id"
        >
          <Checkbox v-model:checked="row.checked" :disabled="row.locked || !canWrite" :aria-label="row.name" />
          <LockOutlined
            v-if="row.locked"
            :title="t('serverStr.httpParamLockedTip')"
            :aria-label="t('serverStr.httpParamLockedTip')"
          />
          <strong>{{ row.name }}</strong>
          <code>{{ row.value }}</code>
          <Tag
            v-if="row.moduleMissing"
            class="module-missing"
            color="red"
            :title="t('serverStr.httpParamModuleMissingTip')"
            >{{ t('serverStr.httpParamModuleMissing') }}</Tag
          >
        </label>
      </div>
      <aside>
        <p v-for="key in ['Note1', 'Note2', 'Note3', 'Phase2']" :key="key">
          {{ t('serverStr.httpParam' + key) }}
        </p>
        <span id="httpParamCount"
          >{{ t('serverStr.httpParamApply') }} {{ checkedCount(rows) }}
          {{ t('serverStr.httpParamUnit') }}</span
        >
      </aside>
    </div>
    <template #footer>
      <Button v-if="canWrite" data-action="panel-save" type="primary" :loading="submitting" @click="submit">{{
        t('commonStr.submit')
      }}</Button>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
    </template>
  </Modal>
</template>
<style scoped>
.panel {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 20px;
  overflow-wrap: anywhere;
}
.list {
  max-height: 55vh;
  overflow: auto;
}
.panel-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-bottom: 1px solid #EDEAE1;
}
code {
  white-space: pre-wrap;
}
#httpParamCount {
  font-weight: bold;
}
@media (max-width: 760px) {
  .panel {
    grid-template-columns: 1fr;
  }
  .panel-row {
    flex-wrap: wrap;
  }
}
</style>
