<script setup lang="ts">
import { Input } from 'ant-design-vue'
import { t } from '../i18n'
import FormModal from './FormModal.vue'

defineProps<{
  open: boolean
  step: 'code' | 'auth'
  imageUrl: string
  submitting: boolean
}>()
const code = defineModel<string>('code', { required: true })
const authCode = defineModel<string>('authCode', { required: true })
defineEmits<{ refresh: []; submit: []; cancel: [] }>()
</script>

<template>
  <FormModal
    :open="open"
    :title="t('remoteStr.verify')"
    :width="420"
    :submitting="submitting"
    @submit="$emit('submit')"
    @cancel="$emit('cancel')"
  >
    <div data-dialog="remote-captcha">
      <div v-if="step === 'code'" data-step="code">
        <label for="remote-code">{{ t('loginStr.code') }}</label>
        <Input id="remote-code" v-model:value="code" />
        <button type="button" :aria-label="t('commonStr.refreshCaptcha')" @click="$emit('refresh')">
          <img :src="imageUrl" alt="">
        </button>
      </div>
      <div v-else data-step="auth">
        <label for="remote-auth">{{ t('loginStr.authCode') }}</label>
        <Input id="remote-auth" v-model:value="authCode" />
      </div>
    </div>
  </FormModal>
</template>

<style scoped>
button {
  margin-top: 8px;
  padding: 0;
  background: transparent;
  border: 0;
  cursor: pointer;
}
</style>
