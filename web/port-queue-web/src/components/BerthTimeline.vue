<script setup lang="ts">
// 同一时间比例下分别绘制安排与实际占用；相互重叠的草稿/候选分轨，永不互相遮盖。
import { computed, nextTick, onScopeDispose, onMounted, ref, watch } from 'vue'
import type { BerthSchedule, BerthRevision } from '../types/berth'
import type { BerthProposal } from '../utils/berthPlanning'
import { useBerthDrag } from '../composables/useBerthDrag'
import PortIcon from './PortIcon.vue'
import { berthDay, berthRange, berthTime, revisionLabel, planTimingNotice } from '../utils/berthPresentation'
import { formatDate } from '../utils/appointmentPresentation'
const props = defineProps<{ schedule: BerthSchedule; selectedId: string; active:boolean; canArrange:boolean }>()
const emit = defineEmits<{ select: [id: string]; propose:[revision:BerthRevision,proposal:BerthProposal]; current:[] }>()
const scroll = ref<HTMLElement>(), mode = ref<'chart'|'list'>('chart')
const scrollLeft = ref(0), scale = ref(48), viewportHeight = ref(360), viewportWidth = ref(700)
const trackPages = ref<Record<string,number>>({})
const selectedRevisionId = ref(''), chooser = ref<HTMLDialogElement>(), chooserBerthId = ref('')
let chooserTrigger: HTMLElement | null = null
const drag=useBerthDrag(scroll,()=>props.schedule,()=>props.active&&props.canArrange,(revision,proposal)=>emit('propose',revision,proposal),()=>hourWidth.value)
const {preview}=drag
const start = computed(() => Date.parse(props.schedule.from)), end = computed(() => Date.parse(props.schedule.to))
const hours = computed(() => (end.value-start.value)/3600_000)
// 默认用于浏览；整段总览按可见宽度适配，精细模式只在需要调整时启用。
const hourWidth = computed(()=>scale.value || Math.max(1,(viewportWidth.value-142)/hours.value))
watch(hourWidth,()=>drag.cancel())
const tickStep = computed(()=>hourWidth.value<28?4:hourWidth.value<44?2:1)
const ticks = computed(() => Array.from({length:Math.ceil(hours.value/tickStep.value)},(_,index) => {
  const i=index*tickStep.value
  const value = new Date(start.value+i*3600_000).toISOString()
  return {offset:i, text:berthTime(value),day:i % 24 === 0 ? berthDay(value) : ''}
}))
function span(from: string, to: string | null) {
  const left = Math.max(start.value,Date.parse(from)), right = Math.min(end.value,to ? Date.parse(to) : end.value)
  return {left:`${(left-start.value)/3600_000*hourWidth.value}px`,width:`${Math.max(4,(right-left)/3600_000*hourWidth.value)}px`}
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
const tracksPerPage = computed(()=>Math.max(1,Math.floor(((viewportHeight.value-45)/Math.max(1,props.schedule.resources.length)-28)/54)))
const rows = computed(() => props.schedule.resources.map(resource => {
  const trackEnds: number[] = []
  const plans = props.schedule.revisions.filter(r => r.berthId === resource.berthId).sort((a,b) => Date.parse(a.plannedBerthingAt)-Date.parse(b.plannedBerthingAt)).map(revision => {
    let track = trackEnds.findIndex(t => t <= Date.parse(revision.plannedBerthingAt))
    if (track < 0) track = trackEnds.length
    trackEnds[track] = Date.parse(revision.plannedUnberthingAt)
    return {revision,track}
  })
  const pageCount=Math.max(1,Math.ceil(trackEnds.length/tracksPerPage.value))
  const page=Math.min(trackPages.value[resource.berthId]??0,pageCount-1)
  const visiblePlans=plans.filter(p=>Math.floor(p.track/tracksPerPage.value)===page)
    .map(p=>({...p,track:p.track%tracksPerPage.value}))
  const occupancies = props.schedule.occupancies.filter(o => o.berthId === resource.berthId)
  return {resource,plans:visiblePlans,allPlans:plans,occupancies,page,pageCount}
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
  changeTrack(revision.berthId,Math.floor(plan.track/tracksPerPage.value))
  closeChooser();mode.value='chart'
  await nextTick()
  if(scroll.value){
    scroll.value.scrollLeft=Math.max(0,(Math.max(start.value,Date.parse(revision.plannedBerthingAt))-start.value)/3600_000*hourWidth.value-24)
    Array.from(scroll.value.querySelectorAll<HTMLButtonElement>('.bp-plan-bar')).find(bar=>bar.dataset.revisionId===revision.revisionId)?.focus({preventScroll:true})
  }
}
watch([()=>props.selectedId,tracksPerPage,()=>props.schedule],([id])=>{
  // 显式选择候选版本后，详情读取或窗口缩放不能将其换回当前版本。
  const explicit=props.schedule.revisions.find(revision=>revision.revisionId===selectedRevisionId.value&&revision.appointmentId===id)
  const selected=explicit??props.schedule.revisions.find(revision=>revision.appointmentId===id&&revision.isCurrent)
  selectedRevisionId.value=selected?.revisionId??''
  const row=rows.value.find(row=>row.resource.berthId===selected?.berthId)
  const plan=row?.allPlans.find(p=>p.revision.revisionId===selected?.revisionId)
  if(row&&plan)changeTrack(row.resource.berthId,Math.floor(plan.track/tracksPerPage.value))
})
async function zoom(value:number){
  drag.cancel()
  const hour=(scroll.value?.scrollLeft??0)/hourWidth.value
  scale.value=value
  await nextTick()
  if(scroll.value)scroll.value.scrollLeft=hour*hourWidth.value
}
function moveWindow(direction:number){if(scroll.value)scroll.value.scrollLeft+=direction*Math.max(1,scroll.value.clientWidth-142)*.85}
let sizeObserver:ResizeObserver|undefined
onMounted(()=>{if(scroll.value){sizeObserver=new ResizeObserver(()=>{viewportHeight.value=scroll.value?.clientHeight??360;viewportWidth.value=scroll.value?.clientWidth??700});sizeObserver.observe(scroll.value)}})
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
async function current() {drag.cancel();mode.value='chart';await positionCurrent()}
watch(() => props.schedule.from, positionCurrent, {immediate:true})
defineExpose({ current, interacting:computed(()=>drag.interacting.value||!!chooserBerthId.value) })
</script>
<template>
  <section class="bp-schedule glass-panel" aria-label="泊位资源排期">
    <header class="bp-panel-toolbar"><h3>资源时间轴</h3><div class="bp-segment" role="group" aria-label="排期视图"><button :aria-pressed="mode === 'chart'" @click="mode = 'chart'">时间轴</button><button :aria-pressed="mode === 'list'" @click="mode = 'list'">明细</button></div></header>
    <div class="bp-legend"><span><i class="confirmed"></i>已确认</span><span><i class="executing"></i>执行中</span><span><i class="candidate"></i>待确认</span><span><i class="completed"></i>已完成</span><label class="bp-scale">时间比例 <select aria-label="时间轴比例" :value="scale" @change="zoom(Number(($event.target as HTMLSelectElement).value))"><option :value="0">整段总览</option><option :value="48">标准</option><option :value="96">精细</option></select></label></div>
    <div v-show="mode === 'chart'" ref="scroll" class="bp-axis-scroll" tabindex="0" aria-label="泊位时间轴，可横向滚动" @scroll.passive="scrollLeft = scroll?.scrollLeft ?? 0">
      <div class="bp-axis" :style="{width:`${142+hours*hourWidth}px`,'--bp-hour-width':`${hourWidth}px`}">
        <div class="bp-ruler"><div class="bp-corner">泊位 / 时间</div><div class="bp-ticks"><span v-for="tick in ticks" :key="tick.offset" :class="{midnight:tick.day}" :style="{left:`${tick.offset*hourWidth}px`}"><small v-if="tick.day">{{ tick.day }}</small>{{ tick.text }}</span><time v-if="nowOffset >= 0 && nowOffset < hours*hourWidth" class="bp-now-label" :style="{left:`${nowOffset}px`}">当前 {{ berthTime(new Date(now).toISOString()) }}</time></div></div>
        <div v-for="row in rows" :key="row.resource.berthId" class="bp-resource-row" >
          <div class="bp-resource-label"><strong :title="row.resource.code">{{ row.resource.name }}</strong><small>{{ row.resource.lengthM }} m · 吃水 {{ row.resource.maxDraftM }} m</small><small v-if="row.resource.statusCode !== 'AVAILABLE'">{{ row.resource.statusCode === 'MAINTENANCE' ? '维护中' : '已停用' }}</small><button v-if="row.pageCount>1" class="bp-overlap-choice" :aria-label="`${row.resource.name}重叠安排，${row.allPlans.length}项`" @click="openChooser(row.resource.berthId)">重叠安排 · {{ row.allPlans.length }}项<PortIcon name="arrow" :size="12"/></button></div>
          <div class="bp-lane" :data-berth-id="row.resource.berthId">
            <span v-if="nowOffset >= 0 && nowOffset < hours*hourWidth" class="bp-now" :style="{left:`${nowOffset}px`}"></span>
            <button v-for="{revision:r,track} in row.plans" :key="r.revisionId" class="bp-plan-bar" :class="{candidate:!r.confirmedAt,movable:drag.movable(r),origin:preview?.revision.revisionId===r.revisionId}" :data-status="r.planStatusCode" :data-revision-id="r.revisionId" :style="{...span(r.plannedBerthingAt,r.plannedUnberthingAt),top:`calc(8px + ${track} * 54px)`}" :aria-pressed="selectedRevisionId === r.revisionId" :aria-label="`${r.shipName}，${revisionLabel(r)}，版本${r.versionNo}，${formatDate(r.plannedBerthingAt)}至${formatDate(r.plannedUnberthingAt)}${planTimingNotice(r,now)?'，'+planTimingNotice(r,now):''}`" :title="`${r.shipName} · ${formatDate(r.plannedBerthingAt)} → ${formatDate(r.plannedUnberthingAt)}${planTimingNotice(r,now)?' · '+planTimingNotice(r,now):''}${drag.movable(r)?' · 拖动调整，松手后确认':''}`" @pointerdown="drag.start($event,r)" @pointermove="drag.move" @pointerup="drag.end" @pointercancel="drag.cancel" @lostpointercapture="drag.cancel" @click="drag.click($event,()=>selectRevision(r))">
              <span class="bp-plan-caption" :style="captionStyle(r)"><strong><span v-if="drag.movable(r)" class="bp-drag-handle" aria-hidden="true">⠿</span><PortIcon name="ship" :size="18"/>{{ r.shipName }}<PortIcon v-if="planTimingNotice(r,now)" name="clock" :size="14" class="bp-time-alert"/></strong><span>计划 {{ berthRange(r.plannedBerthingAt,r.plannedUnberthingAt) }} · {{ revisionLabel(r) }}</span></span>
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
    <footer class="bp-axis-footer"><span aria-live="polite">{{ preview ? (preview.issue || (preview.valid ? '松手查看调整 · Esc 取消' : '请选择开放泊位内的落点')) : `${rows.length} 个泊位 · ${hours} 小时` }}</span><div class="bp-time-navigation"><button class="bp-quiet" aria-label="上一时段" :disabled="scrollLeft<=0" @click="moveWindow(-1)">‹</button><button class="bp-quiet" @click="emit('current')">当前时刻 <PortIcon name="clock" :size="16"/></button><button class="bp-quiet" aria-label="下一时段" :disabled="scrollLeft>=142+hours*hourWidth-viewportWidth-1" @click="moveWindow(1)">›</button></div></footer>
    <dialog ref="chooser" class="bp-dialog bp-overlap-dialog" aria-labelledby="bp-overlap-title" @cancel.prevent="closeChooser">
      <header><h2 id="bp-overlap-title">{{ chooserRow?.resource.name }} · 重叠安排</h2><button class="icon-button" aria-label="关闭重叠安排" @click="closeChooser"><PortIcon name="close"/></button></header>
      <div class="bp-overlap-options"><button v-for="{revision:r} in chooserRow?.allPlans" :key="r.revisionId" :data-revision-id="r.revisionId" :aria-pressed="selectedRevisionId===r.revisionId" @click="revealRevision(r)"><strong>{{ r.shipName }}</strong><span>{{ revisionLabel(r) }} · V{{ r.versionNo }}</span><time>{{ formatDate(r.plannedBerthingAt) }} → {{ formatDate(r.plannedUnberthingAt) }}</time></button></div>
    </dialog>
  </section>
</template>
