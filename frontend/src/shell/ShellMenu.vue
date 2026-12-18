<script setup lang="ts">
import { computed, ref } from 'vue'
import { Menu, MenuDivider, MenuItem, SubMenu } from 'ant-design-vue'
import type { ShellMenuGroup } from '../shared/shellBootstrap'
import { t } from './i18n'
import { groupTitle, isActiveItem } from './menu'
import { groupIcon, menuIcon } from './menuIcons'

const props = defineProps<{ groups: ShellMenuGroup[]; nodeLabel: string; pathname: string }>()
const openKeys = ref(props.groups.map(group => group.key))
function toggleGroup(key: string): void {
  openKeys.value = openKeys.value.includes(key) ? openKeys.value.filter(value => value !== key) : [...openKeys.value, key]
}
const selectedKeys = computed(() => props.groups.flatMap(group => group.items)
  .filter(item => isActiveItem(item, props.pathname))
  .map(item => item.key))
</script>

<template>
  <nav :aria-label="t('commonStr.mainNav')">
    <Menu v-model:open-keys="openKeys" mode="inline" :selected-keys="selectedKeys" trigger-sub-menu-action="click">
      <SubMenu v-for="group in groups" :key="group.key">
        <template #title>
          <button type="button" class="shell-group-toggle" :aria-label="groupTitle(group, nodeLabel, t)" :aria-expanded="openKeys.includes(group.key)" @click.stop="toggleGroup(group.key)" @keydown.enter.prevent.stop="toggleGroup(group.key)" @keydown.space.prevent.stop="toggleGroup(group.key)"><component :is="groupIcon(group.icon)" class="shell-group-icon" aria-hidden="true" /><span class="shell-group-label">{{ groupTitle(group, nodeLabel, t) }}</span></button>
        </template>
        <template v-for="item in group.items" :key="item.key">
          <!-- antd 以 vnode key 辨識選單項目；模板編譯器不准 template v-for 的子元素直接寫 key -->
          <MenuItem v-bind="{ key: item.key }">
            <template #icon><component :is="menuIcon(item.icon)" aria-hidden="true" /></template>
            <a :href="item.path" :target="item.target ?? undefined" :rel="item.target === '_blank' ? 'noopener noreferrer' : undefined" :aria-current="selectedKeys.includes(item.key) ? 'page' : undefined">{{ t(item.labelKey) }}</a>
          </MenuItem>
          <MenuDivider v-if="item.separatorAfter" />
        </template>
      </SubMenu>
    </Menu>
  </nav>
</template>

<style scoped>
.shell-group-toggle { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; border: 0; padding: 0; color: inherit; background: transparent; cursor: pointer; font: inherit; }
.shell-group-icon { font-size: 16px; }
.shell-group-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
