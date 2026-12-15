<script setup lang="ts">
import { ref } from 'vue'
import { Button } from 'ant-design-vue'
import { t } from '../i18n'
import { notifyError } from '../notify'
import { setOrder } from '../order'

// upCount：upstream 上移送 1、stream 上移送 -1（後端排序方向不同），下移送相反數
const props = defineProps<{ endpoint: string; id: string; upCount: 1 | -1 }>()
const emit = defineEmits<{ moved: [] }>()
const busy = ref(false)

async function move(count: number) {
  if (busy.value) return
  busy.value = true
  try {
    await setOrder(props.endpoint, props.id, count)
    emit('moved')
  } catch (error) {
    notifyError(error)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Button size="small" :loading="busy" @click="move(upCount)">{{ t('commonStr.up') }}</Button>
  <Button size="small" :loading="busy" @click="move(-upCount)">{{ t('commonStr.down') }}</Button>
</template>
