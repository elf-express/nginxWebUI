<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Menu, MenuItem, SubMenu } from 'ant-design-vue'
import { t } from '../shared/i18n'
import type { MenuGroup } from './types'

const props = defineProps<{ groups: MenuGroup[]; activePath: string; collapsed: boolean; localType: string }>()
const openKeys = ref<string[]>(props.collapsed ? [] : props.groups.map(group => group.key))
watch(() => props.collapsed, collapsed => { openKeys.value = collapsed ? [] : props.groups.map(group => group.key) })
function toggleGroup(key: string): void {
  openKeys.value = openKeys.value.includes(key) ? openKeys.value.filter(value => value !== key) : [...openKeys.value, key]
}
const selectedKeys = computed(() => props.groups.flatMap(group => group.items)
  .filter(item => { try { return new URL(item.href, window.location.href).pathname === props.activePath } catch { return false } })
  .map(item => item.key))
/** 第一組顯示本機／遠端名稱；名稱取不到時退回主導覽名稱，群組按鈕不會沒有名稱 */
function groupTitle(group: MenuGroup, index: number): string {
  return (index === 0 && props.localType) || group.label || t('commonStr.mainNav')
}
</script>

<template>
  <nav :aria-label="t('commonStr.mainNav')">
    <Menu v-model:open-keys="openKeys" mode="inline" :inline-collapsed="collapsed" :selected-keys="selectedKeys" trigger-sub-menu-action="click">
      <SubMenu v-for="(group, index) in groups" :key="group.key">
        <template #title>
          <button type="button" class="shell-group-toggle" :aria-label="groupTitle(group, index)" :aria-expanded="openKeys.includes(group.key)" @click.stop="toggleGroup(group.key)" @keydown.enter.prevent.stop="toggleGroup(group.key)" @keydown.space.prevent.stop="toggleGroup(group.key)">{{ groupTitle(group, index) }}</button>
        </template>
        <MenuItem v-for="item in group.items" :key="item.key">
          <a :href="item.href" :target="item.target" :rel="item.target === '_blank' ? 'noopener noreferrer' : undefined" :aria-current="selectedKeys.includes(item.key) ? 'page' : undefined">{{ item.label }}</a>
        </MenuItem>
      </SubMenu>
    </Menu>
  </nav>
</template>

<style scoped>
.shell-group-toggle { border: 0; padding: 0; color: inherit; background: transparent; cursor: pointer; font: inherit; }
</style>
