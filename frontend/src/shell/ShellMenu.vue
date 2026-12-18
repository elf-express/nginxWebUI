<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { Menu, MenuDivider, MenuItem, SubMenu } from 'ant-design-vue'
import type { ShellMenuGroup } from '../shared/shellBootstrap'
import { t } from './i18n'
import { groupTitle, isActiveItem } from './menu'
import { groupIcon, menuIcon } from './menuIcons'

const props = defineProps<{ groups: ShellMenuGroup[]; nodeLabel: string; pathname: string; labelledby?: string }>()
const openKeys = ref(props.groups.map(group => group.key))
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
const selectedKeys = computed(() => props.groups.flatMap(group => group.items)
  .filter(item => isActiveItem(item, props.pathname))
  .map(item => item.key))
</script>

<template>
  <nav id="shell-nav" :aria-label="labelledby ? undefined : t('commonStr.mainNav')" :aria-labelledby="labelledby" @keydown="onKeydown">
    <Menu v-model:open-keys="openKeys" mode="inline" :selected-keys="selectedKeys" trigger-sub-menu-action="click">
      <SubMenu v-for="group in groups" :key="group.key">
        <template #title>
          <span :ref="groupLabelRef" class="shell-group-title"><component :is="groupIcon(group.icon)" class="shell-group-icon" aria-hidden="true" /><span class="shell-group-label">{{ groupTitle(group, nodeLabel, t) }}</span></span>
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
.shell-group-title { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; }
.shell-group-icon { font-size: 16px; }
.shell-group-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
