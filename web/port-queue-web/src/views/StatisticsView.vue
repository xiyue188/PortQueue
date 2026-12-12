<script setup lang="ts">
// THESIS：同一快照贯通趋势、资源比较与事实追溯；沿已确认原型，不增加第二工作区外框。
// 首屏以图表为主、明细为辅。业务统计由SQL承担，以下只做格式化、图形投影和明细选择。
import {computed,nextTick,onScopeDispose,ref,watch} from 'vue'
import type {EChartsCoreOption} from 'echarts/core'
import StatisticsChart from '../components/StatisticsChart.vue'
import StatisticsVisitSearch from '../components/StatisticsVisitSearch.vue'
import PortIcon from '../components/PortIcon.vue'
import type {SessionClient} from '../composables/useSession'
import {shanghaiDate,statisticsPeriod,useStatistics} from '../composables/useStatistics'
import {exportStatistics,StatisticsError} from '../api/statistics'
import {fetchOperationDetail,OperationError} from '../api/operations'
import {fetchBerthVisit,BerthReadError} from '../api/berths'
import type {OperationVisitDetail} from '../types/operations'
import type {BerthVisitDetail} from '../types/berth'
import {statisticsBins,type StatisticsDrill,type StatisticsKind,type StatisticsSample,type StatisticsReport} from '../types/statistics'
import {operationEventLabel,operationTime} from '../utils/operationPresentation'
import '../styles/statistics.css'
const props=defineProps<{active:boolean;accountSession:SessionClient}>()
const emit=defineEmits<{appointment:[id:string];anchorage:[id:string];berth:[id:string];operations:[id:string]}>()
const model=useStatistics(expiredSession,()=>props.accountSession.session.value),{query,draft,successfulQuery,report,loading,error,stale}=model
const theme=ref<'waiting'|'execution'>('waiting'),waitMode=ref<'complete'|'active'>('complete'),unit=ref<'stay'|'visit'>('stay')
const drill=ref<StatisticsDrill|null>(null),page=ref(1),validation=ref(''),feedback=ref(''),feedbackError=ref(false),exporting=ref(false)
const sampleScroll=ref<HTMLElement>(),visitDialog=ref<HTMLDialogElement>(),definitionDialog=ref<HTMLDialogElement>()
const dialogOpen=ref(false),definitionOpen=ref(false),selected=ref<StatisticsSample|null>(null),recordTab=ref<'timeline'|'appointment'|'plan'|'events'>('timeline')
const detail=ref<OperationVisitDetail|null>(null),plan=ref<BerthVisitDetail|null>(null),detailLoading=ref(false),detailError=ref(''),planLoading=ref(false),planError=ref('')
const visible=ref(!document.hidden),identity=computed(()=>{const u=props.accountSession.session.value?.user;return u?`${u.userId}:${u.roleCode}`:''})
// 候选是全港历史范围，读取失败清空统计结果时仍保留上次成功候选；换人时一并清除。
const shipOptions=ref<StatisticsReport['ships']>([]),berthOptions=ref<StatisticsReport['berths']>([])
watch(report,value=>{if(value){shipOptions.value=value.ships;berthOptions.value=value.berths}})
const idle=computed(()=>props.active&&visible.value&&!!identity.value&&!dialogOpen.value&&!definitionOpen.value&&!exporting.value)
let detailRequest:AbortController|undefined,planRequest:AbortController|undefined,exportRequest:AbortController|undefined,trigger:HTMLElement|null=null,definitionTrigger:HTMLElement|null=null
let feedbackTimer:ReturnType<typeof setTimeout>|undefined
const fmt=(n:number|null|undefined,d=1)=>n==null?'—':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:d}).format(n)
const axisNumber=(n:number)=>new Intl.NumberFormat('zh-CN',{maximumSignificantDigits:6}).format(n)
const measured=(n:number)=>n!==0&&Math.abs(n)<.1?new Intl.NumberFormat('zh-CN',{maximumSignificantDigits:3}).format(n):fmt(n)
const hours=(n:number|null|undefined)=>n==null?'—':measured(n/60)
const signed=(n:number|null|undefined)=>n==null?'—':`${n>0?'+':''}${measured(n)}`
const shortTime=(value:string|null|undefined)=>value?operationTime(value).slice(5,16):'尚未离泊'
const currentSnapshot=computed(()=>report.value?`截至 ${operationTime(report.value.asOf).slice(0,16)}`:'')
const baseKind=computed<StatisticsKind>(()=>theme.value==='execution'?'deviation':waitMode.value==='active'?'current':unit.value==='stay'?'stay':'visit')
const kind=computed<StatisticsKind>(()=>drill.value?.type==='berth'?'occupancy':baseKind.value)
const allSamples=computed(()=>{const r=report.value;if(!r)return [];return kind.value==='stay'?r.completedStays:kind.value==='visit'?r.completedVisits:kind.value==='current'?r.currentStays:kind.value==='occupancy'?r.occupancies:r.deviations})
const samples=computed(()=>{const d=drill.value;if(!d)return allSamples.value;return allSamples.value.filter(s=>d.type==='date'?s.groupDate===d.value:d.type==='berth'?s.berthId===d.value:d.type==='sample'?s.sampleKey===d.value:statisticsBins.find(b=>b.key===d.value)?.contains(s.minutes))})
const pages=computed(()=>Math.max(1,Math.ceil(samples.value.length/10))),pageSamples=computed(()=>samples.value.slice((page.value-1)*10,page.value*10))
const range=computed(()=>samples.value.length?`${(page.value-1)*10+1}–${Math.min(page.value*10,samples.value.length)} / ${samples.value.length}`:'0 / 0')
const days=computed(()=>unit.value==='stay'?report.value?.dailyStays??[]:report.value?.dailyVisits??[])
const mainSamples=computed(()=>theme.value==='execution'?report.value?.deviations??[]:waitMode.value==='active'?report.value?.currentStays??[]:unit.value==='stay'?report.value?.completedStays??[]:report.value?.completedVisits??[])
const currentSamples=computed(()=>[...(report.value?.currentStays??[])].sort((a,b)=>b.minutes-a.minutes))
const distributions=computed(()=>statisticsBins.map(b=>({...b,count:report.value?.deviations.filter(s=>b.contains(s.minutes)).length??0})))
const drillLabel=computed(()=>{const d=drill.value;if(!d)return '';if(d.type==='date')return `日期 ${d.value}`;if(d.type==='berth')return report.value?.berths.find(b=>b.berthId===d.value)?.berthName??'所选泊位';if(d.type==='bin')return statisticsBins.find(b=>b.key===d.value)?.label??'';return mainSamples.value.find(s=>s.sampleKey===d.value)?.shipName??'所选样本'})
const mainTitle=computed(()=>theme.value==='execution'?'靠泊计划偏差':waitMode.value==='active'?'当前在锚等待':'已离锚等待')
const context=computed(()=>{
  const q=successfulQuery.value,scope=[q?.shipId?shipOptions.value.find(s=>s.shipId===q.shipId)?.shipName:'',q?.berthId?berthOptions.value.find(b=>b.berthId===q.berthId)?.berthName:'',q?.status?statusLabel(q.status):''].filter(Boolean).join(' · ')
  return `${waitMode.value==='active'&&theme.value==='waiting'?currentSnapshot.value:`${report.value?.from??query.value.from} — ${report.value?.to??query.value.to}`}${scope?` · ${scope}`:''}`
})
const sourceNote=computed(()=>kind.value==='deviation'?'偏差基准：靠泊时所执行的确认版本':kind.value==='occupancy'?'占用时长已截取到查询时段':kind.value==='current'?'当前等待快照，不计入已离锚平均值':kind.value==='stay'?'每次已结束锚泊为一条样本':'同次到访累计已结束锚泊，不计离锚间隔')
const headers=computed(()=>kind.value==='deviation'?['船舶 / 本次到访','执行基准','计划靠泊','实际靠泊','偏差（分钟）']:kind.value==='occupancy'?['船舶 / 本次到访','泊位','实际靠泊','实际离泊','区间占用（小时）']:['船舶 / 本次到访',kind.value==='visit'?'锚泊经历':'锚地',kind.value==='current'?'实际入锚':'开始等待',kind.value==='current'?'观察时刻':'结束等待','等待（小时）'])
const executedRevision=computed(()=>plan.value?.versions.find(v=>v.revisionId===(detail.value?.visit.executedRevisionId??selected.value?.executedRevisionId)))
const queryDirty=computed(()=>JSON.stringify(draft.value)!==JSON.stringify(query.value))
const canExport=computed(()=>!!report.value&&!loading.value&&!stale.value&&!queryDirty.value&&samples.value.length>0&&!exporting.value)
// 文件必须属于用户仍在查看的成功快照与下钻范围。分页/缩放/打开同到访详情不改变范围。
const exportScope=computed(()=>JSON.stringify([identity.value,query.value,successfulQuery.value,report.value?.snapshot,report.value?.asOf,kind.value,drill.value]))
function cancelExport(){const previous=exportRequest;exportRequest=undefined;previous?.abort();exporting.value=false}
watch(exportScope,()=>cancelExport(),{flush:'sync'})
const statusOptions=[['','全部状态'],['DRAFT','草稿'],['PENDING','待审核'],['APPROVED','已批准'],['REJECTED','已驳回'],['CANCELLED','已撤销'],['COMPLETED','已完成']]
const statusLabel=(code:string)=>statusOptions.find(option=>option[0]===code)?.[1]??code
function isPicked(type:StatisticsDrill['type'],value:string){return drill.value?.type===type&&drill.value.value===value}
function pick(type:StatisticsDrill['type'],value:string){if(loading.value||!report.value)return;drill.value=isPicked(type,value)?null:{type,value};page.value=1;feedback.value='';if(sampleScroll.value)sampleScroll.value.scrollTop=0}
function clearPick(){drill.value=null;page.value=1}
function changeTheme(value:'waiting'|'execution'){theme.value=value;clearPick();feedback.value=''}
function changeWait(value:'complete'|'active'){waitMode.value=value;clearPick()}
function quickPeriod(n:number){draft.value={...draft.value,...statisticsPeriod(n),shipId:draft.value.shipId,berthId:draft.value.berthId,status:draft.value.status};void submit()}
function selectedPeriod(n:number){const p=statisticsPeriod(n);return draft.value.from===p.from&&draft.value.to===p.to}
async function submit(){validation.value='';feedback.value='';const q={...draft.value};if(!q.from||!q.to)validation.value='请选择完整的起止日期。';else if(q.from>q.to)validation.value='开始日期不能晚于结束日期。';else if(q.to>shanghaiDate())validation.value='结束日期不能晚于今天（北京时间）。';else if((Date.parse(q.to)-Date.parse(q.from))/86400000>365)validation.value='一次查询最多选择366天。';if(validation.value)return;cancelExport();clearPick();await model.load(q)}
function reset(){draft.value=statisticsPeriod();void submit()}
function refresh(){validation.value='';feedback.value='';cancelExport();if(idle.value)void model.refresh()}
function invalidate(){cancelExport();model.invalidate();if(idle.value)void model.refresh()}
function suspend(){cancelExport();model.suspend()}
function expiredSession(source:unknown){
  // 401仅能撤销发起请求的那个会话；新登录即便同一账号也有新的会话对象。
  if(!source||source!==props.accountSession.session.value)return
  cancelExport();closeVisit();closeDefinitions();model.clear();detail.value=null;plan.value=null;selected.value=null;shipOptions.value=[];berthOptions.value=[];clearPick();feedback.value=validation.value='';feedbackError.value=false
  props.accountSession.session.value=null
  void props.accountSession.refresh()
}
async function download(){
  if(!canExport.value||!report.value)return
  cancelExport();const request=new AbortController(),scope=exportScope.value,count=samples.value.length,source=props.accountSession.session.value;exportRequest=request;exporting.value=true;feedback.value='';feedbackError.value=false;clearTimeout(feedbackTimer)
  try{const result=await exportStatistics(query.value,report.value,kind.value,drill.value,request.signal);if(exportRequest!==request||request.signal.aborted||exportScope.value!==scope)return
    const url=URL.createObjectURL(result.blob),a=document.createElement('a');a.href=url;a.download=result.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);feedback.value=`已导出 ${count} 条明细。`;feedbackTimer=setTimeout(()=>{if(!feedbackError.value)feedback.value=''},5000)
  }catch(e){if(exportRequest===request&&!request.signal.aborted){if(e instanceof StatisticsError&&e.status===401){expiredSession(source);return}feedbackError.value=true;feedback.value=e instanceof StatisticsError?e.message:'导出连接中断，请检查连接后重试。';if(e instanceof StatisticsError&&e.status===409)model.invalidate()}}
  finally{if(exportRequest===request){exporting.value=false;exportRequest=undefined}}
}
async function openVisit(sample:StatisticsSample){
  if(loading.value)return;trigger=document.activeElement as HTMLElement;selected.value=sample;recordTab.value='timeline';detail.value=null;plan.value=null;detailError.value=planError.value='';dialogOpen.value=true;model.suspend();await nextTick();visitDialog.value?.showModal();await readDetail()
}
async function readDetail(){
  if(!selected.value||!identity.value)return;detailRequest?.abort();const request=new AbortController(),source=props.accountSession.session.value;detailRequest=request;detailLoading.value=true;detailError.value=''
  try{const value=await fetchOperationDetail(selected.value.appointmentId,request.signal);if(detailRequest===request&&!request.signal.aborted)detail.value=value}
  catch(e){if(detailRequest===request&&!request.signal.aborted){if(e instanceof OperationError&&e.status===401){expiredSession(source);return}detail.value=null;detailError.value=e instanceof Error?e.message:'到访时间线暂时无法读取。'}}
  finally{if(detailRequest===request)detailLoading.value=false}
}
async function readPlan(){
  if(!selected.value||!identity.value||planLoading.value)return;planRequest?.abort();const request=new AbortController(),source=props.accountSession.session.value;planRequest=request;planLoading.value=true;planError.value=''
  try{const value=await fetchBerthVisit(selected.value.appointmentId,request.signal);if(planRequest===request&&!request.signal.aborted)plan.value=value}
  catch(e){if(planRequest===request&&!request.signal.aborted){if(e instanceof BerthReadError&&e.status===401){expiredSession(source);return}plan.value=null;planError.value=e instanceof Error?e.message:'执行计划暂时无法读取。'}}
  finally{if(planRequest===request)planLoading.value=false}
}
function showTab(tab:typeof recordTab.value){recordTab.value=tab;if(tab==='plan'&&!plan.value)void readPlan()}
function closeVisit(){visitDialog.value?.close();dialogOpen.value=false;detailRequest?.abort();planRequest?.abort();detailRequest=planRequest=undefined;detailLoading.value=planLoading.value=false;trigger?.focus({preventScroll:true})}
function navigate(destination:'appointment'|'anchorage'|'berth'|'operations'){const id=selected.value?.appointmentId;if(!id)return;closeVisit();if(destination==='appointment')emit('appointment',id);else if(destination==='anchorage')emit('anchorage',id);else if(destination==='berth')emit('berth',id);else emit('operations',id)}
function timelineNavigate(item:{queueEntryId:string|null;revisionId:string|null;eventId:string|null}){navigate(item.queueEntryId?'anchorage':item.eventId?'operations':item.revisionId?'berth':'appointment')}
async function showDefinitions(){definitionTrigger=document.activeElement as HTMLElement;definitionOpen.value=true;model.suspend();await nextTick();definitionDialog.value?.showModal()}
function closeDefinitions(){definitionDialog.value?.close();definitionOpen.value=false;definitionTrigger?.focus({preventScroll:true})}
function visibilityChanged(){visible.value=!document.hidden;if(!visible.value)suspend();else if(idle.value)void model.refresh(false)}
watch(()=>props.active,active=>{if(!active){closeVisit();closeDefinitions();suspend()}else if(idle.value)void model.refresh(false)})
watch(identity,()=>{closeVisit();closeDefinitions();suspend();model.clear();detail.value=null;plan.value=null;selected.value=null;shipOptions.value=[];berthOptions.value=[];clearPick();feedback.value=validation.value='';if(idle.value)void model.refresh(false)},{immediate:true,flush:'sync'})
watch(()=>[theme.value,unit.value],()=>clearPick())
watch(()=>samples.value.length,()=>{page.value=Math.min(page.value,pages.value)})
document.addEventListener('visibilitychange',visibilityChanged)
const timer=setInterval(()=>{if(idle.value&&!loading.value)void model.refresh(false)},30000)
onScopeDispose(()=>{clearInterval(timer);clearTimeout(feedbackTimer);document.removeEventListener('visibilitychange',visibilityChanged);suspend();detailRequest?.abort();planRequest?.abort()})
defineExpose({refresh,invalidate,readLoading:loading})

// ECharts按需模块加载。轴的单位与样本一致：右轴整数计数，小时轴保留小数。
const mainOption=computed<EChartsCoreOption>(()=>{
  const axis={axisLine:{lineStyle:{color:'#afc9da'}},axisTick:{show:false},axisLabel:{color:'#365773',fontSize:12},splitLine:{lineStyle:{color:'#c5d9e5',type:'dashed' as const}}}
  const base={animation:false,textStyle:{fontFamily:'Segoe UI, Microsoft YaHei, sans-serif',color:'#153a56'},tooltip:{renderMode:'richText' as const,confine:true,backgroundColor:'#153a56',borderColor:'#153a56',textStyle:{color:'#f8fcff',fontSize:12}},grid:{left:47,right:36,top:29,bottom:31,containLabel:false}}
  if(theme.value==='execution')return {...base,xAxis:{...axis,type:'time',min:Date.parse(`${report.value?.from??query.value.from}T00:00:00+08:00`),max:Math.min(Date.parse(`${report.value?.to??query.value.to}T00:00:00+08:00`)+86400000,Date.parse(report.value?.asOf??new Date().toISOString())),minInterval:86400000,axisLabel:{...axis.axisLabel,hideOverlap:true,formatter:(n:number)=>operationTime(new Date(n).toISOString()).slice(5,10)},splitNumber:6},yAxis:{...axis,type:'value',name:'偏差 · 分钟',nameTextStyle:{color:'#365773'},axisLabel:{...axis.axisLabel,formatter:(v:number)=>axisNumber(v)}},series:statisticsBins.map(bin=>({type:'scatter',name:bin.label,symbolSize:9,itemStyle:{color:bin.color,opacity:.85},data:(report.value?.deviations??[]).filter(s=>bin.contains(s.minutes)).map(s=>({value:[Date.parse(s.endedAt??s.startedAt),s.minutes],name:`${s.shipName}\n${s.callNo}\n${shortTime(s.endedAt)}\n偏差 ${signed(s.minutes)} 分钟`,pickType:'sample',pickValue:s.sampleKey,symbolSize:isPicked('sample',s.sampleKey)?14:9,itemStyle:{borderColor:isPicked('sample',s.sampleKey)?'#153a56':bin.color,borderWidth:1}})),tooltip:{formatter:(p:unknown)=>(p as {name:string}).name},...(bin.key==='ontime'?{markLine:{silent:true,symbol:'none',label:{show:false},lineStyle:{color:'#4386c3',type:'dashed'},data:[{yAxis:0}]}}:{})}))}
  if(waitMode.value==='active')return {...base,grid:{left:105,right:96,top:20,bottom:29},xAxis:{...axis,type:'value',name:'小时',nameLocation:'end',axisLabel:{...axis.axisLabel,formatter:(v:number)=>axisNumber(v)}},yAxis:{...axis,type:'category',inverse:true,data:currentSamples.value.map(s=>s.shipName),axisLabel:{...axis.axisLabel,width:95,overflow:'truncate'}},series:[{type:'bar',barMaxWidth:17,label:{show:true,position:'right',distance:6,color:'#234d68',fontSize:12,formatter:(p:{value:unknown})=>`${measured(Number(p.value))} 小时`},itemStyle:{color:'#0872dc',borderRadius:[0,3,3,0]},data:currentSamples.value.map(s=>({value:s.minutes/60,name:`${s.shipName}\n${s.anchorageName??'锚泊'}\n已等待 ${hours(s.minutes)} 小时`,pickType:'sample',pickValue:s.sampleKey,itemStyle:{color:isPicked('sample',s.sampleKey)?'#174c9a':'#0872dc'}})),tooltip:{formatter:(p:unknown)=>(p as {name:string}).name}}]}
  return {...base,xAxis:{...axis,type:'category',data:days.value.map(d=>d.date),axisLabel:{...axis.axisLabel,hideOverlap:true,formatter:(s:string)=>s.slice(5).replace('-','/')}},yAxis:[{...axis,type:'value',name:'小时',nameTextStyle:{color:'#365773'},axisLabel:{...axis.axisLabel,formatter:(v:number)=>axisNumber(v)}},{...axis,type:'value',name:unit.value==='stay'?'段':'次',min:0,minInterval:1,splitLine:{show:false},nameTextStyle:{color:'#365773'}}],series:[{name:'样本数',type:'bar',yAxisIndex:1,barMaxWidth:30,data:days.value.map(d=>({value:d.sampleCount,pickType:'date',pickValue:d.date,itemStyle:{color:isPicked('date',d.date)?'#38a8ee':'#a3d7fb',borderRadius:[3,3,0,0]},name:`${d.date}\n${d.sampleCount}${unit.value==='stay'?'段':'次'}\n平均 ${hours(d.averageMinutes)} 小时`})),tooltip:{formatter:(p:unknown)=>(p as {name:string}).name}},{name:'平均等待',type:'line',connectNulls:false,symbol:'circle',symbolSize:8,lineStyle:{color:'#0872dc',width:2.5},itemStyle:{color:'#f8fcff',borderColor:'#0872dc',borderWidth:2},data:days.value.map(d=>({value:d.averageMinutes===null?null:d.averageMinutes/60,pickType:'date',pickValue:d.date,name:`${d.date}\n${d.sampleCount}${unit.value==='stay'?'段':'次'}\n平均 ${hours(d.averageMinutes)} 小时`,symbolSize:isPicked('date',d.date)?12:8})),tooltip:{formatter:(p:unknown)=>(p as {name:string}).name}}]}
})
</script>

<template>
 <section class="statistics-workspace" :hidden="!active" aria-label="查询统计工作区">
  <template v-if="identity">
   <Teleport to="#statistics-toolbar-target"><div v-if="active" class="stats-toolbar"><div class="stats-segmented" role="group" aria-label="分析主题"><button :aria-pressed="theme==='waiting'" @click="changeTheme('waiting')">等泊与泊位利用</button><button :aria-pressed="theme==='execution'" @click="changeTheme('execution')">靠泊准点分析</button></div><button class="stats-quiet" @click="showDefinitions"><PortIcon name="info" :size="17"/>统计口径</button><button class="button button-primary" :disabled="!canExport" @click="download"><PortIcon name="document" :size="17"/>{{exporting?'正在导出…':queryDirty?'查询后导出':'导出明细'}}</button></div></Teleport>
   <form class="stats-query" aria-label="统计条件" @submit.prevent="submit">
    <div class="stats-periods" role="group" aria-label="日期快捷选择"><button v-for="n in [7,30]" :key="n" type="button" :aria-pressed="selectedPeriod(n)" @click="quickPeriod(n)">近{{n}}日</button></div>
    <label class="stats-date-range"><span class="sr-only">开始日期</span><input v-model="draft.from" type="date" aria-label="开始日期" required><span>至</span><input v-model="draft.to" type="date" aria-label="结束日期" required :max="shanghaiDate()"></label>
    <select v-model="draft.shipId" aria-label="筛选统计船舶"><option value="">全部船舶</option><option v-for="ship in shipOptions" :key="ship.shipId" :value="ship.shipId">{{ship.shipName}}</option></select>
    <select v-model="draft.berthId" aria-label="筛选统计泊位"><option value="">全部泊位</option><option v-for="berth in berthOptions" :key="berth.berthId" :value="berth.berthId">{{berth.berthName}}{{berth.statusCode==='DISABLED'?'（已停用）':''}}</option></select>
    <select v-model="draft.status" aria-label="筛选统计预约状态"><option v-for="[code,label] in statusOptions" :key="code" :value="code">{{label}}</option></select>
    <button class="button" type="submit">查询</button><button class="icon-button" type="button" aria-label="重置统计条件" @click="reset"><PortIcon name="refresh" :size="17"/></button>
   </form>
   <div v-if="validation||feedback||error" class="stats-feedback" :class="{'is-error':validation||error||feedbackError,'stats-toast':!validation&&!error&&!feedbackError}" :role="validation||error||feedbackError?'alert':'status'"><span>{{validation||error||feedback}}</span><button v-if="error||stale&&report" class="stats-quiet" @click="refresh">{{error?'重新读取统计':'刷新统计'}}</button></div>
   <section class="stats-summary" aria-label="统计摘要" :aria-busy="loading">
    <div class="stats-metric"><PortIcon :name="theme==='waiting'?'anchor':'clock'" :size="27"/><span>{{theme==='waiting'?'已离锚平均等待':'平均靠泊偏差'}}</span><strong class="stats-metric-value">{{theme==='waiting'?hours(unit==='stay'?report?.summary.averageStayMinutes:report?.summary.averageVisitMinutes):signed(report?.summary.averageDeviationMinutes)}}<small>{{theme==='waiting'?'小时':'分钟'}}</small></strong></div>
    <div class="stats-metric"><PortIcon :name="theme==='waiting'?'ship':'berth'" :size="27"/><span>{{theme==='waiting'?'当前在锚':'按计划或提前'}}</span><strong class="stats-metric-value">{{theme==='waiting'?fmt(report?.summary.currentAnchorageCount,0):fmt(report?.summary.onTimePercent)}}<small>{{theme==='waiting'?'艘':'%'}}</small><em v-if="report">{{theme==='waiting'?currentSnapshot:`${report.summary.onTimeCalls} / ${report.summary.berthedCalls} 次`}}</em></strong></div>
    <div class="stats-metric"><PortIcon :name="theme==='waiting'?'berth':'ship'" :size="27"/><span>{{theme==='waiting'?'泊位观测占用':'实际靠泊'}}</span><strong class="stats-metric-value">{{theme==='waiting'?fmt(report?.summary.occupancyPercent):fmt(report?.summary.berthedCalls,0)}}<small>{{theme==='waiting'?'%':'次'}}</small></strong></div>
   </section>
   <div class="stats-analysis" :aria-busy="loading" :inert="loading||undefined">
    <section class="stats-main-chart glass-panel"><header><div><h2>{{mainTitle}}</h2><span class="stats-context" :title="context">{{context}}</span></div><div v-if="theme==='waiting'" class="stats-chart-controls"><div class="stats-segmented small" role="group" aria-label="等待样本"><button :aria-pressed="waitMode==='complete'" @click="changeWait('complete')">已离锚</button><button :aria-pressed="waitMode==='active'" @click="changeWait('active')">当前在锚</button></div><select v-if="waitMode==='complete'" v-model="unit" aria-label="等待统计单位"><option value="stay">分段等待</option><option value="visit">到访累计</option></select></div></header>
     <div class="stats-plot"><StatisticsChart v-if="report&&mainSamples.length" :option="mainOption" :active="active&&visible" :label="mainTitle" :min-height="theme==='waiting'&&waitMode==='active'?Math.max(150,currentSamples.length*28+50):undefined" @pick="pick"/><div v-else class="stats-empty"><span>{{loading?'正在读取统计…':error?'统计暂未读取成功':theme==='execution'?'该范围没有靠泊样本':waitMode==='active'?'当前条件没有在锚船舶':'该范围没有已离锚样本'}}</span></div></div>
     <footer class="stats-chart-footer"><div v-if="theme==='waiting'&&waitMode==='complete'" class="stats-legend"><span><i></i>样本数</span><span><i class="line"></i>平均等待</span></div><span v-else class="stats-context">{{theme==='execution'?'负数提前 · 正数延后':'实际入锚至观察时刻'}}</span><select v-if="report" class="stats-point-select" aria-label="选择图形明细" :value="drill?.type==='date'||drill?.type==='sample'?drill.value:''" @change="pick(theme==='execution'||waitMode==='active'?'sample':'date',($event.target as HTMLSelectElement).value)"><option value="" disabled>选择日期或样本</option><template v-if="theme==='waiting'&&waitMode==='complete'"><option v-for="day in days" :key="day.date" :value="day.date">{{day.date}} · {{day.sampleCount}}{{unit==='stay'?'段':'次'}}</option></template><template v-else><option v-for="s in mainSamples" :key="s.sampleKey" :value="s.sampleKey">{{s.shipName}} · {{theme==='execution'?`${signed(s.minutes)}分钟`:`${hours(s.minutes)}小时`}} · {{s.callNo}}</option></template></select></footer>
    </section>
    <section class="stats-comparison glass-panel"><header><h2>{{theme==='waiting'?'泊位实际占用':'靠泊偏差分布'}}</h2><span class="stats-context">{{theme==='waiting'?'占用率':'次'}}</span></header>
     <div v-if="theme==='waiting'" class="stats-resources"><button v-for="(b,i) in report?.berthUsage??[]" :key="b.berthId" class="stats-resource" :aria-pressed="isPicked('berth',b.berthId)" @click="pick('berth',b.berthId)"><span><span>{{b.berthName}}</span><strong>{{fmt(b.occupancyPercent)}}<small>%</small></strong></span><span class="stats-track"><i :style="{width:`${Math.min(100,b.occupancyPercent??0)}%`,background:['#0872dc','#38a8ee','#174c9a'][i%3]}"></i></span><small>{{hours(b.occupiedMinutes)}} 小时 · {{b.callCount}} 次靠泊</small></button><div v-if="!report?.berthUsage.length" class="stats-empty">{{loading?'正在读取…':'没有可观测泊位'}}</div></div>
     <div v-else class="stats-distributions"><button v-for="bin in distributions" :key="bin.key" class="stats-distribution" :disabled="!report" :aria-pressed="isPicked('bin',bin.key)" @click="pick('bin',bin.key)"><span><i :style="{background:bin.color}"></i>{{bin.label}}</span><strong>{{report?bin.count:'—'}}</strong><span class="stats-track"><i :style="{width:`${report?.deviations.length?bin.count/report.deviations.length*100:0}%`,background:bin.color}"></i></span></button></div>
     <footer class="stats-comparison-foot">{{theme==='waiting'?'实际靠泊至离泊，未离泊计至观察时刻。':'按靠泊时的执行版本核对，不另加准点容差。'}}</footer>
    </section>
   </div>
   <section class="stats-samples glass-panel" aria-labelledby="stats-samples-title" :aria-busy="loading" :inert="loading||undefined"><header><h2 id="stats-samples-title">统计明细</h2><button v-if="drill" class="stats-selection" aria-label="清除图形筛选" @click="clearPick">{{drillLabel}}<PortIcon name="close" :size="13"/></button><span>{{report?`${samples.length} 条样本`:'未读取'}}</span><button v-if="drill" class="stats-quiet" @click="clearPick">返回全部样本</button><span v-if="loading" role="status">正在更新…</span>
    <StatisticsVisitSearch v-if="report" :report="report" :active="active" @select="openVisit"/>
   </header>
    <div ref="sampleScroll" class="stats-table-scroll"><table><thead><tr><th v-for="h in headers" :key="h">{{h}}</th></tr></thead><tbody><tr v-for="s in pageSamples" :key="s.sampleKey" :class="{'is-selected':selected?.sampleKey===s.sampleKey}"><td><button :aria-label="`查看${s.shipName}的${s.callNo}`" @click="openVisit(s)">{{s.shipName}}</button><small :title="s.callNo">{{s.callNo}}</small></td><template v-if="kind==='deviation'"><td>{{s.versionNo===null?'—':`V${s.versionNo}`}} · {{s.berthName}}</td><td>{{shortTime(s.startedAt)}}</td><td>{{shortTime(s.endedAt)}}</td><td>{{signed(s.minutes)}}</td></template><template v-else-if="kind==='occupancy'"><td>{{s.berthName}}</td><td>{{shortTime(s.startedAt)}}</td><td>{{shortTime(s.endedAt)}}</td><td>{{hours(s.minutes)}}</td></template><template v-else><td>{{kind==='visit'?'到访累计':s.anchorageName}}</td><td>{{shortTime(s.startedAt)}}</td><td>{{shortTime(kind==='current'?report?.asOf:s.endedAt)}}</td><td>{{hours(s.minutes)}}</td></template></tr></tbody></table><div v-if="!samples.length" class="stats-empty">{{loading?'正在读取统计…':error?'明细尚未读取，不能导出':drill?'所选范围没有对应样本':'该范围没有统计样本'}}</div></div>
    <footer><span>{{sourceNote}}</span><div class="stats-pager"><button class="icon-button" :disabled="page<=1" aria-label="上一页统计明细" @click="page--"><PortIcon name="left" :size="16"/></button><span>{{range}}</span><button class="icon-button" :disabled="page>=pages" aria-label="下一页统计明细" @click="page++"><PortIcon name="right" :size="16"/></button></div></footer>
   </section>
  </template>
  <div v-else class="stats-login glass-panel"><PortIcon name="chart" :size="32"/><h2>查询统计</h2><p>请在账号区登录后继续。</p></div>
 </section>
 <dialog ref="visitDialog" class="stats-dialog stats-visit-dialog" aria-labelledby="stats-visit-title" @cancel.prevent="closeVisit"><header><div><h2 id="stats-visit-title">{{selected?.shipName}}</h2><p>{{selected?.callNo}}</p></div><button class="icon-button" aria-label="关闭统计到访详情" @click="closeVisit"><PortIcon name="close"/></button></header><div class="stats-record-tabs" role="group" aria-label="到访关联记录"><button v-for="[tab,label] in [['timeline','到访时间线'],['appointment','预约资料'],['plan','执行计划'],['events','实际记录']]" :key="tab" :aria-pressed="recordTab===tab" @click="showTab(tab as typeof recordTab)">{{label}}</button></div><div class="stats-visit-content" :aria-busy="detailLoading||planLoading"><div v-if="detailLoading" class="stats-empty">正在读取到访事实…</div><div v-else-if="detailError" class="stats-empty" role="alert"><span>{{detailError}}</span><button class="button" @click="readDetail">重新读取到访</button></div><template v-else-if="detail"><ol v-if="recordTab==='timeline'" class="stats-timeline"><li v-for="item in detail.timeline" :key="item.key"><button @click="timelineNavigate(item)">{{item.label}}<PortIcon name="right" :size="14"/></button><time>{{operationTime(item.time)}}</time><small v-if="item.actorName">{{item.actorName}}</small></li></ol><dl v-else-if="recordTab==='appointment'" class="stats-record-facts"><dt>预约编号</dt><dd>{{detail.visit.appointmentNo}}</dd><dt>本次到访</dt><dd>{{detail.visit.callNo}}</dd><dt>申请到港</dt><dd>{{operationTime(detail.visit.requestedArrivalAt)}}</dd><dt>当前预约状态</dt><dd>{{statusLabel(detail.visit.appointmentStatusCode)}}</dd><dt>船舶</dt><dd>{{detail.visit.shipName}}</dd></dl><template v-else-if="recordTab==='plan'"><div v-if="planLoading" class="stats-empty">正在读取执行版本…</div><div v-else-if="planError" class="stats-empty" role="alert"><span>{{planError}}</span><button class="button" @click="readPlan">重新读取执行计划</button></div><dl v-else-if="executedRevision" class="stats-record-facts"><dt>泊位</dt><dd>{{detail.visit.berthName??selected?.berthName}}</dd><dt>执行版本</dt><dd>V{{executedRevision.versionNo}}</dd><dt>确认时间</dt><dd>{{operationTime(executedRevision.confirmedAt)}}</dd><dt>计划靠泊</dt><dd>{{operationTime(executedRevision.plannedBerthingAt)}}</dd><dt>计划离泊</dt><dd>{{operationTime(executedRevision.plannedUnberthingAt)}}</dd><dt>确认人</dt><dd>{{executedRevision.confirmedByName??'—'}}</dd></dl><div v-else class="stats-empty">尚未执行靠泊计划。</div></template><template v-else><ol class="stats-timeline"><li v-for="event in detail.events" :key="event.eventId"><strong>{{operationEventLabel(event.eventTypeCode)}}</strong><time>{{operationTime(event.eventTime)}}</time><small>{{event.recordedByName}}<template v-if="event.remark"> · {{event.remark}}</template></small></li></ol><p v-if="!detail.events.length" class="stats-empty">尚无实际事件。</p><details v-if="detail.corrections.length" class="stats-corrections"><summary>时间更正记录 · {{detail.corrections.length}}</summary><div v-for="c in detail.corrections" :key="c.auditId"><strong>{{operationEventLabel(c.eventTypeCode)}}</strong><p><del>{{operationTime(c.beforeTime)}}</del> → {{operationTime(c.afterTime)}}</p><p>{{c.reason}} · {{c.actorName}} · {{operationTime(c.correctedAt)}}</p></div></details></template></template></div><footer><div class="stats-linked-records" v-if="detail"><button class="stats-quiet" @click="navigate('appointment')">预约资料<PortIcon name="arrow" :size="14"/></button><button v-if="detail.events.some(e=>e.queueEntryId)||detail.visit.queueEntryId" class="stats-quiet" @click="navigate('anchorage')">锚泊记录<PortIcon name="arrow" :size="14"/></button><button v-if="detail.visit.berthPlanId||detail.visit.executedRevisionId" class="stats-quiet" @click="navigate('berth')">泊位计划<PortIcon name="arrow" :size="14"/></button><button class="stats-quiet" @click="navigate('operations')">实际记录<PortIcon name="arrow" :size="14"/></button></div><button class="button" @click="closeVisit">返回统计</button></footer></dialog>
 <dialog ref="definitionDialog" class="stats-dialog" aria-labelledby="stats-definition-title" @cancel.prevent="closeDefinitions"><header><h2 id="stats-definition-title">统计口径</h2><button class="icon-button" aria-label="关闭统计口径" @click="closeDefinitions"><PortIcon name="close"/></button></header><dl class="stats-definitions"><dt>分段等待</dt><dd>每次实际入锚至离锚的时长，按离锚日归组；正在等待单独显示。</dd><dt>到访累计</dt><dd>同次到访的全部锚泊均已结束后，累计各段等待，按最后离锚日归组；不计离锚间隔，直接进港不算零等待样本。</dd><dt>当前在锚</dt><dd>观察时刻的在场快照，使用船舶、泊位和预约状态条件，不套用日期区间。</dd><dt>实际占用率</dt><dd>实际靠泊至离泊与查询时段的交集，除以各选定泊位的日历观测时长；未离泊计至观察时刻，分母不含未来。不表示维护可用率。</dd><dt>靠泊偏差与准点</dt><dd>实际靠泊减去靠泊时所执行版本的计划靠泊，负数提前、正数延后。“按计划或提前”为偏差≤0，不增加容差。后续版本不改写执行基准。</dd><dt>日期与明细</dt><dd>日期和时间均按北京时间，包含结束日。图形选取仅影响明细和导出；导出当前全部明细，使用同一观察快照。事实更正后需刷新。</dd><dt>观察时刻</dt><dd>{{report?operationTime(report.asOf):'尚未读取'}}（北京时间）</dd></dl><footer><button class="button button-primary" @click="closeDefinitions">返回图表</button></footer></dialog>
</template>
