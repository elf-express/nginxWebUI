<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { t } from '../../shared/i18n'
import { showLoadFailure } from '../../shared/loadFailure'

// Vue 會傳 error，給儀表板的 can-manage、heading-level 也會落到這裡；都不該變成 HTML 屬性
defineOptions({ inheritAttrs: false })
defineProps<{ error?: Error }>()

const el = ref<HTMLElement | null>(null)

onMounted(() => {
  if (el.value) showLoadFailure(el.value, { message: t('spaStr.loadFailed'), reload: t('spaStr.reload') })
})
</script>

<template>
  <div ref="el"></div>
</template>
