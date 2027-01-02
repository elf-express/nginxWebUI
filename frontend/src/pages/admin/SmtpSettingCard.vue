<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { Alert, Button, Card, ConfigProvider, Input, InputNumber, Modal, Select, Spin, Switch } from 'ant-design-vue'
import {
  CheckCircleOutlined, EyeInvisibleOutlined, EyeOutlined, InfoCircleOutlined, WarningOutlined,
} from '@ant-design/icons-vue'
import { ApiError, SessionExpiredError } from '../../shared/http'
import { t } from '../../shared/i18n'
import {
  fetchMailSetting, fetchNginxStatus, isRecipientList, missingMailFields, saveMailSetting, saveNginxStatus, sendTestMail,
  type MailForm,
} from '../../shared/mail'

type Fields = MailForm & { mail_recipient: string }
type FieldId = keyof Fields
interface Result {
  type: 'success' | 'warning' | 'error'
  text: string
  note?: string
  notSaved?: string[]
}

const TEXT_FIELDS = [
  { id: 'mail_host', label: 'mailStr.host' },
  { id: 'mail_port', label: 'mailStr.port', inputmode: 'numeric' },
  { id: 'mail_from', label: 'mailStr.from' },
  { id: 'mail_user', label: 'mailStr.user' },
] as const
/** 畫面上的順序，用來找第一個錯的欄位 */
const FIELD_ORDER: FieldId[] = [
  'mail_host', 'mail_port', 'mail_from', 'mail_user', 'mail_pass', 'mail_ssl', 'mail_interval', 'mail_recipient',
]
const HINTS = {
  info: { text: 'mailStr.noRecipientHint', icon: InfoCircleOutlined },
  warning: { text: 'mailStr.switchOffHint', icon: WarningOutlined },
  success: { text: 'mailStr.willSend', icon: CheckCircleOutlined },
}

const fields = reactive<Fields>({
  mail_host: '', mail_port: '', mail_from: '', mail_user: '', mail_pass: '', mail_ssl: 'true', mail_interval: '', mail_recipient: '',
})
const master = ref(false)
const passSet = ref(false)
const showPass = ref(false)
const state = ref<'loading' | 'failed' | 'ready'>('loading')
const saving = ref(false)
const testing = ref(false)
/** 欄位 → 錯誤訊息的 i18n 鍵 */
const errors = ref<Partial<Record<FieldId, string>>>({})
const result = ref<Result | null>(null)

const busy = computed(() => saving.value || testing.value)
const incomplete = computed(() => Object.values(errors.value).includes('mailStr.noFill'))
/** 有缺漏時仍可測試發送，那時先顯示測試結果 */
const shownResult = computed<Result | null>(() => result.value ?? (incomplete.value ? { type: 'warning', text: t('mailStr.noFill') } : null))
const hint = computed<keyof typeof HINTS>(() => {
  if (!fields.mail_recipient.trim()) return 'info'
  return master.value ? 'success' : 'warning'
})
const sslOptions = [
  { value: 'true', label: t('commonStr.open') },
  { value: 'false', label: t('commonStr.close') },
]

let confirming = false
/** 確認視窗關閉後要聚焦的元素 */
let focusAfterConfirm = ''

async function focusOn(id: string) {
  // 視窗收起時 antd 會動到焦點，太早移會被搶走
  if (confirming) {
    focusAfterConfirm = id
    return
  }
  await nextTick()
  document.getElementById(id)?.focus()
}

function edit(id: FieldId, value: string) {
  fields[id] = value
  delete errors.value[id]
}

function describe(id: FieldId, hintId?: string): string | undefined {
  const error = errors.value[id]
  if (!error) return hintId
  return error === 'mailStr.noFill' && !result.value ? `${id}-help smtp-alert` : `${id}-help`
}

watch(master, on => {
  if (!on && errors.value.mail_recipient === 'mailStr.needRecipient') delete errors.value.mail_recipient
})

async function load() {
  state.value = 'loading'
  try {
    const [setting, status] = await Promise.all([fetchMailSetting(), fetchNginxStatus()])
    Object.assign(fields, {
      mail_host: setting.mail_host ?? '',
      mail_port: setting.mail_port ?? '',
      mail_from: setting.mail_from ?? '',
      mail_user: setting.mail_user ?? '',
      mail_pass: '',
      mail_ssl: setting.mail_ssl ?? 'true',
      mail_interval: setting.mail_interval ?? '',
      mail_recipient: status.mail,
    })
    passSet.value = setting.mail_passSet === true
    master.value = status.monitor
    state.value = 'ready'
  } catch (error) {
    // 登入過期時頁面正在轉到登入頁
    if (error instanceof SessionExpiredError) return
    console.error(error)
    state.value = 'failed'
    void focusOn('smtp-error')
  }
}

function retry() {
  // 重試鈕會消失，焦點先留在卡片
  document.getElementById('smtp-card')?.focus()
  void load()
}

function validate(): boolean {
  const found: Partial<Record<FieldId, string>> = {}
  for (const id of missingMailFields(fields, passSet.value)) found[id] = 'mailStr.noFill'
  const recipients = fields.mail_recipient.trim()
  if (!recipients) {
    if (master.value) found.mail_recipient = 'mailStr.needRecipient'
  } else if (!isRecipientList(recipients)) {
    found.mail_recipient = 'remoteStr.emailTips'
  }
  errors.value = found
  const first = FIELD_ORDER.find(id => found[id])
  if (first) void focusOn(first)
  return !first
}

async function succeeds(request: Promise<void>): Promise<boolean> {
  try {
    await request
    return true
  } catch (error) {
    if (error instanceof SessionExpiredError) throw error
    console.error(error)
    return false
  }
}

async function save() {
  if (busy.value) return
  result.value = null
  if (!validate()) return
  saving.value = true
  try {
    const { mail_recipient: recipients, ...smtp } = fields
    const passKept = smtp.mail_pass.trim() === ''
    const smtpSaved = await succeeds(saveMailSetting(smtp))
    if (smtpSaved) {
      fields.mail_pass = ''
      showPass.value = false
      passSet.value = true
    }
    const recipientsSaved = await succeeds(saveNginxStatus(recipients.trim(), master.value))
    if (smtpSaved && recipientsSaved) {
      result.value = { type: 'success', text: t('mailStr.saved'), note: passKept ? t('mailStr.passKept') : undefined }
      return
    }
    result.value = smtpSaved || recipientsSaved
      ? {
          type: 'warning',
          text: t('mailStr.savePartial'),
          notSaved: [t(smtpSaved ? 'mailStr.recipientsSwitchNotSaved' : 'mailStr.smtpNotSaved')],
        }
      : { type: 'error', text: t('commonStr.requestFailed') }
    void focusOn('smtp-alert')
  } catch (error) {
    if (!(error instanceof SessionExpiredError)) throw error
  } finally {
    saving.value = false
  }
}

/** 後端的訊息是「錯誤: 原因」；畫面已寫明測試失敗，只留原因 */
function failReason(error: unknown): string {
  const message = error instanceof ApiError ? error.message : ''
  const prefix = `${t('commonStr.error')}:`
  const reason = message.startsWith(prefix) ? message.slice(prefix.length) : message
  return reason.trim() || t('commonStr.requestFailed')
}

async function sendTest() {
  if (busy.value) return
  result.value = null
  delete errors.value.mail_recipient
  const recipients = fields.mail_recipient.trim()
  if (!isRecipientList(recipients)) {
    errors.value.mail_recipient = 'remoteStr.emailTips'
    void focusOn('mail_recipient')
    return
  }
  testing.value = true
  try {
    await sendTestMail(recipients)
    result.value = { type: 'success', text: t('remoteStr.sendSuccess') }
  } catch (error) {
    if (error instanceof SessionExpiredError) return
    console.error(error)
    result.value = { type: 'error', text: t('mailStr.testFailed', failReason(error)) }
    void focusOn('smtp-alert')
  } finally {
    testing.value = false
  }
}

function confirmTest() {
  if (busy.value) return
  confirming = true
  focusAfterConfirm = 'smtp-test'
  // 不用 confirmAction：它沒有 afterClose。開啟動畫還沒跑完就按提交時 antd 不會還焦點，只有 afterClose 一定會來
  Modal.confirm({
    content: t('remoteStr.testSend'),
    okText: t('commonStr.submit'),
    cancelText: t('commonStr.close'),
    // 不等寄送結果：視窗先收起，進度與結果顯示在卡片上
    onOk: () => { void sendTest() },
    afterClose: () => {
      confirming = false
      void focusOn(focusAfterConfirm)
    },
  })
}

onMounted(load)
</script>

<template>
  <Card
    id="smtp-card" class="smtp-card" size="small" role="region" tabindex="-1" aria-labelledby="smtp-title"
    :aria-busy="state === 'loading' || busy ? 'true' : undefined"
  >
    <template #title><span id="smtp-title">{{ t('mailStr.settingTitle') }}</span></template>
    <div v-if="state === 'loading'" id="smtp-loading" class="smtp-loading"><Spin size="small" />{{ t('mailStr.loading') }}</div>
    <Alert v-else-if="state === 'failed'" id="smtp-error" class="smtp-notice" type="error" show-icon role="alert" tabindex="-1" :message="t('mailStr.loadFailed')">
      <template #action>
        <Button id="smtp-retry" size="small" @click="retry">{{ t('commonStr.retry') }}</Button>
      </template>
    </Alert>
    <template v-else>
      <p class="setting-tip">{{ t('mailStr.settingTip') }}</p>
      <div class="smtp-fields">
        <div v-for="field in TEXT_FIELDS" :key="field.id" class="smtp-field">
          <label :for="field.id">{{ t(field.label) }}</label>
          <Input
            :id="field.id" :value="fields[field.id]" :readonly="busy" autocomplete="off" :inputmode="'inputmode' in field ? field.inputmode : undefined"
            :status="errors[field.id] ? 'error' : undefined" :aria-invalid="errors[field.id] ? 'true' : undefined"
            :aria-describedby="describe(field.id)" @update:value="edit(field.id, $event)"
          />
          <p v-if="errors[field.id]" :id="`${field.id}-help`" class="smtp-help" role="alert">{{ t(errors[field.id]!) }}</p>
        </div>
        <div class="smtp-field">
          <label for="mail_pass">{{ t('mailStr.pass') }}</label>
          <Input
            id="mail_pass" :value="fields.mail_pass" :readonly="busy" :type="showPass ? 'text' : 'password'" autocomplete="new-password"
            :status="errors.mail_pass ? 'error' : undefined" :aria-invalid="errors.mail_pass ? 'true' : undefined"
            :aria-describedby="describe('mail_pass', 'mail_pass-hint')" @update:value="edit('mail_pass', $event)"
          >
            <template #suffix>
              <button type="button" class="pass-toggle" :aria-label="t('loginStr.showPass')" :aria-pressed="showPass" @click="showPass = !showPass">
                <EyeOutlined v-if="showPass" aria-hidden="true" /><EyeInvisibleOutlined v-else aria-hidden="true" />
              </button>
            </template>
          </Input>
          <p v-if="errors.mail_pass" id="mail_pass-help" class="smtp-help" role="alert">{{ t(errors.mail_pass) }}</p>
          <p v-else id="mail_pass-hint" class="smtp-extra">{{ t(passSet ? 'mailStr.passSet' : 'mailStr.passUnset') }}</p>
        </div>
        <div class="smtp-field">
          <label for="mail_ssl">{{ t('mailStr.ssl') }}</label>
          <Select id="mail_ssl" v-model:value="fields.mail_ssl" class="smtp-wide" :options="sslOptions" :disabled="busy" />
        </div>
        <div class="smtp-field">
          <label for="mail_interval">{{ t('mailStr.interval') }}</label>
          <InputNumber
            id="mail_interval" class="smtp-wide" :value="fields.mail_interval === '' ? undefined : Number(fields.mail_interval)" :readonly="busy"
            :status="errors.mail_interval ? 'error' : undefined" :aria-invalid="errors.mail_interval ? 'true' : undefined"
            :aria-describedby="describe('mail_interval')"
            @update:value="(v: string | number | null) => edit('mail_interval', v == null ? '' : String(v))"
          />
          <p v-if="errors.mail_interval" id="mail_interval-help" class="smtp-help" role="alert">{{ t(errors.mail_interval) }}</p>
        </div>
        <div class="smtp-field">
          <label for="mail_recipient">{{ t('mailStr.recipient') }}</label>
          <Input
            id="mail_recipient" :value="fields.mail_recipient" :readonly="busy" autocomplete="off" :placeholder="t('remoteStr.mailMany')"
            :status="errors.mail_recipient ? 'error' : undefined" :aria-invalid="errors.mail_recipient ? 'true' : undefined"
            :aria-describedby="describe('mail_recipient')" @update:value="edit('mail_recipient', $event)"
          />
          <p v-if="errors.mail_recipient" id="mail_recipient-help" class="smtp-help" role="alert">{{ t(errors.mail_recipient) }}</p>
        </div>
      </div>
      <div class="switch-row">
        <Switch
          id="mail_master" v-model:checked="master" :disabled="busy" :aria-label="t('mailStr.masterSwitch')"
          :checked-children="t('commonStr.open')" :un-checked-children="t('commonStr.close')"
        />
        <span aria-hidden="true">{{ t('mailStr.masterSwitch') }}</span>
      </div>
      <p id="smtp-hint" class="send-hint" :class="hint" role="status">
        <component :is="HINTS[hint].icon" class="send-hint-icon" aria-hidden="true" />
        <span>{{ t(HINTS[hint].text) }}</span>
      </p>
      <Alert
        v-if="shownResult" id="smtp-alert" class="smtp-notice smtp-result" :type="shownResult.type" show-icon tabindex="-1"
        :role="shownResult.type === 'success' ? 'status' : 'alert'"
      >
        <template #message>
          <div>{{ shownResult.text }}</div>
          <div v-if="shownResult.note">{{ shownResult.note }}</div>
          <ul v-if="shownResult.notSaved"><li v-for="part in shownResult.notSaved" :key="part">{{ part }}</li></ul>
        </template>
      </Alert>
      <ConfigProvider :auto-insert-space-in-button="false">
        <div class="card-actions">
          <Button id="smtp-save" type="primary" :disabled="testing" :loading="saving" @click="save">{{ t('aiStr.save') }}</Button>
          <Button id="smtp-test" :disabled="saving" :loading="testing" @click="confirmTest">{{ t('remoteStr.testMail') }}</Button>
        </div>
      </ConfigProvider>
    </template>
  </Card>
</template>

<style scoped>
.setting-tip { margin: 0 0 12px; color: #52514E; font-size: 12px; line-height: 1.6; }
.smtp-loading { display: grid; place-items: center; gap: 8px; padding: 24px 0; color: #52514E; }
.smtp-fields { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; }
.smtp-field { margin-bottom: 8px; }
.smtp-field label { display: block; margin-bottom: 4px; }
.smtp-wide { width: 100%; }
.smtp-help, .smtp-extra { margin: 4px 0 0; font-size: 12px; }
.smtp-help { color: #A83A3A; }
.smtp-extra { color: #6E6C66; }
.pass-toggle { padding: 0 4px; border: 0; background: transparent; color: #898781; cursor: pointer; }
.switch-row { display: flex; align-items: center; gap: 10px; margin-top: 12px; padding-top: 12px; border-top: 1px solid #EDEAE1; }
.send-hint {
  display: flex; align-items: flex-start; gap: 6px; margin: 10px 0 0; padding: 6px 10px;
  border: 1px solid; border-radius: 6px; font-size: 12px; line-height: 1.5;
}
.send-hint-icon { margin-top: 2px; font-size: 14px; }
.send-hint.success { background: #EFF1E9; border-color: #CBD2B8; color: #5D7044; }
.send-hint.warning { background: #FAF3E3; border-color: #E8CF9A; color: #8A6516; }
.send-hint.info { background: #EDF2F8; border-color: #C3D4E7; color: #3E6690; }
.smtp-result { align-items: flex-start; margin-top: 12px; overflow-wrap: anywhere; }
.smtp-result :deep(.ant-alert-icon) { margin-top: 4px; }
.smtp-result ul { margin: 4px 0 0; padding-left: 18px; }
.smtp-result li { list-style: disc; }
.card-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.smtp-card:focus-visible, .smtp-notice:focus-visible, .pass-toggle:focus-visible {
  outline: 1px solid #C6613F; outline-offset: 2px; box-shadow: 0 0 0 2px rgba(198, 97, 63, .28);
}
</style>
