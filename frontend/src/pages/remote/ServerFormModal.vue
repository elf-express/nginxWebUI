<script lang="ts">
let seq = 0
function nextNonce() {
  return Date.now() + '-' + ++seq
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Input, InputPassword, Select, Typography, message } from 'ant-design-vue'
import FormModal from '../../shared/components/FormModal.vue'
import RemoteCaptchaModal from '../../shared/components/RemoteCaptchaModal.vue'
import TreePicker from '../../shared/components/TreePicker.vue'
import { t } from '../../shared/i18n'
import { notifyError } from '../../shared/notify'
import { remoteCaptchaUrl } from '../../shared/remoteCaptcha'
import { NO_GROUP_VALUE, fromPickerValue, toPickerValue, type PickerNode } from '../../shared/tree'
import { checkServerForm } from './address'
import { addOver, getAuth } from './api'
import type { ServerForm } from './types'

const props = defineProps<{
  open: boolean
  initial: ServerForm | null
  groupTree: PickerNode[]
  superAdmin: boolean
}>()
const emit = defineEmits<{ saved: []; cancel: [] }>()
const protocols = [{ value: 'http' }, { value: 'https' }]
const groups = computed(() => props.superAdmin
  ? props.groupTree
  : props.groupTree.filter(node => node.value !== NO_GROUP_VALUE))

function initialForm() {
  const initial = props.initial ?? { id: '', descr: '', protocol: 'http', ip: '', port: '', name: '', pass: '' }
  return { ...initial, parentId: toPickerValue(props.initial?.parentId, props.superAdmin), pass: '' }
}
const form = ref(initialForm())
const captchaOpen = ref(false)
const step = ref<'code' | 'auth'>('code')
const code = ref('')
const authCode = ref('')
const imageUrl = ref('')
const busy = ref(false)

function resetCodes() {
  step.value = 'code'
  code.value = ''
  authCode.value = ''
}

watch(() => props.open, open => {
  captchaOpen.value = false
  resetCodes()
  imageUrl.value = ''
  if (open) form.value = initialForm()
  else form.value.pass = ''
})

function refresh() {
  const { protocol, ip, port } = form.value
  imageUrl.value = remoteCaptchaUrl(protocol, ip, port, nextNonce())
}

function submit() {
  const warning = checkServerForm(form.value, !props.superAdmin)
  if (warning) {
    message.warning(t(warning))
    return
  }
  resetCodes()
  refresh()
  captchaOpen.value = true
}

async function verify() {
  if (busy.value) return
  busy.value = true
  const server = { ...form.value, parentId: fromPickerValue(form.value.parentId) }
  try {
    if (step.value === 'code' && await getAuth(server, code.value)) {
      step.value = 'auth'
      return
    }
    await addOver(server, code.value, step.value === 'auth' ? authCode.value : '')
    captchaOpen.value = false
    emit('saved')
  } catch (error) {
    notifyError(error)
    resetCodes()
    refresh()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <FormModal
    :open="open" :title="t(initial ? 'remoteStr.edit' : 'remoteStr.add')" :width="520"
    :submitting="busy" @submit="submit" @cancel="!busy && emit('cancel')"
  >
    <div data-dialog="remote-form" class="fields">
      <label for="remote-descr">{{ t('remoteStr.alias') }}</label>
      <Input id="remote-descr" v-model:value="form.descr" />
      <label for="remote-protocol">{{ t('remoteStr.protocol') }}</label>
      <Select id="remote-protocol" v-model:value="form.protocol" :options="protocols" />
      <Typography.Text v-if="form.protocol === 'http'" type="warning" data-role="http-warn" class="http-warn">
        {{ t('remoteStr.httpWarn') }}
      </Typography.Text>
      <label for="remote-group">{{ t('remoteStr.group') }}</label>
      <TreePicker id="remote-group" v-model:value="form.parentId" :tree-data="groups" />
      <label for="remote-ip">{{ t('remoteStr.ip') }}</label>
      <Input id="remote-ip" v-model:value="form.ip" />
      <label for="remote-port">{{ t('remoteStr.port') }}</label>
      <Input id="remote-port" v-model:value="form.port" />
      <label for="remote-name">{{ t('remoteStr.name') }}</label>
      <Input id="remote-name" v-model:value="form.name" autocomplete="username" />
      <label for="remote-pass">{{ t('remoteStr.pass') }}</label>
      <InputPassword id="remote-pass" v-model:value="form.pass" autocomplete="current-password" />
    </div>
  </FormModal>
  <RemoteCaptchaModal
    v-model:code="code" v-model:auth-code="authCode" :open="captchaOpen" :step="step"
    :image-url="imageUrl" :submitting="busy" @refresh="refresh" @submit="verify"
    @cancel="!busy && (captchaOpen = false)"
  />
</template>

<style scoped>
.fields {
  display: grid;
  grid-template-columns: fit-content(35%) minmax(0, 1fr);
  gap: 12px;
  align-items: center;
}
.http-warn { grid-column: 2; }
</style>
