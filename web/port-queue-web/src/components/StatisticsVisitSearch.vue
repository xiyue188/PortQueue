<script setup lang="ts">
// 按船名或到访号独立定位一次到访，不要求先命中某一图表样本。
import { computed, nextTick, ref, watch } from 'vue'
import type { StatisticsReport, StatisticsSample } from '../types/statistics'
import PortIcon from './PortIcon.vue'

const props = defineProps<{ report: StatisticsReport; active: boolean }>()
const emit = defineEmits<{ select: [sample: StatisticsSample] }>()
const text = ref(''), index = ref(0), focused = ref(false)
const results = ref<HTMLElement>()
// 一次到访可贡献多段等待、一次偏差和一次占用。按到访去重，不能按船名合并不同航次。
const visits = computed(() => {
  const r = props.report, byCall = new Map<string, StatisticsSample>()
  for (const group of [r.deviations, r.occupancies, r.completedVisits, r.completedStays, r.currentStays]) {
    for (const sample of group) if (!byCall.has(sample.portCallId)) byCall.set(sample.portCallId, sample)
  }
  return [...byCall.values()].sort((a,b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
})
const matches = computed(() => {
  const term = text.value.trim().toLowerCase()
  return term ? visits.value.filter(v => v.shipName.toLowerCase().includes(term) || v.callNo.toLowerCase().includes(term)) : []
})
const open = computed(() => props.active && focused.value && !!text.value.trim())
function clear() { text.value = ''; index.value = 0 }
function choose(sample: StatisticsSample) { clear(); emit('select',sample) }
function key(event: KeyboardEvent) {
  if (event.isComposing || !open.value) return
  if (event.key === 'Escape') { event.preventDefault(); clear(); return }
  const current = matches.value[index.value]
  if (!current) return
  if (event.key === 'Enter') { event.preventDefault(); choose(current); return }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  index.value = (index.value + (event.key === 'ArrowDown' ? 1 : -1) + matches.value.length) % matches.value.length
  void nextTick(() => results.value?.children[index.value]?.scrollIntoView({block:'nearest'}))
}
watch(matches, () => { index.value = 0; if (results.value) results.value.scrollTop = 0 })
watch(() => props.active, active => { if (!active) clear() })
</script>
<template>
  <div class="stats-find">
    <PortIcon name="search" :size="16"/>
    <input v-model="text" type="search" role="combobox" aria-label="查找统计到访" placeholder="查船名或到访号" autocomplete="off" maxlength="100"
      aria-autocomplete="list" aria-controls="stats-visit-list" :aria-expanded="open"
      :aria-activedescendant="open && matches[index] ? `stats-match-${index}` : undefined"
      @focus="focused=true" @blur="focused=false" @keydown="key" />
    <div v-if="open" class="stats-find-menu">
      <div role="status">{{ matches.length ? `当前查询 · ${matches.length} 次到访` : '当前查询范围没有匹配的到访' }}</div>
      <div ref="results" id="stats-visit-list" role="listbox" aria-label="匹配的到访">
        <div v-for="(s,i) in matches" :id="`stats-match-${i}`" :key="s.portCallId" role="option" :aria-selected="index===i"
          @mousedown.prevent @click="choose(s)"><strong>{{s.shipName}}</strong> <span>{{s.callNo}}</span></div>
      </div>
    </div>
  </div>
</template>
<style scoped>
.stats-find{position:relative;display:flex;align-items:center;gap:7px;background:#f6fbff;border:1px solid #aacce3;border-radius:7px;padding:0 9px;color:#366785}
.stats-find:focus-within{border-color:#187bc5;box-shadow:0 0 0 2px #0872dc20}
input{border:0;background:none;color:#153a56;outline:none;padding:5px 0;font-size:13px;width:185px}
.stats-find-menu{position:absolute;right:0;bottom:calc(100% + 5px);min-width:305px;padding:6px;border-radius:8px;border:1px solid #adcfdf;background:#f5fbff;box-shadow:0 5px 20px #18477326;color:#153a56;font-size:13px;white-space:nowrap}
[role=status]{font-size:12px;color:#426985;padding:5px 9px}
[role=listbox]{overflow:auto;max-height:202px}
[role=option]{cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:9px;border-radius:5px;font-variant-numeric:tabular-nums}
[role=option]:hover,[aria-selected=true]{background:#d9edff;color:#0757ad}
</style>
