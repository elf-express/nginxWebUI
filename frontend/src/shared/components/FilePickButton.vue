<script setup lang="ts">
import { ref } from 'vue'
import { Button } from 'ant-design-vue'

defineOptions({ inheritAttrs: false })
defineProps<{ label: string; accept?: string }>()
const emit = defineEmits<{ picked: [file: File | null] }>()
const input = ref<HTMLInputElement>()

function picked(file: File | null) {
  emit('picked', file)
  if (input.value) input.value.value = ''
}
</script>

<template>
  <Button v-bind="$attrs" @click="input?.click()">{{ label }}</Button>
  <input ref="input" hidden type="file" :accept="accept" @change="picked(input?.files?.[0] ?? null)" @cancel="picked(null)" />
</template>
