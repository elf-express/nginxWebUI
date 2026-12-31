<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { Menu, MenuItem, SubMenu } from 'ant-design-vue'
import type { ShellMenuData } from '../shared/shellBootstrap'
import { t } from './i18n'
import { groupTitle, groupToExpand, isActiveItem } from './menu'
import { groupIcon, menuIcon } from './menuIcons'

const props = defineProps<{ menu: ShellMenuData; pathname: string; labelledby?: string }>()
type Key = string | number
const initial = groupToExpand(props.menu, props.pathname)
const openKeys = ref<Key[]>(initial ? [initial] : [])
/** 一次只展開一組：有新展開的組就只留它，否則（點了已展開的組）維持目前這組。
 * antd 的 Menu 是半受控的，點已展開的標題會先在內部收合，所以兩種情況都要給新的陣列，值沒變也一樣 */
function onOpenChange(keys: Key[]): void {
  const added = keys.find(key => !openKeys.value.includes(key))
  openKeys.value = added === undefined ? [...openKeys.value] : [added]
}
const TITLE = '.ant-menu-submenu-title'
/** antd 的群組標題是沒有角色、Tab 走不到的 div，補成可用鍵盤操作的選單項目；ref 執行時標題可能還沒接上，等這輪更新完再找 */
function groupLabelRef(label: unknown): void {
  if (!(label instanceof HTMLElement)) return
  void nextTick(() => {
    const title = label.closest<HTMLElement>(TITLE)
    if (!title) return
    title.tabIndex = 0
    title.setAttribute('role', 'menuitem')
  })
}
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' && event.key !== ' ') return
  if (!(event.target instanceof HTMLElement) || !event.target.matches(TITLE)) return
  event.preventDefault()
  event.target.click()
}
const selectedKeys = computed(() => [props.menu.home, ...props.menu.groups.flatMap(group => group.items)]
  .filter(item => isActiveItem(item, props.pathname))
  .map(item => item.key))
</script>

<template>
  <nav id="shell-nav" :aria-label="labelledby ? undefined : t('commonStr.mainNav')" :aria-labelledby="labelledby" @keydown="onKeydown">
    <Menu :open-keys="openKeys" mode="inline" :selected-keys="selectedKeys" trigger-sub-menu-action="click" @open-change="onOpenChange">
      <MenuItem :key="menu.home.key">
        <template #icon><component :is="menuIcon(menu.home.icon)" aria-hidden="true" /></template>
        <a :href="menu.home.path" :target="menu.home.target ?? undefined" :rel="menu.home.target === '_blank' ? 'noopener noreferrer' : undefined" :aria-current="selectedKeys.includes(menu.home.key) ? 'page' : undefined">{{ t(menu.home.labelKey) }}</a>
      </MenuItem>
      <SubMenu v-for="group in menu.groups" :key="group.key">
        <template #title>
          <span :ref="groupLabelRef" class="shell-group-title"><component :is="groupIcon(group.icon)" class="shell-group-icon" aria-hidden="true" /><span class="shell-group-label">{{ groupTitle(group, t) }}</span></span>
        </template>
        <MenuItem v-for="item in group.items" :key="item.key">
          <template #icon><component :is="menuIcon(item.icon)" aria-hidden="true" /></template>
          <a :href="item.path" :target="item.target ?? undefined" :rel="item.target === '_blank' ? 'noopener noreferrer' : undefined" :aria-current="selectedKeys.includes(item.key) ? 'page' : undefined">{{ t(item.labelKey) }}</a>
        </MenuItem>
      </SubMenu>
    </Menu>
  </nav>
</template>

<style scoped>
.shell-group-title { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; }
.shell-group-icon { font-size: 16px; }
.shell-group-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 選中項：暖灰底、墨字、陶土橘圖示與左側線。線用 inset 陰影，不佔寬度、不推開文字 */
#shell-nav :deep(.ant-menu-item-selected) { background-color: #F0EEE6; color: #141413; box-shadow: inset 3px 0 0 #C6613F; }
#shell-nav :deep(.ant-menu-item-selected a) { color: #141413; }
#shell-nav :deep(.ant-menu-item-selected .ant-menu-item-icon) { color: #C6613F; }
</style>
