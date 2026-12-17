<script setup lang="ts">
import { ref } from 'vue'
import { Button, Modal, Radio, RadioGroup } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import type { CmdOption, CmdType } from './runCmd'
const props = defineProps<{ open: boolean; type: CmdType; options: CmdOption[]; initial: string }>()
const emit = defineEmits<{ submit: [option: CmdOption]; close: [] }>()
const selected = ref(props.initial)
function submit() {
  const option = props.options.find(item => item.id === selected.value)
  if (option) emit('submit', option)
}
</script>

<template>
  <Modal :open="open" :title="t('confStr.runCmd')" @cancel="emit('close')">
    <RadioGroup v-model:value="selected" :name="type" class="cmd-options">
      <Radio v-for="option in options" :key="option.id" :value="option.id">{{ option.label }}</Radio>
    </RadioGroup>
    <template #footer>
      <Button @click="emit('close')">{{ t('commonStr.close') }}</Button>
      <Button type="primary" @click="submit">{{ t('commonStr.submit') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>
.cmd-options { display: grid; gap: 6px; }
</style>
