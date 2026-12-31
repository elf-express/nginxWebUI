<script setup lang="ts">
import { ref, watch } from 'vue'
import { Button, Tag, message, type TableColumnsType } from 'ant-design-vue'
import PlainTable from '../../../shared/components/PlainTable.vue'
import { confirmAction } from '../../../shared/confirm'
import { t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { downloadCloudflare, downloadGeoip, fetchGeoipVersions } from '../api'
import { reloadAt } from '../tabs'
import type { GeoipDbInfo } from '../types'

const props = defineProps<{ superAdmin: boolean; infos: GeoipDbInfo[] }>()

const rows = ref<GeoipDbInfo[]>(props.infos)
watch(() => props.infos, (next) => { rows.value = next })
const downloading = ref(false)

const columns: TableColumnsType = [
  { title: t('geoipStr.database'), key: 'displayName', dataIndex: 'displayName' },
  { title: t('geoipStr.buildDate'), key: 'buildDate' },
  { title: t('geoipStr.filePath'), key: 'filePath' },
  { title: t('geoipStr.fileSize'), key: 'fileSize' },
  { title: t('geoipStr.lastModified'), key: 'lastModified' },
  { title: t('geoipStr.updateWay'), key: 'updateWay' },
  { title: t('geoipStr.status'), key: 'status' },
  { title: t('commonStr.operation'), key: 'operation' },
]

const asInfo = (record: unknown) => record as GeoipDbInfo

function askDownload(info: GeoipDbInfo): void {
  const cloudflare = info.cloudflare === true
  // 同舊頁：確認後立即關閉確認框，下載在背景進行
  confirmAction('geoipStr.downloadConfirm', async () => { void runDownload(info) }, [cloudflare ? 'Cloudflare' : info.key])
}

async function runDownload(info: GeoipDbInfo): Promise<void> {
  downloading.value = true
  const hide = message.loading(t('geoipStr.downloading'), 0)
  try {
    await (info.cloudflare === true ? downloadCloudflare() : downloadGeoip(info.key))
    hide()
    message.success(t('geoipStr.downloadSuccess'))
    // 下載成功才整頁重新載入，並固定回到 IP 資料庫分頁；按鈕保持停用直到重新載入
    setTimeout(() => reloadAt('geoip'), 1000)
  } catch (err) {
    hide()
    notifyError(err, 'geoipStr.downloadFail')
    downloading.value = false
  }
}

async function reverify(): Promise<void> {
  const hide = message.loading(t('geoipStr.reverifying'), 0)
  try {
    rows.value = await fetchGeoipVersions()
  } catch (err) {
    notifyError(err)
  } finally {
    hide()
  }
}
</script>

<template>
  <div class="geoip-tab">
    <div style="margin: 10px 0">
      <Button size="small" data-action="reverify" :disabled="downloading" @click="reverify">{{ t('geoipStr.reverifyAll') }}</Button>
    </div>
    <PlainTable :columns="columns" :records="rows" row-key="key">
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'buildDate'">
          <span v-if="asInfo(record).cloudflare === true" style="color: #6E6C66">--</span>
          <span v-else-if="asInfo(record).version" style="color: #52514E">{{ asInfo(record).version }}</span>
          <span v-else style="color: #6E6C66">{{ t('geoipStr.notDownloaded') }}</span>
        </template>
        <template v-else-if="column.key === 'filePath'">
          <span style="color: #6E6C66; font-size: 12px; word-break: break-all">{{ asInfo(record).filePath }}</span>
        </template>
        <template v-else-if="column.key === 'fileSize'">
          <span v-if="asInfo(record).sizeStr">{{ asInfo(record).sizeStr }}</span>
          <span v-else style="color: #6E6C66">--</span>
        </template>
        <template v-else-if="column.key === 'lastModified'">
          <span v-if="asInfo(record).lastModifiedStr" style="color: #52514E">{{ asInfo(record).lastModifiedStr }}</span>
          <span v-else style="color: #6E6C66">--</span>
        </template>
        <template v-else-if="column.key === 'updateWay'">
          <span style="color: #52514E">{{ t('geoipStr.scheduleValue').replace('{time}', asInfo(record).scheduleTime) }}</span>
        </template>
        <template v-else-if="column.key === 'status'">
          <Tag v-if="!asInfo(record).exists" class="geoip-status">{{ t('geoipStr.notDownloaded') }}</Tag>
          <template v-else-if="asInfo(record).status === 'warn'">
            <Tag class="geoip-status" color="orange">{{ t('geoipStr.statusWarn') }}</Tag>
            <div style="color: #8A6516; font-size: 12px; margin-top: 4px">
              <div v-for="(reason, i) in asInfo(record).statusReasons ?? []" :key="i" class="geoip-reason">· {{ reason }}</div>
            </div>
          </template>
          <Tag v-else class="geoip-status" color="green">{{ t('geoipStr.statusOk') }}</Tag>
        </template>
        <template v-else-if="column.key === 'operation'">
          <Button
            v-if="superAdmin"
            size="small"
            data-action="download"
            :disabled="downloading"
            @click="askDownload(asInfo(record))"
          >{{ t('geoipStr.download') }}</Button>
        </template>
      </template>
    </PlainTable>
  </div>
</template>
