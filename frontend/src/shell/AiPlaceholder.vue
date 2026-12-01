<script setup lang="ts">
import { Empty, Input } from 'ant-design-vue'
import { t } from '../shared/i18n'
</script>
<template>
  <section class="shell-ai" :aria-label="t('shellStr.toggleRight')">
    <Empty :description="t('shellStr.aiUnavailable')" />
    <Input.TextArea disabled :aria-label="t('shellStr.aiUnavailable')" :placeholder="t('shellStr.aiUnavailable')" />
  </section>
</template>
