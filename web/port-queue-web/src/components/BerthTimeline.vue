<script setup lang="ts">
// 同一时间比例下分别绘制安排与实际占用；相互重叠的草稿/候选分轨，永不互相遮盖。
import { computed, nextTick, onScopeDispose, onMounted, ref, watch } from 'vue'
import type { BerthSchedule, BerthRevision } from '../types/berth'
import type { BerthProposal } from '../utils/berthPlanning'
import { useBerthDrag } from '../composables/useBerthDrag'
import PortIcon from './PortIcon.vue'
import { berthDay, berthRange, berthTime, revisionLabel, planTimingNotice, localMinute } from '../utils/berthPresentation'
import { formatDate } from '../utils/appointmentPresentation'
const props = defineProps<{ schedule: BerthSchedule; selectedId: string; active:boolean; canArrange:boolean }>()
const emit = defineEmits<{ select: [id: string]; propose:[revision:BerthRevision,proposal:BerthProposal]; current:[] }>()
const scroll = ref<HTMLElement>(), mode = ref<'chart'|'list'>('chart')
const scrollLeft = ref(0), scale = ref(-1), viewportHeight = ref(360), viewportWidth = ref(700)
const trackPages = ref<Record<string,number>>({})
const selectedRevisionId = ref(''), chooser = ref<HTMLDialogElement>(), chooserBerthId = ref('')
let chooserTrigger: HTMLElement | null = null
const drag=useBerthDrag(scroll,()=>props.schedule,()=>props.active&&props.canArrange,(revision,proposal)=>emit('propose',revision,proposal),()=>hourWidth.value)
const {preview}=drag
const start = computed(() => Date.parse(props.schedule.from)), queryEnd = computed(() => Date.parse(props.schedule.to))
// 只延展查询内已有计划的末端，不把次日空白解释为可用窗口。
const end = computed(()=>{
  if(scale.value!==-1)return queryEnd.value
  const latest=props.schedule.revisions.reduce((last,r)=>Math.max(last,Date.parse(r.plannedUnberthingAt)),queryEnd.value)
  return queryEnd.value+Math.min(6,Math.ceil((latest-queryEnd.value)/3600_000))*3600_000
})
const continuation = computed(()=>(end.value-queryEnd.value)/3600_000)
const hours = computed(() => (end.value-start.value)/3600_000)
// 聚焦排期密集的班次，保留整日可滚动坐标，不单独拉长短条。
const shift = computed(()=>{
  let first = end.value, last = start.value
  for (const r of props.schedule.revisions) {
    first = Math.min(first,Date.parse(r.plannedBerthingAt))
    last = Math.max(last,Date.parse(r.plannedUnberthingAt))
  }
  return {first:Math.max(start.value,first),last:Math.min(end.value,last)}
})
const hourWidth = computed(()=>{
  const available=viewportWidth.value-142
  if(scale.value>=0)return scale.value || Math.max(1,available/hours.value)
  const duration=(shift.value.last-shift.value.first)/3600_000
  return duration>0 ? Math.min(84,Math.max(48,Math.floor(available/(duration+.35)))) : 48
})
watch(hourWidth,()=>drag.cancel())
const tickStep = computed(()=>hourWidth.value<28?4:hourWidth.value<44?2:1)
const ticks = computed(() => Array.from({length:Math.ceil(hours.value/tickStep.value)},(_,index) => {
  const i=index*tickStep.value
  const value = new Date(start.value+i*3600_000).toISOString()
  return {offset:i, text:berthTime(value),day:i % 24 === 0 ? berthDay(value) : ''}
}))
function span(from: string, to: string | null) {
  const left = Math.max(start.value,Date.parse(from)), right = Math.min(end.value,to ? Date.parse(to) : queryEnd.value)
  return {left:`${(left-start.value)/3600_000*hourWidth.value}px`,width:`${Math.max(4,(right-left)/3600_000*hourWidth.value)}px`}
}
function dayOffset(r:BerthRevision){
  const date=(value:string)=>Date.parse(localMinute(value).slice(0,10))
  return (date(r.plannedUnberthingAt)-date(r.plannedBerthingAt))/86400000
}
// 长计划的起点滚出视口后，船名仍跟随可见部分，时间条本身的位置和长度不变。
function captionStyle(revision: BerthRevision) {
  const left = Math.max(start.value, Date.parse(revision.plannedBerthingAt))
  const right = Math.min(end.value, Date.parse(revision.plannedUnberthingAt))
  const width = Math.max(4, (right-left)/3600_000*hourWidth.value)
  const offset = Math.min(Math.max(0, scrollLeft.value-(left-start.value)/3600_000*hourWidth.value), Math.max(0,width-160))
  return { transform:`translateX(${offset}px)`, maxWidth:`calc(100% - ${offset}px)` }
}
// 只按真实时间区间分轨。可用高度限定同时展示的轨道，超出时明确翻页，不堆高或丢弃计划。
const lanes = computed(() => props.schedule.resources.map(resource => {
  const trackEnds: number[] = []
  const plans = props.schedule.revisions.filter(r => r.berthId === resource.berthId).sort((a,b) => Date.parse(a.plannedBerthingAt)-Date.parse(b.plannedBerthingAt)).map(revision => {
    let track = trackEnds.findIndex(t => t <= Date.parse(revision.plannedBerthingAt))
    if (track < 0) track = trackEnds.length
    trackEnds[track] = Date.parse(revision.plannedUnberthingAt)
    return {revision,track}
  })
  return {resource,plans,tracks:Math.max(1,trackEnds.length),visits:new Set(plans.map(p=>p.revision.appointmentId)).size}
}))
// 每个泊位先分一轨，剩余空间优先给有并排版本的泊位。额外版本仍可由完整清单定位。
const capacities=computed(()=>{
  const sizes=lanes.value.map(()=>1)
  let budget=Math.floor((viewportHeight.value-45-79*sizes.length)/54)
  while(budget>0){
    const before=budget
    for(const [i,row] of lanes.value.entries()){
      if(budget>0 && sizes[i]!<row.tracks){sizes[i]=sizes[i]!+1;budget--}
    }
    if(budget===before)break
  }
  return sizes
})
const rows=computed(()=>lanes.value.map(({resource,plans,tracks,visits},i)=>{
  const capacity=capacities.value[i]!
  const pageCount=Math.ceil(tracks/capacity)
  const page=Math.min(trackPages.value[resource.berthId]??0,pageCount-1)
  const visiblePlans=plans.filter(p=>Math.floor(p.track/capacity)===page)
    .map(p=>({...p,track:p.track%capacity}))
  const occupancies = props.schedule.occupancies.filter(o => o.berthId === resource.berthId)
  return {resource,plans:visiblePlans,allPlans:plans,occupancies,tracks,capacity,visits}
}))
function changeTrack(berthId:string,page:number){drag.cancel();trackPages.value={...trackPages.value,[berthId]:page}}
const chooserRow = computed(()=>rows.value.find(row=>row.resource.berthId===chooserBerthId.value))
function openChooser(berthId:string){drag.cancel();chooserTrigger=document.activeElement as HTMLElement;chooserBerthId.value=berthId;chooser.value?.showModal()}
function closeChooser(){chooser.value?.close();chooserBerthId.value='';chooserTrigger?.focus({preventScroll:true})}
function selectRevision(revision:BerthRevision){selectedRevisionId.value=revision.revisionId;emit('select',revision.appointmentId)}
async function revealRevision(revision:BerthRevision){
  const row=rows.value.find(row=>row.resource.berthId===revision.berthId)
  const plan=row?.allPlans.find(plan=>plan.revision.revisionId===revision.revisionId)
  if(!row||!plan)return
  selectRevision(revision)
  changeTrack(revision.berthId,Math.floor(plan.track/row.capacity))
  closeChooser();mode.value='chart'
  await nextTick()
  if(scroll.value){
    scroll.value.scrollLeft=Math.max(0,(Math.max(start.value,Date.parse(revision.plannedBerthingAt))-start.value)/3600_000*hourWidth.value-24)
    Array.from(scroll.value.querySelectorAll<HTMLButtonElement>('.bp-plan-bar')).find(bar=>bar.dataset.revisionId===revision.revisionId)?.focus({preventScroll:true})
  }
}
watch([()=>props.selectedId,capacities,()=>props.schedule],([id])=>{
  // 显式选择候选版本后，详情读取或窗口缩放不能将其换回当前版本。
  const explicit=props.schedule.revisions.find(revision=>revision.revisionId===selectedRevisionId.value&&revision.appointmentId===id)
  const selected=explicit??props.schedule.revisions.find(revision=>revision.appointmentId===id&&revision.isCurrent)
  selectedRevisionId.value=selected?.revisionId??''
  const row=rows.value.find(row=>row.resource.berthId===selected?.berthId)
  const plan=row?.allPlans.find(p=>p.revision.revisionId===selected?.revisionId)
  if(row&&plan)changeTrack(row.resource.berthId,Math.floor(plan.track/row.capacity))
})
async function zoom(value:number){
  drag.cancel()
  const hour=(scroll.value?.scrollLeft??0)/hourWidth.value
  scale.value=value
  await nextTick()
  if(value===-1)await positionShift()
  else if(scroll.value)scroll.value.scrollLeft=hour*hourWidth.value
}
function moveWindow(direction:number){if(scroll.value)scroll.value.scrollLeft+=direction*Math.max(1,scroll.value.clientWidth-142)*.85}
let sizeObserver:ResizeObserver|undefined
onMounted(()=>{
  if(!scroll.value)return
  sizeObserver=new ResizeObserver(()=>{
    const host=scroll.value
    if(!host?.clientWidth || !host.clientHeight)return
    viewportHeight.value=host.clientHeight
    viewportWidth.value=host.clientWidth
  })
  sizeObserver.observe(scroll.value)
})
onScopeDispose(()=>sizeObserver?.disconnect())
// 时钟线随当前时刻移动；它不意味着重新读取排期，也不会推进计划状态。
const now=ref(Date.now())
const nowOffset = computed(() => (now.value-start.value)/3600_000*hourWidth.value)
let clock:ReturnType<typeof setInterval>|undefined
function syncClock(){clearInterval(clock);if(props.active&&!document.hidden){now.value=Date.now();clock=setInterval(()=>{now.value=Date.now()},15_000)}}
watch(()=>props.active,()=>{drag.cancel();if(!props.active)closeChooser();syncClock()},{immediate:true})
watch(()=>props.schedule,()=>drag.cancel())
document.addEventListener('visibilitychange',syncClock)
onScopeDispose(()=>{clearInterval(clock);document.removeEventListener('visibilitychange',syncClock)})
async function positionCurrent() { now.value=Date.now();await nextTick(); if (scroll.value) scroll.value.scrollLeft = now.value>=start.value&&now.value<end.value ? Math.max(0,nowOffset.value-110) : 0 }
let focusClock=false
async function current() {drag.cancel();focusClock=true;mode.value='chart';await positionCurrent()}
async function positionShift(){
  await nextTick()
  if(!scroll.value)return
  const {first,last}=shift.value
  if(focusClock || scale.value!==-1 || first>=last || (last-first)/3600_000*hourWidth.value>viewportWidth.value-142)return positionCurrent()
  scroll.value.scrollLeft=Math.max(0,(first+last-2*start.value)/7200_000*hourWidth.value-(viewportWidth.value-142)/2)
}
watch([()=>props.schedule.from,()=>props.schedule.to,scale],()=>{focusClock=false})
watch([()=>props.schedule.from,()=>props.schedule.to,viewportWidth],positionShift,{immediate:true})
defineExpose({ current, interacting:computed(()=>drag.interacting.value||!!chooserBerthId.value) })
</script>
<template>
  <section class="bp-schedule glass-panel" aria-label="泊位资源排期">
    <div class="bp-timeline-controls">
    <header class="bp-panel-toolbar"><h3>资源时间轴</h3><div class="bp-segment" role="group" aria-label="排期视图"><button :aria-pressed="mode === 'chart'" @click="mode = 'chart'">时间轴</button><button :aria-pressed="mode === 'list'" @click="mode = 'list'">明细</button></div></header>
    <div class="bp-legend"><span><i class="confirmed"></i>已确认</span><span><i class="executing"></i>执行中</span><span><i class="candidate"></i>待确认</span><span><i class="completed"></i>已完成</span><label class="bp-scale">时间比例 <select aria-label="时间轴比例" :value="scale" @change="zoom(Number(($event.target as HTMLSelectElement).value))"><option :value="-1">自动聚焦</option><option :value="0">整段总览</option><option :value="48">标准</option><option :value="96">精细</option></select></label></div>
    </div>
    <div v-show="mode === 'chart'" ref="scroll" class="bp-axis-scroll" tabindex="0" aria-label="泊位时间轴，可横向滚动" @scroll.passive="scrollLeft = scroll?.scrollLeft ?? 0">
      <div class="bp-axis" :style="{width:`${142+hours*hourWidth}px`,'--bp-hour-width':`${hourWidth}px`,'--bp-continuation':`${continuation*hourWidth}px`}">
        <div class="bp-ruler"><div class="bp-corner">泊位 / 时间</div><div class="bp-ticks"><span v-for="tick in ticks" :key="tick.offset" :class="{midnight:tick.day}" :style="{left:`${tick.offset*hourWidth}px`}"><small v-if="tick.day">{{ tick.day }}</small>{{ tick.text }}</span><time v-if="nowOffset >= 0 && nowOffset < hours*hourWidth" class="bp-now-label" :style="{left:`${nowOffset}px`}">当前 {{ berthTime(new Date(now).toISOString()) }}</time></div></div>
        <div v-for="row in rows" :key="row.resource.berthId" class="bp-resource-row" :style="{flexBasis:`${(row.capacity-1)*54}px`}">
          <div class="bp-resource-label">
            <strong :title="row.resource.code">{{ row.resource.name }}</strong>
            <small v-if="row.resource.statusCode !== 'AVAILABLE'">{{ row.resource.statusCode === 'MAINTENANCE' ? '维护中' : '已停用' }}</small>
            <small v-else>{{ row.resource.lengthM }} m · 吃水 {{ row.resource.maxDraftM }} m</small>
            <button v-if="row.tracks>1" class="bp-overlap-choice" :aria-label="`${row.resource.name}，${row.visits}次到访，${row.allPlans.length}个版本`" @click="openChooser(row.resource.berthId)">{{ row.visits }}次到访 · {{ row.allPlans.length }}版<PortIcon name="arrow" :size="12"/></button>
          </div>
          <div class="bp-lane" :data-berth-id="row.resource.berthId">
            <span v-if="continuation" class="bp-continuation" aria-hidden="true"></span>
            <span v-if="nowOffset >= 0 && nowOffset < hours*hourWidth" class="bp-now" :style="{left:`${nowOffset}px`}"></span>
            <button v-for="{revision:r,track} in row.plans" :key="r.revisionId" class="bp-plan-bar" :class="{candidate:!r.confirmedAt,movable:drag.movable(r),origin:preview?.revision.revisionId===r.revisionId}" :data-status="r.planStatusCode" :data-revision-id="r.revisionId" :style="{...span(r.plannedBerthingAt,r.plannedUnberthingAt),top:`calc(8px + ${track} * 54px)`}" :aria-pressed="selectedRevisionId === r.revisionId" :aria-label="`${r.shipName}，${revisionLabel(r)}，版本${r.versionNo}，${formatDate(r.plannedBerthingAt)}至${formatDate(r.plannedUnberthingAt)}${planTimingNotice(r,now)?'，'+planTimingNotice(r,now):''}`" :title="`${r.shipName} · ${formatDate(r.plannedBerthingAt)} → ${formatDate(r.plannedUnberthingAt)}${planTimingNotice(r,now)?' · '+planTimingNotice(r,now):''}${drag.movable(r)?' · 拖动调整，松手后确认':''}`" @pointerdown="drag.start($event,r)" @pointermove="drag.move" @pointerup="drag.end" @pointercancel="drag.cancel" @lostpointercapture="drag.cancel" @click="drag.click($event,()=>selectRevision(r))">
              <span class="bp-plan-caption" :style="captionStyle(r)">
                <strong><span v-if="drag.movable(r)" class="bp-drag-handle" aria-hidden="true">⠿</span><PortIcon name="ship" :size="17"/><b>{{r.shipName}}</b><PortIcon v-if="planTimingNotice(r,now)" name="clock" :size="14" class="bp-time-alert"/><small>{{revisionLabel(r)}}</small></strong>
                <span>{{berthTime(r.plannedBerthingAt)}}–{{berthTime(r.plannedUnberthingAt)}}<sup v-if="dayOffset(r)">+{{dayOffset(r)}}</sup><em> · {{revisionLabel(r)}}</em></span>
              </span>
            </button>
            <div v-if="preview?.berthId===row.resource.berthId" class="bp-drop-preview" :class="{invalid:!preview.valid}" :style="{...span(preview.plannedBerthingAt,preview.plannedUnberthingAt),top:'12px'}"><strong><PortIcon name="ship" :size="18"/>{{ preview.revision.shipName }}</strong><span>{{ berthRange(preview.plannedBerthingAt,preview.plannedUnberthingAt) }}</span></div>
            <div v-for="o in row.occupancies" :key="o.executedRevisionId" class="bp-occupancy" :class="{open:!o.actualUnberthingAt}" :style="{...span(o.actualBerthingAt,o.actualUnberthingAt),bottom:'3px'}"><button :title="`${o.shipName} · ${formatDate(o.actualBerthingAt)} → ${o.actualUnberthingAt ? formatDate(o.actualUnberthingAt) : '未离泊'}`" @click="emit('select',o.appointmentId)">{{ o.shipName }} · {{ o.actualUnberthingAt ? '实际占用' : '未离泊' }}</button></div>
            <span v-if="!row.plans.length && !row.occupancies.length" class="bp-no-arrangement">该时段暂无安排</span>
          </div>
        </div>
        <p v-if="!rows.length" class="bp-empty">暂无泊位资料</p>
      </div>
    </div>
    <div v-show="mode === 'list'" class="bp-schedule-list">
      <section v-for="row in rows" :key="row.resource.berthId"><h4>{{ row.resource.name }}</h4><button v-for="{revision:r} in row.allPlans" :key="r.revisionId" :aria-pressed="selectedRevisionId === r.revisionId" @click="revealRevision(r)"><strong>{{ r.shipName }}</strong><span>{{ formatDate(r.plannedBerthingAt) }} → {{ formatDate(r.plannedUnberthingAt) }}</span><span>{{ revisionLabel(r) }} · V{{ r.versionNo }}</span></button><button v-for="o in row.occupancies" :key="o.executedRevisionId" @click="emit('select',o.appointmentId)">{{ o.shipName }} · 实际 {{ formatDate(o.actualBerthingAt) }} → {{ o.actualUnberthingAt ? formatDate(o.actualUnberthingAt) : '未离泊' }}</button><p v-if="!row.plans.length && !row.occupancies.length">该时段暂无安排</p></section>
    </div>
    <footer class="bp-axis-footer"><span aria-live="polite">{{ preview ? (preview.issue || (preview.valid ? '松手查看调整 · Esc 取消' : '请选择开放泊位内的落点')) : `${rows.length} 个泊位 · ${hours-continuation} 小时${continuation?' · 斜纹区仅显示跨日延续':''}` }}</span><div class="bp-time-navigation"><button class="bp-quiet" aria-label="上一时段" :disabled="scrollLeft<=0" @click="moveWindow(-1)">‹</button><button class="bp-quiet" @click="emit('current')">当前时刻 <PortIcon name="clock" :size="16"/></button><button class="bp-quiet" aria-label="下一时段" :disabled="scrollLeft>=142+hours*hourWidth-viewportWidth-1" @click="moveWindow(1)">›</button></div></footer>
    <dialog ref="chooser" class="bp-dialog bp-overlap-dialog" aria-labelledby="bp-overlap-title" @cancel.prevent="closeChooser">
      <header><h2 id="bp-overlap-title">{{ chooserRow?.resource.name }} · 排期版本</h2><button class="icon-button" aria-label="关闭排期版本" @click="closeChooser"><PortIcon name="close"/></button></header>
      <div class="bp-overlap-options"><button v-for="{revision:r} in chooserRow?.allPlans" :key="r.revisionId" :data-revision-id="r.revisionId" :aria-pressed="selectedRevisionId===r.revisionId" @click="revealRevision(r)"><strong>{{ r.shipName }} <small>{{r.callNo}}</small></strong><span>{{ revisionLabel(r) }} · V{{ r.versionNo }}</span><time>{{ formatDate(r.plannedBerthingAt) }} → {{ formatDate(r.plannedUnberthingAt) }}</time></button></div>
    </dialog>
  </section>
</template>
