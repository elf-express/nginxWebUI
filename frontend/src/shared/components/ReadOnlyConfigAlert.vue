<script setup lang="ts">
import { Alert } from 'ant-design-vue'
import { t } from '../i18n'

defineProps<{ show: boolean }>()
</script>

<template>
  <Alert v-if="show" type="info" show-icon class="config-pages-readonly" :message="t('spaStr.readOnlyConfigPages')" style="margin-bottom: 12px" />
</template>
