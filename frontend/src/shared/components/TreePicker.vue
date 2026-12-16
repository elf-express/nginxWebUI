<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { TreeSelect } from 'ant-design-vue'
import { collectServers, type PickerNode } from '../tree'

const props = defineProps<{
  treeData: PickerNode[]
  value: string | string[] | undefined
  multiple?: boolean
  disabledValues?: string[]
  placeholder?: string
  id?: string
  ariaLabel?: string
}>()
const emit = defineEmits<{ 'update:value': [value: string | string[]] }>()
const checked = ref(props.value)
watch(() => props.value, value => { checked.value = value }, { deep: true })

const disabled = computed(() => new Set(props.disabledValues))
const options = computed(() => {
  function option(node: PickerNode): PickerNode & { title: string; disabled: boolean } {
    return {
      ...node,
      title: node.label,
      disabled: disabled.value.has(node.value),
      children: node.children?.map(option),
    }
  }
  return props.treeData.map(option)
})

function change(value: string | string[]) {
  checked.value = value
  const selected = Array.isArray(value)
    ? collectServers(value, props.treeData, disabled.value)
    : value
  emit('update:value', selected)
}
</script>

<template>
  <TreeSelect
    :id="id"
    :aria-label="ariaLabel"
    :value="checked"
    :tree-data="options"
    :placeholder="placeholder"
    :tree-checkable="multiple"
    :show-search="false"
    tree-default-expand-all
    show-checked-strategy="SHOW_ALL"
    style="width: 100%"
    @update:value="change"
  />
</template>
