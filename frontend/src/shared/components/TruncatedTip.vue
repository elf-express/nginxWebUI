<script setup lang="ts">
import { ref } from 'vue'
import { Tooltip } from 'ant-design-vue'
import { useTruncated } from '../truncation'

const props = defineProps<{ text: string }>()
defineSlots<{ default(props: { setEl: (el: unknown) => void; tabindex: 0 | undefined }): unknown }>()

const el = ref<HTMLElement | null>(null)
const active = useTruncated(el, () => props.text)

// 被量的元素留在使用端的模板裡，使用端的 scoped 樣式照舊套得到
function setEl(node: unknown) {
  el.value = node instanceof HTMLElement ? node : null
}
</script>

<template>
  <!-- 不加任何外層元素；沒被截斷時內容給空字串，Tooltip 不彈出、元素也不重建 -->
  <Tooltip :title="active ? text : ''" :trigger="['hover', 'focus']">
    <slot :set-el="setEl" :tabindex="active ? 0 : undefined" />
  </Tooltip>
</template>
