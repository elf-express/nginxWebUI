<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Alert, Button, Checkbox, Collapse, CollapsePanel, Input, Radio, RadioGroup, Tag, message } from 'ant-design-vue'
import { getLang, t } from '../../../shared/i18n'
import { notifyError } from '../../../shared/notify'
import { fetchCountries, fetchGeoRule, hasGeoIp2, saveGeoRule } from '../api'
import { countryLabeler, filterContinents, parseCodes } from '../geo'
import type { Continent, GeoRule } from '../types'

defineProps<{ superAdmin: boolean }>()

/** null＝hasGeoIp2 還沒回來；請求失敗視同有模組（照常顯示表單） */
const geoip2 = ref<boolean | null>(null)
const continents = ref<Continent[]>([])
const loadError = ref(false)

const ruleId = ref('')
const mode = ref<'0' | '1'>('0')
const selected = ref<string[]>([])
const keyword = ref('')
const activeKeys = ref<string[]>([])
const submitting = ref(false)

const labelOf = countryLabeler(getLang())
const shown = computed(() => filterContinents(continents.value, labelOf, keyword.value))
const accordion = computed(() => keyword.value.trim() === '')

function applyRule(rule: GeoRule | null): void {
  ruleId.value = rule?.id ?? ''
  mode.value = rule && String(rule.mode) === '1' ? '1' : '0'
  selected.value = parseCodes(rule?.countries)
}

async function load(): Promise<void> {
  loadError.value = false
  geoip2.value = null
  hasGeoIp2().then((has) => { geoip2.value = has }, () => { geoip2.value = true })
  const [list, rule] = await Promise.allSettled([fetchCountries(), fetchGeoRule()])
  if (list.status === 'rejected' || list.value === null || rule.status === 'rejected') {
    loadError.value = true
    return
  }
  continents.value = list.value
  applyRule(rule.value)
}

// 有關鍵字時展開所有有結果的大洲；清空後全部收合
watch(keyword, (value) => {
  activeKeys.value = value.trim() === '' ? [] : shown.value.map((c) => c.key)
})

// 手風琴模式下 Collapse 回傳單一 key（或 undefined），一律正規化成陣列
function onActiveChange(value: string | number | (string | number)[] | undefined): void {
  if (value === undefined) activeKeys.value = []
  else activeKeys.value = (Array.isArray(value) ? value : [value]).map(String)
}

// 勾選框只在未選時勾得起來，加到最後即保留加入順序
function toggle(code: string, checked: boolean): void {
  selected.value = checked ? [...selected.value, code] : selected.value.filter((c) => c !== code)
}

/** 加入整個大洲（以完整清單為準，不受搜尋篩選影響），不重複 */
function selectAll(key: string): void {
  const next = [...selected.value]
  for (const c of continents.value.find((item) => item.key === key)!.countries) {
    if (!next.includes(c.code)) next.push(c.code)
  }
  selected.value = next
}

async function submit(): Promise<void> {
  submitting.value = true
  try {
    await saveGeoRule({ id: ruleId.value, mode: mode.value, countries: selected.value.join(',') })
  } catch (err) {
    notifyError(err)
    submitting.value = false
    return
  }
  message.success(t('geoStr.saved'))
  try {
    applyRule(await fetchGeoRule())
  } catch {
    // 同舊頁 geo.js：已存檔成功，重讀 detail 失敗時不再跳第二個提示，保留目前畫面
  } finally {
    submitting.value = false
  }
}

function clearAll(): void {
  selected.value = []
}

onMounted(load)
</script>

<template>
  <div class="geo-tab" style="padding-top: 10px">
    <Alert v-if="geoip2 === false" type="error" :message="t('geoStr.noGeoip')" />
    <template v-else-if="geoip2 !== null">
      <Alert v-if="loadError" type="error" show-icon :message="t('commonStr.errorInfo')">
        <template #action>
          <Button size="small" data-action="geo-reload" @click="load">{{ t('spaStr.reload') }}</Button>
        </template>
      </Alert>
      <div v-else class="geo-form" style="display: flex; flex-direction: column; gap: 12px">
        <div>
          <span style="margin-right: 12px">{{ t('geoStr.mode') }}</span>
          <RadioGroup v-model:value="mode" :disabled="!superAdmin">
            <Radio value="0">{{ t('geoStr.allow') }}</Radio>
            <Radio value="1">{{ t('geoStr.deny') }}</Radio>
          </RadioGroup>
        </div>
        <Input id="geo-search" v-model:value="keyword" :placeholder="`${t('geoStr.search')}...`" autocomplete="off" />
        <Collapse :accordion="accordion" :active-key="activeKeys" @update:active-key="onActiveChange">
          <CollapsePanel v-for="continent in shown" :key="continent.key" :header="t(`geoStr.${continent.key}`)">
            <template v-if="superAdmin" #extra>
              <Button size="small" data-action="select-all" @click.stop="selectAll(continent.key)">{{ t('geoStr.selectAll') }}</Button>
            </template>
            <div style="display: flex; flex-wrap: wrap; gap: 8px">
              <Checkbox
                v-for="c in continent.countries"
                :key="c.code"
                class="geo-country"
                style="width: 170px; margin-inline-start: 0"
                :value="c.code"
                :checked="selected.includes(c.code)"
                :disabled="!superAdmin"
                @update:checked="(checked: boolean) => toggle(c.code, checked)"
              >{{ labelOf(c) }}</Checkbox>
            </div>
          </CollapsePanel>
        </Collapse>
        <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px">
          <span style="margin-right: 6px">{{ t('geoStr.selected') }}</span>
          <span class="geo-selected-box" style="display: inline-flex; flex-wrap: wrap; gap: 6px">
            <span v-if="!selected.length" style="color: #6E6C66">--</span>
            <template v-else-if="superAdmin">
              <Button v-for="code in selected" :key="code" size="small" class="geo-selected" @click="toggle(code, false)">{{ `${code} ×` }}</Button>
            </template>
            <template v-else>
              <Tag v-for="code in selected" :key="code" color="blue">{{ code }}</Tag>
            </template>
          </span>
        </div>
        <div v-if="superAdmin" style="text-align: center">
          <Button type="primary" data-action="geo-submit" :disabled="submitting" @click="submit">{{ t('commonStr.submit') }}</Button>
          <Button danger data-action="geo-clear" style="margin-left: 8px" @click="clearAll">{{ t('geoStr.clearAll') }}</Button>
        </div>
      </div>
    </template>
  </div>
</template>
