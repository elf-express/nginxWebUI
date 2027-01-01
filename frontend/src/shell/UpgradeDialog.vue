<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Alert, Button, Input, Modal } from 'ant-design-vue'
import { ApiError, SessionExpiredError } from '../shared/http'
import { t } from './i18n'
import type { ShellData, UpdateInfo, UpgradeNode, UpgradeStatus } from './types'

const props = defineProps<{
  open: boolean
  update: UpdateInfo
  /** null 代表還不知道（還沒回來，或讀取失敗）：看得到版號與更新內容，但不能開始 */
  status: UpgradeStatus | null
  admin: ShellData['admin']
  currentVersion: string
  /** 送出升版；被拒絕時 reject，ApiError 的 message 是後端已翻譯的原因 */
  start: (version: string, password: string, code: string) => Promise<void>
}>()
const emit = defineEmits<{ 'update:open': [boolean] }>()

const confirming = ref(false)
const password = ref('')
const code = ref('')
const error = ref('')
const sending = ref(false)
const passwordInput = ref<{ focus: () => void } | null>(null)
const startButton = ref<{ focus: () => void } | null>(null)

type Screen = 'limited' | 'missing' | 'unknown' | 'password' | 'mixed' | 'single' | 'pair'
/** 主備兩台，依 role 找，不看陣列順序；單機是 null */
const nodes = computed(() => {
  const find = (role: UpgradeNode['role']) => props.status?.nodes?.find(node => node.role === role)
  const primary = find('primary')
  const standby = find('standby')
  return primary && standby ? { primary, standby } : null
})
const screen = computed<Screen>(() => {
  if (props.admin.type !== 0) return 'limited'
  if (!props.status) return 'unknown'
  if (!props.status.installed) return 'missing'
  if (confirming.value) return 'password'
  if (props.status.syncPaused && nodes.value && nodes.value.primary.version !== nodes.value.standby.version) return 'mixed'
  return props.status.nodes ? 'pair' : 'single'
})
const title = computed(() => {
  if (screen.value === 'password') return t('shellStr.upgradeConfirmTitle', props.update.version)
  return t(screen.value === 'mixed' ? 'shellStr.upgradeMixedTitle' : 'shellStr.upgradeTitle')
})
const versions = computed(() => {
  if (screen.value === 'mixed' && nodes.value) {
    const { primary, standby } = nodes.value
    return [
      { label: t('shellStr.upgradePrimaryNode', primary.ip), version: primary.version ?? t('shellStr.upgradeVersionUnknown') },
      { label: t('shellStr.upgradeStandbyNode', standby.ip), version: standby.version ?? t('shellStr.upgradeVersionUnknown') },
    ]
  }
  return [
    { label: t('shellStr.upgradeCurrent'), version: props.currentVersion },
    { label: t('shellStr.upgradeNew'), version: props.update.version },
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
const linkText = computed(() => t(screen.value === 'missing' ? 'shellStr.upgradeInstructions' : 'shellStr.upgradeNotes'))
const release = computed(() => ({ href: props.update.url, target: '_blank', rel: 'noopener noreferrer', 'data-shell-update-link': '' }))
const codeRequired = computed(() => props.status?.codeRequired === true)
const canSend = computed(() => !sending.value && password.value !== '' && (!codeRequired.value || code.value !== ''))

function close(): void { emit('update:open', false) }

function clearFields(): void { password.value = code.value = error.value = '' }

async function confirm(): Promise<void> {
  clearFields()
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
    await props.start(props.update.version, sent.password, sent.code)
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
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void send()
}

// 關窗當下清掉密碼；畫面等下次打開才換回，免得關閉動畫中閃一下
watch(() => props.open, open => {
  clearFields()
  if (open) confirming.value = false
})
</script>

<template>
  <Modal :open="open" :title="title" :footer="null" :closable="false" :width="500" @cancel="close">
    <template v-if="screen === 'password'">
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
    </template>
    <template v-else>
      <div class="shell-upgrade-versions">
        <div v-for="item in versions" :key="item.label"><span>{{ item.label }}</span><b>{{ item.version }}</b></div>
      </div>
      <p v-if="introKey" class="shell-upgrade-text">{{ t(introKey) }}</p>
      <p v-if="screen === 'single'" class="shell-upgrade-text"><a class="shell-upgrade-link" v-bind="release">{{ linkText }}</a></p>
      <Alert v-if="warningKey" type="warning" role="note" :message="t(warningKey)" />
      <div class="shell-upgrade-foot">
        <template v-if="readOnly">
          <Button @click="close">{{ t('shellStr.upgradeClose') }}</Button>
          <Button type="primary" v-bind="release">{{ linkText }}</Button>
        </template>
        <template v-else>
          <Button v-if="screen === 'pair' || screen === 'unknown'" v-bind="release">{{ linkText }}</Button>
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
.shell-upgrade-foot { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 18px; }
</style>
