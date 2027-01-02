<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Alert, Button, Input, Modal } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../shared/http'
import { t } from './i18n'
import { pairOf, upgradeView } from './upgradeJob'
import type { ShellData, UpdateInfo, UpgradeStatus } from './types'

const props = defineProps<{
  open: boolean
  /** 沒有新版資料但有作業要接回時是 null，這時沒有 Release 連結 */
  update: UpdateInfo | null
  /** null 代表還不知道（還沒回來，或讀取失敗）：看得到版號與更新內容，但不能開始 */
  status: UpgradeStatus | null
  /** 正在追蹤的作業；有的時候顯示它的進度或結果 */
  jobId: string | null
  /** 有作業但連不到伺服器 */
  offline: boolean
  lang: ShellData['lang']
  admin: ShellData['admin']
  currentVersion: string
  /** 送出升版；被拒絕時 reject，ApiError 的 message 是後端已翻譯的原因 */
  start: (version: string, password: string, code: string) => Promise<void>
}>()
/** dismiss：看過結果而關窗，可以忘掉這次的作業 */
const emit = defineEmits<{ 'update:open': [boolean]; dismiss: [] }>()

const confirming = ref(false)
const password = ref('')
const code = ref('')
const error = ref('')
const sending = ref(false)
const composing = ref(false)
const passwordInput = ref<{ focus: () => void } | null>(null)
const startButton = ref<{ focus: () => void } | null>(null)
const jobPanel = ref<HTMLElement | null>(null)

type Screen = 'limited' | 'job' | 'missing' | 'unknown' | 'password' | 'mixed' | 'single' | 'pair'
const nodes = computed(() => pairOf(props.status))
const newVersion = computed(() => props.update?.version ?? '')
/** 關窗時維持原本的畫面，免得關閉動畫中從結果閃回開始畫面 */
const followed = computed<string | null>(previous => props.open ? props.jobId : previous ?? null)
const screen = computed<Screen>(() => {
  if (props.admin.type !== 0) return 'limited'
  if (followed.value !== null) return 'job'
  if (!props.status || !props.update) return 'unknown'
  if (!props.status.installed) return 'missing'
  if (confirming.value) return 'password'
  if (props.status.syncPaused && nodes.value && nodes.value.primary.version !== nodes.value.standby.version) return 'mixed'
  return props.status.nodes ? 'pair' : 'single'
})
const view = computed(() => screen.value === 'job' && followed.value !== null
  ? upgradeView({ status: props.status, jobId: followed.value, offline: props.offline, version: newVersion.value, currentVersion: props.currentVersion, lang: props.lang })
  : null)
const title = computed(() => {
  if (view.value) return view.value.title
  if (screen.value === 'password') return t('shellStr.upgradeConfirmTitle', newVersion.value)
  return t(screen.value === 'mixed' ? 'shellStr.upgradeMixedTitle' : 'shellStr.upgradeTitle')
})
const versions = computed(() => {
  if (view.value && !view.value.showNodes) return []
  if ((view.value || screen.value === 'mixed') && nodes.value) {
    const { primary, standby } = nodes.value
    return [
      { label: t('shellStr.upgradePrimaryNode', primary.ip), version: primary.version ?? t('shellStr.upgradeVersionUnknown') },
      { label: t('shellStr.upgradeStandbyNode', standby.ip), version: standby.version ?? t('shellStr.upgradeVersionUnknown') },
    ]
  }
  return [
    { label: t('shellStr.upgradeCurrent'), version: props.currentVersion },
    { label: t('shellStr.upgradeNew'), version: newVersion.value },
  ]
})
const readOnly = computed(() => screen.value === 'limited' || screen.value === 'missing')
const introKeys: Partial<Record<Screen, string>> = {
  limited: 'shellStr.upgradeSuperOnly',
  missing: 'shellStr.upgradeInstall',
  mixed: 'shellStr.upgradeMixedWhy',
  single: 'shellStr.upgradeIntroSingle',
  pair: 'shellStr.upgradeIntroHa',
}
const introKey = computed(() => introKeys[screen.value])
const warningKeys: Partial<Record<Screen, string>> = { mixed: 'shellStr.upgradeMixedHow', pair: 'shellStr.upgradeIntroVip' }
const warningKey = computed(() => warningKeys[screen.value])
const linkText = computed(() => t(screen.value === 'missing' || view.value?.kind === 'compose' ? 'shellStr.upgradeInstructions' : 'shellStr.upgradeNotes'))
const release = computed(() => props.update?.url ? ({ href: props.update.url, target: '_blank', rel: 'noopener noreferrer', 'data-shell-update-link': '' }) : null)
const codeRequired = computed(() => props.status?.codeRequired === true)
const canSend = computed(() => !sending.value && password.value !== '' && (!codeRequired.value || code.value !== ''))

function close(): void {
  // 升級還在進行時關窗不算看過結果
  if (view.value && view.value.kind !== 'progress') emit('dismiss')
  emit('update:open', false)
}

function clearFields(): void { password.value = code.value = error.value = '' }

async function confirm(): Promise<void> {
  clearFields()
  composing.value = false
  confirming.value = true
  await nextTick()
  passwordInput.value?.focus()
}

async function cancel(): Promise<void> {
  clearFields()
  confirming.value = false
  // 「取消」鈕隨畫面消失，焦點不接回視窗的話 Esc 會失效
  await nextTick()
  startButton.value?.focus()
}

async function send(): Promise<void> {
  if (!canSend.value) return
  const sent = { password: password.value, code: codeRequired.value ? code.value : '' }
  // 送出當下就清掉欄位，只以參數傳出去
  clearFields()
  sending.value = true
  try {
    await props.start(newVersion.value, sent.password, sent.code)
    clearFields()
    confirming.value = false
  } catch (err) {
    // 登入失效時 http 層已經帶回登入頁
    if (!(err instanceof SessionExpiredError)) error.value = (err instanceof ApiError && err.message) || t('commonStr.errorInfo')
  } finally {
    sending.value = false
  }
  if (!error.value || !props.open) return
  await nextTick()
  passwordInput.value?.focus()
}

function onEnter(event: KeyboardEvent): void {
  // 輸入法組字中的 Enter 是選字；Safari 的 isComposing 已是 false，只剩 keyCode 229
  if (composing.value || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void send()
}

// 重新輸入就清掉上一次的錯誤；送出時的清空不算
watch([password, code], values => { if (values.some(Boolean)) error.value = '' })
// 作業接手畫面（自己送出的，或背景查到別人開始的）：密碼不留著
watch(() => props.jobId, id => {
  if (id === null) return
  clearFields()
  confirming.value = false
})
// 原本有焦點的按鈕或輸入框隨畫面消失，焦點不接回視窗的話 Esc 會失效；剛打開時由 antd 接，關窗後才回得到提示
let takingOver = false
function takeOverFocus(): void {
  if (!takingOver || !jobPanel.value) return
  takingOver = false
  if (!jobPanel.value.contains(document.activeElement)) jobPanel.value.focus()
}
watch([screen, () => props.open] as const, ([value, open], [, wasOpen]) => {
  takingOver = open && wasOpen && value === 'job'
  takeOverFocus()
}, { flush: 'post' })
// 視窗內容由 antd 畫，容器可能比上面那次檢查晚掛上
watch(jobPanel, takeOverFocus, { flush: 'post' })
// 關窗當下清掉密碼；畫面等下次打開才換回，免得關閉動畫中閃一下
watch(() => props.open, open => {
  clearFields()
  if (open) confirming.value = false
})
</script>

<template>
  <Modal :open="open" :title="title" :footer="null" :closable="false" :width="500" @cancel="close">
    <div v-if="view" ref="jobPanel" class="shell-upgrade-job" role="group" :aria-label="title" tabindex="-1">
      <p v-if="view.intro" class="shell-upgrade-text">{{ view.intro }}</p>
      <div v-if="versions.length" class="shell-upgrade-versions">
        <div v-for="item in versions" :key="item.label"><span>{{ item.label }}</span><b>{{ item.version }}</b></div>
      </div>
      <!-- 每 2 秒更新一次狀態，內容沒變就不會動到 DOM，也就不會重報 -->
      <div aria-live="polite">
        <ul v-if="view.rows.length" class="shell-upgrade-steps" role="list">
          <li v-for="(row, index) in view.rows" :key="index"><span :class="row.tone">{{ row.state }}</span><span :class="{ now: row.tone === 'now' }">{{ row.text }}</span></li>
        </ul>
        <Alert v-for="(notice, index) in view.notices" :key="index" class="shell-upgrade-notice" :type="notice.type" role="note" :message="notice.text" />
      </div>
      <div v-if="view.kind === 'compose'" class="shell-upgrade-foot">
        <Button @click="close">{{ t('shellStr.upgradeClose') }}</Button>
        <Button v-if="release" type="primary" v-bind="release">{{ linkText }}</Button>
      </div>
      <div v-else-if="view.kind !== 'progress'" class="shell-upgrade-foot">
        <Button v-if="view.showLog" href="/adminPage/operateLog" @click="close">{{ t('shellStr.upgradeLog') }}</Button>
        <Button type="primary" @click="close">{{ t('shellStr.upgradeClose') }}</Button>
      </div>
    </div>
    <div v-else-if="screen === 'password'" class="shell-upgrade-form" @compositionstart="composing = true" @compositionend="composing = false">
      <p class="shell-upgrade-text">{{ t('shellStr.upgradePasswordFor', admin.name) }}</p>
      <label class="shell-upgrade-label" for="shell-upgrade-password">{{ t('shellStr.upgradePassword') }}</label>
      <Input id="shell-upgrade-password" ref="passwordInput" v-model:value="password" type="password" autocomplete="current-password"
        :status="error ? 'error' : undefined" :aria-invalid="error ? 'true' : undefined" :aria-describedby="error ? 'shell-upgrade-error' : undefined"
        @keydown.enter="onEnter" />
      <div v-if="error" id="shell-upgrade-error" class="shell-upgrade-error" role="alert">{{ error }}</div>
      <template v-if="codeRequired">
        <label class="shell-upgrade-label" for="shell-upgrade-code">{{ t('shellStr.upgradeCode') }}</label>
        <Input id="shell-upgrade-code" v-model:value="code" type="text" inputmode="numeric" autocomplete="one-time-code" :maxlength="6"
          :placeholder="t('shellStr.upgradeCodeHint')" @keydown.enter="onEnter" />
      </template>
      <div class="shell-upgrade-foot">
        <!-- 已送出就取消不了，不讓人以為取消成功 -->
        <Button :disabled="sending" @click="cancel">{{ t('shellStr.upgradeCancel') }}</Button>
        <Button type="primary" :loading="sending" :disabled="!canSend" @click="send">{{ t('shellStr.upgradeConfirm') }}</Button>
      </div>
    </div>
    <template v-else>
      <div class="shell-upgrade-versions">
        <div v-for="item in versions" :key="item.label"><span>{{ item.label }}</span><b>{{ item.version }}</b></div>
      </div>
      <p v-if="introKey" class="shell-upgrade-text">{{ t(introKey) }}</p>
      <p v-if="screen === 'single' && release" class="shell-upgrade-text"><a class="shell-upgrade-link" v-bind="release">{{ linkText }}</a></p>
      <Alert v-if="warningKey" type="warning" role="note" :message="t(warningKey)" />
      <div class="shell-upgrade-foot">
        <template v-if="readOnly">
          <Button @click="close">{{ t('shellStr.upgradeClose') }}</Button>
          <Button v-if="release" type="primary" v-bind="release">{{ linkText }}</Button>
        </template>
        <template v-else>
          <Button v-if="release && (screen === 'pair' || screen === 'unknown')" v-bind="release">{{ linkText }}</Button>
          <Button @click="close">{{ t('shellStr.upgradeLater') }}</Button>
          <Button ref="startButton" type="primary" :disabled="screen === 'unknown'" @click="confirm">{{ t(screen === 'mixed' ? 'shellStr.upgradePrimaryOnly' : 'shellStr.upgradeStart') }}</Button>
        </template>
      </div>
    </template>
  </Modal>
</template>

<style scoped>
.shell-upgrade-versions { display: flex; flex-wrap: wrap; gap: 4px 28px; margin: 4px 0 14px; }
.shell-upgrade-versions span { display: block; color: rgba(0, 0, 0, 0.6); font-size: 13px; }
.shell-upgrade-versions b { font-size: 20px; }
.shell-upgrade-text { margin: 0 0 12px; }
.shell-upgrade-link { color: #9C4A2C; text-decoration: underline; }
.shell-upgrade-label { display: block; margin: 10px 0 4px; }
.shell-upgrade-error { margin-top: 2px; color: #CF1322; font-size: 13px; }
/* 只接程式給的焦點，本身不能操作 */
.shell-upgrade-job:focus { outline: none; }
/* 用表格排，英文較長的狀態會把整欄一起撐寬 */
.shell-upgrade-steps { display: table; width: 100%; margin: 0; padding: 0; list-style: none; }
.shell-upgrade-steps li { display: table-row; }
.shell-upgrade-steps span { display: table-cell; padding: 7px 0; border-bottom: 1px solid #F0F0F0; overflow-wrap: anywhere; }
.shell-upgrade-steps span:first-child { width: 56px; padding-right: 10px; white-space: nowrap; }
.shell-upgrade-steps .ok { color: #50613A; }
.shell-upgrade-steps .bad { color: #A83A3A; }
.shell-upgrade-steps .mut { color: rgba(0, 0, 0, 0.6); }
.shell-upgrade-steps .now { font-weight: 600; }
.shell-upgrade-notice { margin-top: 12px; }
.shell-upgrade-foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 18px; }
/* antd 的樣式帶兩個 :not()，選擇器要寫得一樣具體才蓋得過；停用的維持 antd */
.shell-upgrade-foot :deep(.ant-btn-primary:not(:disabled):not(.ant-btn-disabled)) { border-color: #141413; background: #141413; color: #fff; }
.shell-upgrade-foot :deep(.ant-btn-primary:not(:disabled):not(.ant-btn-disabled):hover) { border-color: #3D3D3A; background: #3D3D3A; color: #fff; }
.shell-upgrade-foot :deep(.ant-btn-default:not(:disabled):not(.ant-btn-disabled):hover),
.shell-upgrade-foot :deep(.ant-btn-default:not(:disabled):not(.ant-btn-disabled):active) { border-color: #C6613F; color: #9C4A2C; }
.shell-upgrade-foot :deep(.ant-btn:not(:disabled):focus-visible) { outline: 2px solid #C6613F; outline-offset: 2px; }
/* 有錯誤時維持 antd 的紅框 */
.shell-upgrade-form :deep(.ant-input:not(.ant-input-status-error):hover) { border-color: #C6613F; }
.shell-upgrade-form :deep(.ant-input:not(.ant-input-status-error):focus) { border-color: #C6613F; outline: 2px solid #C6613F; outline-offset: 2px; box-shadow: none; }
</style>
