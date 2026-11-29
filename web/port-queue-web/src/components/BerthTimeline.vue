<script setup lang="ts">
// 同一时间比例下分别绘制安排与实际占用；相互重叠的草稿/候选分轨，永不互相遮盖。
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import type { BerthSchedule, BerthRevision } from '../types/berth'
import type { BerthProposal } from '../utils/berthPlanning'
import { useBerthDrag } from '../composables/useBerthDrag'
import PortIcon from './PortIcon.vue'
import { berthDay, berthRange, berthTime, revisionLabel, planTimingNotice } from '../utils/berthPresentation'
import { formatDate } from '../utils/appointmentPresentation'
const props = defineProps<{ schedule: BerthSchedule; selectedId: string; active:boolean; canArrange:boolean }>()
const emit = defineEmits<{ select: [id: string]; propose:[revision:BerthRevision,proposal:BerthProposal] }>()
const scroll = ref<HTMLElement>(), mode = ref<'chart'|'list'>('chart')
const scrollLeft = ref(0)
const drag=useBerthDrag(scroll,()=>props.schedule,()=>props.active&&props.canArrange,(revision,proposal)=>emit('propose',revision,proposal))
const {preview}=drag
const start = computed(() => Date.parse(props.schedule.from)), end = computed(() => Date.parse(props.schedule.to))
const hours = computed(() => (end.value-start.value)/3600_000)
const ticks = computed(() => Array.from({length:hours.value},(_,i) => {
  const value = new Date(start.value+i*3600_000).toISOString()
  return {offset:i, text:berthTime(value),day:i % 24 === 0 ? berthDay(value) : ''}
}))
function span(from: string, to: string | null) {
  const left = Math.max(start.value,Date.parse(from)), right = Math.min(end.value,to ? Date.parse(to) : end.value)
  return {left:`${(left-start.value)/3600_000*48}px`,width:`${Math.max(4,(right-left)/3600_000*48)}px`}
}
// 长计划的起点滚出视口后，船名仍跟随可见部分，时间条本身的位置和长度不变。
function captionStyle(revision: BerthRevision) {
  const left = Math.max(start.value, Date.parse(revision.plannedBerthingAt))
  const right = Math.min(end.value, Date.parse(revision.plannedUnberthingAt))
  const width = Math.max(4, (right-left)/3600_000*48)
  const offset = Math.min(Math.max(0, scrollLeft.value-(left-start.value)/3600_000*48), Math.max(0,width-160))
  return { transform:`translateX(${offset}px)`, maxWidth:`calc(100% - ${offset}px)` }
}
// 短时段的标签外置，分轨时连同标签宽度一起避让；色带仍严格按实际时长绘制。
const labelWidth = 270
function geometry(revision: BerthRevision) {
  const left = Math.max(0,(Date.parse(revision.plannedBerthingAt)-start.value)/3600_000*48)
  const right = Math.min(hours.value*48,(Date.parse(revision.plannedUnberthingAt)-start.value)/3600_000*48)
  const compact = right-left < labelWidth
  const labelLeft = Math.max(0,Math.min(left,hours.value*48-labelWidth))
  return {left,right,compact,labelLeft}
}
function shortCaptionStyle(revision:BerthRevision) {
  const {left,right,labelLeft} = geometry(revision)
  const visibleLeft = Math.min(hours.value*48-labelWidth, Math.max(labelLeft,Math.min(scrollLeft.value,right-4)))
  return {left:`${Math.max(0,visibleLeft)-left}px`,width:`${labelWidth}px`}
}
const rows = computed(() => props.schedule.resources.map(resource => {
  const trackEnds: number[] = []
  const plans = props.schedule.revisions.filter(r => r.berthId === resource.berthId).sort((a,b) => Date.parse(a.plannedBerthingAt)-Date.parse(b.plannedBerthingAt)).map(revision => {
    const g=geometry(revision), footprintStart=g.compact?g.labelLeft:g.left
    let track = trackEnds.findIndex(t => t+8 <= footprintStart)
    if (track < 0) track = trackEnds.length
    trackEnds[track] = g.compact?Math.min(hours.value*48,g.right+labelWidth):g.right
    return {revision,track,compact:g.compact}
  })
  const occupancies = props.schedule.occupancies.filter(o => o.berthId === resource.berthId)
  return {resource,plans,occupancies,trackCount:Math.max(1,trackEnds.length)}
}))
// 时钟线随当前时刻移动；它不意味着重新读取排期，也不会推进计划状态。
const now=ref(Date.now())
const nowOffset = computed(() => (now.value-start.value)/3600_000*48)
let clock:ReturnType<typeof setInterval>|undefined
function syncClock(){clearInterval(clock);if(props.active&&!document.hidden){now.value=Date.now();clock=setInterval(()=>{now.value=Date.now()},15_000)}}
watch(()=>props.active,()=>{drag.cancel();syncClock()},{immediate:true})
watch(()=>props.schedule,()=>drag.cancel())
document.addEventListener('visibilitychange',syncClock)
onScopeDispose(()=>{clearInterval(clock);document.removeEventListener('visibilitychange',syncClock)})
async function current() { await nextTick(); if (scroll.value) scroll.value.scrollLeft = Math.max(0,nowOffset.value-110) }
watch(() => props.schedule.from, current, {immediate:true})
defineExpose({ current, interacting:drag.interacting })
</script>
<template>
  <section class="bp-schedule glass-panel" aria-label="泊位资源排期">
    <header class="bp-panel-toolbar"><h3>资源时间轴</h3><div class="bp-segment" role="group" aria-label="排期视图"><button :aria-pressed="mode === 'chart'" @click="mode = 'chart'">时间轴</button><button :aria-pressed="mode === 'list'" @click="mode = 'list'">明细</button></div></header>
    <div class="bp-legend"><span><i class="confirmed"></i>已确认</span><span><i class="executing"></i>执行中</span><span><i class="candidate"></i>待确认</span><span><i class="completed"></i>已完成</span><span class="bp-zone">北京时间</span></div>
    <div v-show="mode === 'chart'" ref="scroll" class="bp-axis-scroll" tabindex="0" aria-label="泊位时间轴，可横向滚动" @scroll.passive="scrollLeft = scroll?.scrollLeft ?? 0">
      <div class="bp-axis" :style="{width:`${142+hours*48}px`}">
        <div class="bp-ruler"><div class="bp-corner">泊位 / 时间</div><div class="bp-ticks"><span v-for="tick in ticks" :key="tick.offset" :class="{midnight:tick.day}" :style="{left:`${tick.offset*48}px`}"><small v-if="tick.day">{{ tick.day }}</small>{{ tick.text }}</span><time v-if="nowOffset >= 0 && nowOffset < hours*48" class="bp-now-label" :style="{left:`${nowOffset}px`}">当前 {{ berthTime(new Date(now).toISOString()) }}</time></div></div>
        <div v-for="row in rows" :key="row.resource.berthId" class="bp-resource-row" :style="{minHeight:`max(var(--bp-row-min),calc(${row.trackCount} * var(--bp-track-height) + ${row.occupancies.length*27+22}px))`}">
          <div class="bp-resource-label"><strong :title="row.resource.code">{{ row.resource.name }}</strong><small>{{ row.resource.lengthM }} m · 吃水 {{ row.resource.maxDraftM }} m</small><small v-if="row.resource.statusCode !== 'AVAILABLE'">{{ row.resource.statusCode === 'MAINTENANCE' ? '维护中' : '已停用' }}</small></div>
          <div class="bp-lane" :data-berth-id="row.resource.berthId">
            <span v-if="nowOffset >= 0 && nowOffset < hours*48" class="bp-now" :style="{left:`${nowOffset}px`}"></span>
            <button v-for="{revision:r,track,compact} in row.plans" :key="r.revisionId" class="bp-plan-bar" :class="{compact,candidate:!r.confirmedAt,movable:drag.movable(r),origin:preview?.revision.revisionId===r.revisionId}" :data-status="r.planStatusCode" :data-revision-id="r.revisionId" :style="{...span(r.plannedBerthingAt,r.plannedUnberthingAt),top:`calc(12px + ${track} * var(--bp-track-height))`}" :aria-pressed="selectedId === r.appointmentId" :aria-label="`${r.shipName}，${revisionLabel(r)}，版本${r.versionNo}，${formatDate(r.plannedBerthingAt)}至${formatDate(r.plannedUnberthingAt)}${planTimingNotice(r,now)?'，'+planTimingNotice(r,now):''}`" :title="`${r.shipName} · ${formatDate(r.plannedBerthingAt)} → ${formatDate(r.plannedUnberthingAt)}${planTimingNotice(r,now)?' · '+planTimingNotice(r,now):''}${drag.movable(r)?' · 拖动调整，松手后确认':''}`" @pointerdown="drag.start($event,r)" @pointermove="drag.move" @pointerup="drag.end" @pointercancel="drag.cancel" @lostpointercapture="drag.cancel" @click="drag.click($event,()=>emit('select',r.appointmentId))">
              <span class="bp-plan-caption" :style="compact ? shortCaptionStyle(r) : captionStyle(r)"><strong><span v-if="drag.movable(r)" class="bp-drag-handle" aria-hidden="true">⠿</span><PortIcon name="ship" :size="18"/>{{ r.shipName }}<PortIcon v-if="planTimingNotice(r,now)" name="clock" :size="14" class="bp-time-alert"/></strong><span>{{ berthRange(r.plannedBerthingAt,r.plannedUnberthingAt) }} · {{ revisionLabel(r) }}</span></span>
            </button>
            <div v-if="preview?.berthId===row.resource.berthId" class="bp-drop-preview" :class="{invalid:!preview.valid}" :style="{...span(preview.plannedBerthingAt,preview.plannedUnberthingAt),top:'12px'}"><strong><PortIcon name="ship" :size="18"/>{{ preview.revision.shipName }}</strong><span>{{ berthRange(preview.plannedBerthingAt,preview.plannedUnberthingAt) }}</span></div>
            <div v-for="(o,index) in row.occupancies" :key="o.executedRevisionId" class="bp-occupancy" :class="{open:!o.actualUnberthingAt}" :style="{...span(o.actualBerthingAt,o.actualUnberthingAt),top:`calc(${15+index*27}px + ${row.trackCount} * var(--bp-track-height))`}"><button :title="`${o.shipName} · ${formatDate(o.actualBerthingAt)} → ${o.actualUnberthingAt ? formatDate(o.actualUnberthingAt) : '未离泊'}`" @click="emit('select',o.appointmentId)">{{ o.shipName }} · {{ o.actualUnberthingAt ? '实际占用' : '未离泊' }}</button></div>
            <span v-if="!row.plans.length && !row.occupancies.length" class="bp-no-arrangement">该时段暂无安排</span>
          </div>
        </div>
        <p v-if="!rows.length" class="bp-empty">暂无泊位资料</p>
      </div>
    </div>
    <div v-show="mode === 'list'" class="bp-schedule-list">
      <section v-for="row in rows" :key="row.resource.berthId"><h4>{{ row.resource.name }}</h4><button v-for="{revision:r} in row.plans" :key="r.revisionId" :aria-pressed="selectedId === r.appointmentId" @click="emit('select',r.appointmentId)"><strong>{{ r.shipName }}</strong><span>{{ formatDate(r.plannedBerthingAt) }} → {{ formatDate(r.plannedUnberthingAt) }}</span><span>{{ revisionLabel(r) }} · V{{ r.versionNo }}</span></button><button v-for="o in row.occupancies" :key="o.executedRevisionId" @click="emit('select',o.appointmentId)">{{ o.shipName }} · 实际 {{ formatDate(o.actualBerthingAt) }} → {{ o.actualUnberthingAt ? formatDate(o.actualUnberthingAt) : '未离泊' }}</button><p v-if="!row.plans.length && !row.occupancies.length">该时段暂无安排</p></section>
    </div>
    <footer class="bp-axis-footer"><span aria-live="polite">{{ preview ? (preview.issue || (preview.valid ? '松手查看调整 · Esc 取消' : '请选择开放泊位内的落点')) : `${rows.length} 个泊位 · ${hours} 小时` }}</span><button class="bp-quiet" @click="current">定位当前时刻 <PortIcon name="clock" :size="16"/></button></footer>
  </section>
</template>
