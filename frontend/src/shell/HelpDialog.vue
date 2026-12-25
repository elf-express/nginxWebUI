<script setup lang="ts">
import { ref, watch } from 'vue'
import { Modal } from 'ant-design-vue'
import type { LangCode } from '../shared/components/languageDialog'
import { helpImageSize, helpImageUrl } from './help'
import { t } from './i18n'

const props = defineProps<{ open: boolean; lang: LangCode }>()
const emit = defineEmits<{ 'update:open': [boolean] }>()
const size = ref(helpImageSize(window.innerWidth))
// 視窗可能在兩次打開之間改過大小
watch(() => props.open, (open) => { if (open) size.value = helpImageSize(window.innerWidth) })
</script>

<template>
  <Modal :open="open" :footer="null" :width="size.modalWidth" :wrap-props="{ 'aria-label': t('commonStr.userTutorial') }" @cancel="emit('update:open', false)">
    <img class="shell-help-image" :src="helpImageUrl(lang)" :alt="t('commonStr.userTutorial')" :width="size.width" :height="size.height" />
  </Modal>
</template>

<style scoped>
.shell-help-image { display: block; max-width: 100%; object-fit: contain; }
</style>
