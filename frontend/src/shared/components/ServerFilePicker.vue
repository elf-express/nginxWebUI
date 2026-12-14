<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Input, Modal, Tree, message, type TreeProps } from 'ant-design-vue'
import FormModal from './FormModal.vue'
import { t } from '../i18n'
import { notifyError } from '../notify'
import { listServerFiles, makeServerDir, normalizePath } from '../serverFiles'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ select: [path: string]; close: [] }>()

interface FileNode {
  key: string
  title: string
  isLeaf: boolean
  children?: FileNode[]
}

// 英文字典沿用舊頁排版用的 HTML entity，僅移除空白，不渲染 HTML。
const okText = t('commonStr.ok').replaceAll('&nbsp;', '').trim()
const roots = ref<FileNode[]>([])
const selected = ref<FileNode>()
const expanded = ref<(string | number)[]>([])
const adding = ref(false)
const submitting = ref(false)
const name = ref('')

async function children(dir?: string): Promise<FileNode[]> {
  const files = await listServerFiles(dir)
  return files.map(file => ({ key: file.id, title: file.name, isLeaf: file.isParent !== 'true' }))
}

watch(() => props.open, async (open, _, onCleanup) => {
  if (!open) return
  roots.value = []
  selected.value = undefined
  expanded.value = []
  adding.value = false
  let active = true
  onCleanup(() => { active = false })
  try {
    const files = await children()
    if (active) roots.value = files
  } catch (error) {
    if (active) notifyError(error)
  }
}, { immediate: true })

const loadData: TreeProps['loadData'] = async node => {
  const file = node.dataRef as FileNode
  try {
    file.children = await children(file.key)
  } catch (error) {
    notifyError(error)
    // Tree 需要 rejected promise 才能在下次展開重試。
    throw error
  }
}

const select: TreeProps['onSelect'] = (keys, { node }) => {
  selected.value = keys.length ? node.dataRef as FileNode : undefined
}

function finish(path?: string) {
  if (path !== undefined) emit('select', normalizePath(path))
  emit('close')
}

function addDir() {
  if (!selected.value || selected.value.isLeaf) {
    message.warning(t('commonStr.noDir'))
    return
  }
  name.value = ''
  adding.value = true
}

async function createDir() {
  const parent = selected.value!
  if (!name.value.trim() || submitting.value) return
  submitting.value = true
  try {
    await makeServerDir(normalizePath(parent.key), name.value)
    adding.value = false
    parent.children = await children(parent.key)
    if (!expanded.value.includes(parent.key)) expanded.value.push(parent.key)
  } catch (error) {
    notifyError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Modal :open="open" :title="t('commonStr.selectFile')" :width="400" destroy-on-close @cancel="finish()">
    <Tree v-model:expanded-keys="expanded" :tree-data="roots" :load-data="loadData" @select="select" />
    <template #footer>
      <Button type="primary" @click="finish(selected?.key)">{{ okText }}</Button>
      <Button @click="finish('')">{{ t('commonStr.clear') }}</Button>
      <Button @click="finish()">{{ t('commonStr.close') }}</Button>
      <Button @click="addDir">{{ t('commonStr.addDir') }}</Button>
    </template>
  </Modal>
  <FormModal :open="adding" :title="t('commonStr.addDir')" :submitting="submitting" @submit="createDir" @cancel="adding = false">
    <Input v-model:value="name" :aria-label="t('commonStr.addDir')" />
  </FormModal>
</template>

<style scoped>
.ant-tree { max-height: 55vh; overflow: auto; }
</style>
