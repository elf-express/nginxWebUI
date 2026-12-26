<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { Button, Input, Modal, Radio, RadioGroup } from 'ant-design-vue'
import { FolderOpenOutlined } from '@ant-design/icons-vue'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import { reloadPage, saveNginxGuide } from './api'

/**
 * 初始化引導（超管、isInit=false）：步驟、欄位與檢查照舊頁；可用關閉鈕或 Esc 關掉，點遮罩不關。
 * 每次打開回第一步並清掉錯誤；成功照舊整頁重新載入。
 */
const props = defineProps<{ open: boolean; nginxExe: string; nginxDir: string }>()
const emit = defineEmits<{ close: [] }>()

type Field = 'exe' | 'dir'

const step = ref<1 | 2>(1)
const install = ref<'0' | '1'>('0')
const exe = ref('')
const dir = ref('')
const error = ref('')
const submitting = ref(false)
const picking = ref<Field | null>(null)
const stepEl = ref<HTMLElement | null>(null)

function reset(): void {
  step.value = 1
  install.value = '0'
  exe.value = props.nginxExe
  dir.value = props.nginxDir
  error.value = ''
  picking.value = null
}

async function save(nginxExe: string, nginxDir: string): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  error.value = ''
  try {
    await saveNginxGuide(nginxExe, nginxDir)
    reloadPage()
  } catch (err) {
    // 登入失效時 http.ts 已導向登入頁
    if (err instanceof SessionExpiredError) return
    // 後端訊息照字面顯示；HTTP 錯誤或其他失敗顯示通用訊息
    error.value = err instanceof ApiError && err.message ? err.message : t('commonStr.errorInfo')
  } finally {
    submitting.value = false
  }
}

/**
 * 換步驟時剛按下的按鈕會被移除，焦點掉到 body，對話框就收不到 Esc；改放到新步驟的第一個欄位（第一步是選中的選項）。
 * 只在按下一步、上一步時做：打開時的焦點由 Modal 處理，先搶走會讓它關閉後不知道要還給誰。
 */
async function goTo(target: 1 | 2): Promise<void> {
  error.value = ''
  step.value = target
  await nextTick()
  stepEl.value?.querySelector<HTMLInputElement>(target === 1 ? 'input:checked' : 'input')?.focus()
}

function next(): void {
  if (install.value === '0') {
    void save('nginx', '')
    return
  }
  void goTo(2)
}

function submit(): void {
  // 同舊頁：只擋空字串，不 trim
  if (exe.value === '') {
    error.value = t('monitorStr.exeAlert')
    return
  }
  if (dir.value === '') {
    error.value = t('monitorStr.dirAlert')
    return
  }
  void save(exe.value, dir.value)
}

function picked(path: string): void {
  if (picking.value === 'exe') exe.value = path
  if (picking.value === 'dir') dir.value = path
}

watch(
  () => props.open,
  (open) => {
    if (open) reset()
  },
  { immediate: true },
)
</script>

<template>
  <Modal :open="open" :title="t('monitorStr.init')" :mask-closable="false" :footer="null" :width="520" @cancel="emit('close')">
    <div v-if="step === 1" ref="stepEl" class="guide-step" data-testid="guide-step1">
      <p id="guide-install-label" class="guide-label">{{ t('monitorStr.install') }}</p>
      <RadioGroup v-model:value="install" aria-labelledby="guide-install-label">
        <Radio value="0">{{ t('monitorStr.install0') }}</Radio>
        <Radio value="1">{{ t('monitorStr.install1') }}</Radio>
      </RadioGroup>
      <div class="guide-actions">
        <!-- 文字包在 span 裡，antd 才不會在兩個中文字中間插空白 -->
        <Button type="primary" data-testid="guide-next" :loading="submitting" @click="next"><span>{{ t('commonStr.submit') }}</span></Button>
      </div>
    </div>
    <div v-else ref="stepEl" class="guide-step" data-testid="guide-step2">
      <div class="guide-field">
        <label class="guide-label" for="guide-exe">nginx {{ t('monitorStr.exe') }}</label>
        <div class="guide-input">
          <Input id="guide-exe" v-model:value="exe" />
          <Button data-testid="guide-pick-exe" :aria-label="t('commonStr.selectPath')" @click="picking = 'exe'">
            <template #icon><FolderOpenOutlined aria-hidden="true" /></template>
          </Button>
        </div>
      </div>
      <div class="guide-field">
        <label class="guide-label" for="guide-dir">nginx {{ t('commonStr.dir') }}</label>
        <div class="guide-input">
          <Input id="guide-dir" v-model:value="dir" />
          <Button data-testid="guide-pick-dir" :aria-label="t('commonStr.selectPath')" @click="picking = 'dir'">
            <template #icon><FolderOpenOutlined aria-hidden="true" /></template>
          </Button>
        </div>
      </div>
      <div class="guide-actions">
        <Button data-testid="guide-back" @click="goTo(1)"><span>{{ t('commonStr.back') }}</span></Button>
        <Button type="primary" data-testid="guide-submit" :loading="submitting" @click="submit"><span>{{ t('commonStr.submit') }}</span></Button>
      </div>
    </div>
    <p v-if="error" class="guide-error" data-testid="guide-error" role="alert">{{ error }}</p>
  </Modal>
  <ServerFilePicker :open="picking !== null" @select="picked" @close="picking = null" />
</template>

<style scoped>
.guide-label {
  margin: 0 0 8px;
  font-weight: 500;
}
.guide-field + .guide-field {
  margin-top: 12px;
}
.guide-input {
  display: flex;
  gap: 8px;
}
.guide-actions {
  display: flex;
  justify-content: center;
  gap: 8px;
  margin-top: 16px;
}
.guide-error {
  margin: 12px 0 0;
  color: #ff4d4f;
}
</style>
