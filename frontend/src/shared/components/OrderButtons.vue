<script setup lang="ts">
import { ref } from 'vue'
import { ArrowDownOutlined, ArrowUpOutlined } from '@ant-design/icons-vue'
import { Button } from 'ant-design-vue'
import { t } from '../i18n'
import { notifyError } from '../notify'
import { setOrder } from '../order'
import IconAction from './IconAction.vue'

// upCount：upstream 上移送 1、stream 上移送 -1（後端排序方向不同），下移送相反數
// icon：改用圖示按鈕。三個開關預設 undefined（視同 false）：寫 false 會讓 StreamPage.test.ts 的 props 比對多出三個鍵
const props = withDefaults(defineProps<{
  endpoint: string; id: string; upCount: 1 | -1
  icon?: boolean; disableUp?: boolean; disableDown?: boolean
}>(), { icon: undefined, disableUp: undefined, disableDown: undefined })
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
  <template v-if="icon">
    <IconAction :icon="ArrowUpOutlined" :label="t('commonStr.up')" :disabled="disableUp" :loading="busy" @click="move(upCount)" />
    <IconAction :icon="ArrowDownOutlined" :label="t('commonStr.down')" :disabled="disableDown" :loading="busy" @click="move(-upCount)" />
  </template>
  <template v-else>
    <Button size="small" :disabled="disableUp" :loading="busy" @click="move(upCount)">{{ t('commonStr.up') }}</Button>
    <Button size="small" :disabled="disableDown" :loading="busy" @click="move(-upCount)">{{ t('commonStr.down') }}</Button>
  </template>
</template>
