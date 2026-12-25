<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from 'ant-design-vue'
import { t } from '../../shared/i18n'
import { LOCATION_FOLD, locationTarget } from './rows'
import type { ServerRow } from './types'

const props = defineProps<{ row: ServerRow; readonly?: boolean }>()
defineEmits<{ editDescr: [locationId: string] }>()
const expanded = ref(false)
const folded = computed(() => !expanded.value && props.row.locationCount > LOCATION_FOLD)
const locations = computed(() => folded.value ? props.row.locations.slice(0, LOCATION_FOLD) : props.row.locations)
</script>

<template>
  <template v-if="row.proxyType === 0">
    <div v-for="loc in locations" :key="loc.id" class="location-item" :data-location-id="loc.id">
      <span class="path">{{ loc.path }}</span>
      <Button v-if="!readonly" type="link" size="small" :data-row-id="row.id" @click="$emit('editDescr', loc.id)">
        {{ loc.descr || t('commonStr.descr') }}
      </Button>
      <span v-else-if="loc.descr" class="descr">{{ loc.descr }}</span>
      <span v-if="loc.type !== 3" class="value">{{ locationTarget(loc) }}</span>
    </div>
    <Button v-if="folded" size="small" data-action="show-all" :data-row-id="row.id" @click="expanded = true">
      {{ t('commonStr.showAll') }}
    </Button>
  </template>
  <span v-else>{{ t('serverStr.server') }}: {{ row.upstreamName ?? '' }}</span>
</template>

<style scoped>
.location-item { overflow-wrap: anywhere; }
.location-item button { white-space: pre-wrap; height: auto; max-width: 100%; text-align: left; }
.path { font-weight: 500; }
.descr { margin-left: 8px; white-space: pre-wrap; }
.value { display: block; }
.location-item + .location-item { margin-top: 6px; }
</style>
