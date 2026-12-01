<script setup lang="ts">
import { computed } from 'vue'
import { Menu, MenuItem, SubMenu } from 'ant-design-vue'
import { t } from '../shared/i18n'
import type { MenuGroup } from './types'

const props = defineProps<{ groups: MenuGroup[]; activePath: string; collapsed: boolean; localType: string }>()
const openKeys = computed(() => props.groups.map(group => group.key))
const selectedKeys = computed(() => props.groups.flatMap(group => group.items)
  .filter(item => { try { return new URL(item.href, window.location.href).pathname === props.activePath } catch { return false } })
  .map(item => item.key))
</script>

<template>
  <nav :aria-label="t('commonStr.mainNav')">
    <Menu mode="inline" :inline-collapsed="collapsed" :selected-keys="selectedKeys" :default-open-keys="openKeys">
      <SubMenu v-for="(group, index) in groups" :key="group.key" :title="index === 0 && localType ? localType : group.label" :force-sub-menu-render="true">
        <MenuItem v-for="item in group.items" :key="item.key">
          <a :href="item.href" :target="item.target" :rel="item.target === '_blank' ? 'noopener noreferrer' : undefined" :aria-current="selectedKeys.includes(item.key) ? 'page' : undefined">{{ item.label }}</a>
        </MenuItem>
      </SubMenu>
    </Menu>
  </nav>
</template>
