<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button, Checkbox, Input, Select, Switch } from 'ant-design-vue'
import { FolderOpenOutlined } from '@ant-design/icons-vue'
import ServerFilePicker from '../../shared/components/ServerFilePicker.vue'
import { t } from '../../shared/i18n'
import { HOST_HEADERS, TYPE_ORDER, moveItem, newLocationRow, type LocationRow } from './locationRows'
import ParamDialog from './ParamDialog.vue'
import type { NamedOption } from './types'

// Ant Design Vue 將 aria-label 放在外層，鍵盤聚焦的是內層 combobox。
function vSelectLabel(element: HTMLElement) {
  const label = element.getAttribute('aria-label')
  if (label) element.querySelector('input[role="combobox"]')?.setAttribute('aria-label', label)
}

const props = defineProps<{ upstreamList: NamedOption[] }>()
const rows = defineModel<LocationRow[]>({ required: true })
const editing = ref<LocationRow>()
const picking = ref<LocationRow>()
const types = TYPE_ORDER.map(value => ({ value, label: t('serverStr.serverType' + value) }))
const hosts = HOST_HEADERS.map(value => ({ value, label: value }))
const protocols = ['http', 'https'].map(value => ({ value, label: value }))
const roots = ['root', 'alias'].map(value => ({ value, label: t('serverStr.' + value + 'Model') }))
const upstreams = computed(() => props.upstreamList.length
  ? props.upstreamList.map(u => ({ value: u.id, label: u.name }))
  : [{ value: '', label: t('serverStr.noUpstream') }])
</script>

<template>
  <div class="actions">
    <Button data-action="add-location" @click="rows = [...rows, newLocationRow()]">{{ t('serverStr.addLocation') }}</Button>
    <slot />
  </div>
  <div class="locations">
    <table>
      <thead>
        <tr>
          <th v-for="key in ['serverStr.status', 'serverStr.listenPath', 'serverStr.proxyType', 'serverStr.proxyTarget', 'commonStr.operation']" :key="key">
            {{ t(key) }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, index) in rows" :key="row.key" data-location-row>
          <td>
            <Switch :checked="row.enable === 1" @update:checked="row.enable = $event ? 1 : 0" :aria-label="t('serverStr.status')" />
          </td>
          <td><Input v-model:value="row.path" :aria-label="t('serverStr.listenPath')" /></td>
          <td><Select v-select-label v-model:value="row.type" :options="types" :aria-label="t('serverStr.proxyType')" /></td>
          <td>
            <Input
              v-if="row.type === 0" v-model:value="row.value" :aria-label="t('serverStr.proxyTarget')"
              :placeholder="t('serverStr.example') + '：http://127.0.0.1:8080'"
            />
            <template v-else-if="row.type === 1">
              <Select v-select-label v-model:value="row.rootType" :options="roots" :aria-label="t('serverStr.rootModel')" />
              <div class="actions">
                <Input v-model:value="row.rootPath" placeholder="/root/www" :aria-label="t('serverStr.proxyTarget')" />
                <Button data-action="pick-root" :aria-label="t('commonStr.selectPath')" @click="picking = row">
                  <FolderOpenOutlined />
                </Button>
              </div>
              <Input v-model:value="row.rootPage" :placeholder="t('serverStr.defaultPage')" :aria-label="t('serverStr.defaultPage')" />
            </template>
            <template v-else-if="row.type === 2">
              <Select v-select-label v-model:value="row.upstreamType" :options="protocols" :aria-label="t('serverStr.proxyTarget')" />
              <Select v-select-label
                :value="upstreams.find(u => u.value === row.upstreamId)?.value"
                :options="upstreams" :aria-label="t('serverStr.toUpstream')" @update:value="row.upstreamId = typeof $event === 'string' ? $event : ''"
              />
              <Input v-model:value="row.upstreamPath" :placeholder="t('serverStr.extPathTips')" :aria-label="t('serverStr.extPathTips')" />
            </template>
            <template v-else-if="row.type === 4">
              <Input v-model:value="row.returnUrl" placeholder="https://www.baidu.com" :aria-label="t('serverStr.proxyTarget')" />
              <Checkbox
                :checked="row.returnPath === 1" :aria-label="t('serverStr.returnPath')" @update:checked="row.returnPath = $event ? 1 : 0"
              >{{ t('serverStr.returnPath') }}</Checkbox>
            </template>
            <template v-if="row.type === 0 || row.type === 2">
              <Checkbox
                :checked="row.header === 1" :aria-label="t('serverStr.headerAddHost')" @update:checked="row.header = $event ? 1 : 0"
              >{{ t('serverStr.headerAddHost') }} :</Checkbox>
              <Select v-select-label v-model:value="row.headerHost" :options="hosts" :aria-label="t('serverStr.headerAddHost')" />
            </template>
          </td>
          <td>
            <div class="actions">
              <Button data-action="location-params" @click="editing = row">{{ t('serverStr.extParm') }}</Button>
              <Button danger @click="rows = rows.filter(item => item.key !== row.key)">{{ t('commonStr.del') }}</Button>
              <Button @click="rows = moveItem(rows, index, -1)">{{ t('commonStr.up') }}</Button>
              <Button @click="rows = moveItem(rows, index, 1)">{{ t('commonStr.down') }}</Button>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <ParamDialog v-if="editing" v-model:param-json="editing.paramJson" open @close="editing = undefined" />
  <ServerFilePicker :open="!!picking" @select="picking && (picking.rootPath = $event)" @close="picking = undefined" />
</template>

<style scoped>
.locations { overflow-x: auto; }
table { width: 100%; min-width: 760px; table-layout: fixed; }
th, td { padding: 6px; text-align: left; vertical-align: top; border-bottom: 1px solid #EDEAE1; }
th:first-child { width: 76px; }
th:nth-child(3) { width: 155px; }
th:nth-child(4) { width: 34%; }
th:last-child { width: 23%; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
.actions > .ant-input { flex: 1; min-width: 0; }
.ant-select { width: 100%; }
td > * + * { margin-top: 6px; }
</style>
