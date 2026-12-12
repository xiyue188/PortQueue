<script setup lang="ts">
// 计划只作核对；登记动作和已完成节点只来自后端读取的实际事实。
import {computed,nextTick,onScopeDispose,ref,watch} from 'vue'
import PortIcon from '../components/PortIcon.vue'
import type {SessionClient} from '../composables/useSession'
import {useOperations} from '../composables/useOperations'
import {checkOperationRequest,OperationError,writeOperation} from '../api/operations'
import type {OperationCommand,OperationEvent,OperationEventType,OperationTask,OperationVisitDetail} from '../types/operations'
import {operationEventLabel,operationInputIso,operationLocal,operationTaskLabel,operationTime} from '../utils/operationPresentation'
import scene from '../assets/vessel-reference.png'
import '../styles/operations.css'
const props=defineProps<{active:boolean;accountSession:SessionClient}>()
const emit=defineEmits<{appointment:[id:string];anchorage:[id:string];berth:[id:string];changed:[]}>()
const model=useOperations()
const {visits,detail,resources,keyword,task,page,pageSize,selectedId,listLoading,detailLoading,resourcesLoading,listError,detailError,resourcesError}=model
const input=ref(''),composing=ref(false),eventTime=ref(''),reason=ref(''),formError=ref(''),feedback=ref(''),dirty=ref(false),busy=ref(false)
const correction=ref<OperationEvent|null>(null),formBase=ref<OperationVisitDetail|null>(null)
const historyDialog=ref<HTMLDialogElement>(),confirmDialog=ref<HTMLDialogElement>(),timeInput=ref<HTMLInputElement>()
const historyOpen=ref(false),previewOpen=ref(false),expandedEvent=ref('')
const identity=computed(()=>{const u=props.accountSession.session.value?.user;return u?`${u.userId}:${u.roleCode}`:''})
const canWrite=computed(()=>['ADMIN','DISPATCHER','RECORDER'].includes(props.accountSession.session.value?.user?.roleCode??''))
const visit=computed(()=>detail.value?.visit)
const waitingForPlan=computed(()=>visit.value?.taskCode==='ANCHORAGE_LEAVE'&&visit.value.appointmentStatusCode==='APPROVED'&&visit.value.planStatusCode!=='CONFIRMED')
const anchorageInstruction=computed(()=>visit.value?.appointmentStatusCode==='CANCELLED'?'预约已撤销，仍须按现场报告登记离锚':visit.value?.appointmentStatusCode!=='APPROVED'?'申请尚未获批；实际离锚仍可据实登记':waitingForPlan.value?'可在锚地等候时先安排泊位':'按现场报告登记离锚，再继续进港')
const pageCount=computed(()=>Math.max(1,Math.ceil((visits.value?.totalCount??0)/(visits.value?.pageSize??pageSize.value))))
const visibleRange=computed(()=>visits.value?.items.length?`${(visits.value.page-1)*visits.value.pageSize+1}–${(visits.value.page-1)*visits.value.pageSize+visits.value.items.length}`:'0')
const filters: {code:OperationTask|'';label:string}[]=[{code:'',label:'全部'},{code:'ANCHORAGE_LEAVE',label:'待离锚'},{code:'PORT_ENTER',label:'待进港'},{code:'BERTHING',label:'待靠泊'},{code:'UNBERTHING',label:'在泊'},{code:'NEEDS_PLAN',label:'待确认计划'},{code:'COMPLETED',label:'已完成'},{code:'CLOSED',label:'暂停或终止'}]
// 有锚泊经历时，把真实离锚放在进港之前；直进船不显示不存在的锚泊环节。
const steps=computed<{code:OperationEventType;label:string;icon:string}[]>(()=>[
  ...(hasAnchorage.value?[{code:'ANCHORAGE_LEAVE' as const,label:'离锚',icon:'anchor'}]:[]),
  {code:'PORT_ENTER',label:'进港',icon:'ship'},{code:'BERTHING',label:'靠泊',icon:'berth'},{code:'UNBERTHING',label:'离泊',icon:'arrow'},
])
const action=computed(()=>visit.value&&['PORT_ENTER','BERTHING','UNBERTHING'].includes(visit.value.taskCode)?visit.value.taskCode as 'PORT_ENTER'|'BERTHING'|'UNBERTHING':null)
const actionName=computed(()=>action.value?operationEventLabel(action.value).slice(2):'')
const formTitle=computed(()=>correction.value?`更正${operationEventLabel(correction.value.eventTypeCode)}时间`:action.value?`${operationEventLabel(action.value).slice(2)}登记`:visit.value?.taskCode==='COMPLETED'?'本次靠离泊已完成':visit.value?.taskCode==='CLOSED'?(visit.value.appointmentStatusCode==='CANCELLED'?'预约已撤销':'预约待审批'):waitingForPlan.value?'在锚等候安排':visit.value?.taskCode==='ANCHORAGE_LEAVE'?(visit.value.appointmentStatusCode==='APPROVED'?'泊位已安排，待实际离锚':'在锚记录待处理'):'先确认泊位安排')
const latestFact=computed(()=>detail.value?.timeline.slice().sort((a,b)=>Date.parse(b.time)-Date.parse(a.time))[0])
const hasAnchorage=computed(()=>!!visit.value?.queueEntryId||detail.value?.events.some(e=>e.queueEntryId))
const fact=(type:OperationEventType)=>detail.value?.events.filter(e=>e.eventTypeCode===type).sort((a,b)=>Date.parse(b.eventTime)-Date.parse(a.eventTime))[0]
const stepFact=(type:OperationEventType)=>type==='ANCHORAGE_LEAVE'&&visit.value?.taskCode==='ANCHORAGE_LEAVE'?undefined:fact(type)
const eventById=(id:string)=>detail.value?.events.find(e=>e.eventId===id)
interface Preview {id:string;shipName:string;body:OperationCommand;baseline:OperationVisitDetail;oldTime:string|null;label:string;actor:string;epoch:number}
const preview=ref<Preview|null>(null),uncertain=ref(false),retryAllowed=ref(false)
const plannedCheck=computed(()=>{
  const item=preview.value
  if(!item || item.oldTime)return ''
  const plan=item.body.action==='BERTHING'?item.baseline.visit.plannedBerthingAt:item.body.action==='UNBERTHING'?item.baseline.visit.plannedUnberthingAt:null
  if(!plan)return ''
  const crossDay=operationLocal(plan).slice(0,10)!==operationLocal(item.body.eventTime).slice(0,10)
  return `计划${item.body.action==='BERTHING'?'靠泊':'离泊'} ${operationTime(plan)}${crossDay?'，与登记日期不同，请核对现场时间。':''}`
})
let actorEpoch=0
const belongsToSession=(source:Preview)=>source.actor===identity.value&&source.epoch===actorEpoch
let confirmTrigger:HTMLElement|null=null,historyTrigger:HTMLElement|null=null
function touch(){if(!dirty.value){model.suspend();formBase.value=detail.value;dirty.value=true}formError.value=''}
function clearForm(){eventTime.value='';reason.value='';correction.value=null;formBase.value=null;dirty.value=false;formError.value=''}
function adjustTime(minutes?:number){touch();eventTime.value=operationLocal(minutes===undefined?Date.now():Date.parse(operationInputIso(eventTime.value)||new Date().toISOString())+minutes*60000)}
function closeHistory(){historyDialog.value?.close();historyOpen.value=false;historyTrigger?.focus({preventScroll:true})}
async function showHistory(){if(!detail.value)return;historyTrigger=document.activeElement as HTMLElement;historyOpen.value=true;model.suspend();await nextTick();historyDialog.value?.showModal()}
function closePreview(){if(busy.value)return;confirmDialog.value?.close();previewOpen.value=false;if(!uncertain.value){preview.value=null;retryAllowed.value=false}confirmTrigger?.focus({preventScroll:true})}
async function reopenPreview(){if(!preview.value)return;previewOpen.value=true;await nextTick();confirmDialog.value?.showModal()}
function editCorrection(event:OperationEvent){if(!canWrite.value||uncertain.value)return;closeHistory();clearForm();correction.value=event;touch();eventTime.value=operationLocal(event.eventTime);void nextTick(()=>timeInput.value?.focus())}
async function choose(id:string){if(busy.value)return;clearForm();feedback.value='';await model.select(id)}
async function locateAppointment(id:string){if(!identity.value)return;if(selectedId.value!==id||!detail.value)await choose(id)}
function search(){if(composing.value)return;keyword.value=input.value.trim();page.value=1;void model.loadList()}
function filter(code:OperationTask|''){task.value=code;page.value=1;void model.loadList()}
function changePage(offset:number){page.value+=offset;void model.loadList()}
function changePageSize(){page.value=1;void model.loadList()}
function clearSearch(){input.value='';keyword.value='';page.value=1;void model.loadList()}
function navigate(destination:'appointment'|'anchorage'|'berth',id=visit.value?.appointmentId){if(!id||busy.value)return;closeHistory();if(destination==='appointment')emit('appointment',id);else if(destination==='anchorage')emit('anchorage',id);else emit('berth',id)}
function timelineNavigate(item:{eventId:string|null;queueEntryId:string|null;revisionId:string|null}){
  if(item.eventId){const event=detail.value?.events.find(e=>e.eventId===item.eventId);if(event&&canWrite.value&&!uncertain.value){editCorrection(event);return};expandedEvent.value=expandedEvent.value===item.eventId?'':item.eventId;return}
  navigate(item.queueEntryId?'anchorage':item.revisionId?'berth':'appointment')
}
async function buildPreview(){
  if(!canWrite.value||busy.value||uncertain.value||detailLoading.value||!detail.value)return
  formError.value='';const iso=operationInputIso(eventTime.value),base=formBase.value??detail.value
  if(!iso||!Number.isFinite(Date.parse(iso))){formError.value='请填写实际发生时间。';return}
  if(Date.parse(iso)>Date.now()){formError.value='实际发生时间不能晚于此刻。';return}
  if(correction.value&&!reason.value.trim()){formError.value='请填写时间更正原因。';return}
  if(correction.value&&Date.parse(iso)===Date.parse(correction.value.eventTime)){formError.value='更正时间与原时间相同。';return}
  if(!correction.value&&!action.value)return
  if(base.snapshot!==detail.value.snapshot){clearForm();formError.value='记录已变化，请核对最新事实后重新填写。';return}
  const command:OperationCommand={requestKey:crypto.randomUUID(),expectedSnapshot:base.snapshot,action:correction.value?'CORRECT_TIME':action.value!,eventTime:iso,reason:reason.value.trim()}
  if(correction.value)command.eventId=correction.value.eventId
  if(command.action==='BERTHING'&&base.visit.currentRevisionId)command.executedRevisionId=base.visit.currentRevisionId
  if(command.action==='UNBERTHING'&&base.visit.executedRevisionId)command.executedRevisionId=base.visit.executedRevisionId
  preview.value={id:base.visit.appointmentId,shipName:base.visit.shipName,body:command,baseline:base,oldTime:correction.value?.eventTime??null,label:formTitle.value,actor:identity.value,epoch:actorEpoch}
  model.suspend();confirmTrigger=document.activeElement as HTMLElement;previewOpen.value=true;retryAllowed.value=false;await nextTick();confirmDialog.value?.showModal()
}
async function saved(source:Preview){
  uncertain.value=false;retryAllowed.value=false;preview.value=null;confirmDialog.value?.close();previewOpen.value=false;clearForm();model.invalidate();emit('changed')
  feedback.value=source.body.action==='CORRECT_TIME'?'时间更正已保存。':`${operationEventLabel(source.body.action)}已登记。`
  if(props.active&&!document.hidden)await model.refresh()
  if(!belongsToSession(source))return
  if(listError.value||detailError.value||resourcesError.value)feedback.value+='最新页面暂未读取成功，请刷新；无需重复保存。'
}
async function confirm(){
  const source=preview.value;if(!source||busy.value||!belongsToSession(source)||(uncertain.value&&!retryAllowed.value))return
  busy.value=true;formError.value=''
  try{await writeOperation(source.id,source.body,props.accountSession.session.value?.csrfToken??'');if(belongsToSession(source))await saved(source)}
  catch(e){if(!belongsToSession(source))return;formError.value=e instanceof Error?e.message:'登记失败，请核对。'
    if(e instanceof OperationError&&e.uncertain){uncertain.value=true;retryAllowed.value=false}
    else if(e instanceof OperationError&&[409,400].includes(e.status)){preview.value=null;confirmDialog.value?.close();previewOpen.value=false;const message=formError.value;clearForm();model.invalidate();await model.refresh();if(belongsToSession(source))formError.value=message+' 请核对最新事实后重新预览。'}
  }finally{if(belongsToSession(source))busy.value=false}
}
async function reconcile(){
  const source=preview.value;if(!source||busy.value||!belongsToSession(source))return;busy.value=true;formError.value=''
  try{const receipt=await checkOperationRequest(source.body.requestKey);if(!belongsToSession(source))return
    if(receipt){await saved(source);return}
    await model.select(source.id);if(!belongsToSession(source))return
    if(!detail.value){formError.value='尚未查到回执，最新事实也未读到。请再次核对。';return}
    if(detail.value.snapshot!==source.baseline.snapshot){uncertain.value=false;preview.value=null;confirmDialog.value?.close();previewOpen.value=false;clearForm();feedback.value='未查到原请求回执，办理依据已变化。已读取最新事实，请重新核对。';model.invalidate();emit('changed');await model.refresh();return}
    retryAllowed.value=true;formError.value='未查到回执，当前事实未变化。可用原请求重新提交，或返回稍后核对。'
  }catch(e){if(belongsToSession(source))formError.value=e instanceof Error?e.message:'核对失败，请重试读取。'}
  finally{if(belongsToSession(source))busy.value=false}
}
async function refresh(){if(!identity.value||busy.value||uncertain.value)return;if(dirty.value){feedback.value='登记内容尚未提交，取消编辑后可刷新。';return}await model.refresh()}
function invalidate(){model.invalidate();if(!uncertain.value){if(preview.value||dirty.value){closePreview();clearForm();feedback.value='关联记录已变化，请核对最新事实。'}if(props.active&&identity.value)void model.refresh(false)}}
function resetActor(){actorEpoch++;model.clear();historyDialog.value?.close();confirmDialog.value?.close();historyOpen.value=previewOpen.value=false;clearForm();preview.value=null;uncertain.value=retryAllowed.value=busy.value=false;feedback.value='';input.value='';if(identity.value&&props.active)void model.refresh()}
watch(identity,resetActor)
watch(()=>props.active,active=>{if(!active){model.suspend();closeHistory();if(busy.value){confirmDialog.value?.close();previewOpen.value=false}else closePreview()}else if(identity.value&&!dirty.value&&!uncertain.value)void model.refresh(false)},{immediate:true})
function refreshIfIdle(){if(props.active&&!document.hidden&&identity.value&&!dirty.value&&!busy.value&&!uncertain.value&&!historyOpen.value&&!previewOpen.value&&!listLoading.value&&!detailLoading.value&&!resourcesLoading.value)void model.refresh(false)}
function visibilityChanged(){if(document.hidden)model.suspend();else refreshIfIdle()}
const poll=setInterval(refreshIfIdle,30000);document.addEventListener('visibilitychange',visibilityChanged)
onScopeDispose(()=>{clearInterval(poll);document.removeEventListener('visibilitychange',visibilityChanged);historyDialog.value?.close();confirmDialog.value?.close()})
defineExpose({refresh,invalidate,locateAppointment,readLoading:computed(()=>listLoading.value||detailLoading.value||resourcesLoading.value)})
</script>
<template>
<section class="operations-workspace" :hidden="!active" aria-label="进港与靠离泊工作区">
  <div v-if="!identity" class="op-empty glass-panel"><PortIcon name="document" :size="36"/><h2>进港与靠离泊</h2><p>请在账号区登录后继续。</p></div>
  <template v-else>
    <header class="op-heading"><h2>进港与靠离泊</h2><span v-if="!canWrite" class="op-muted">只读查看</span><p v-if="feedback" role="status">{{feedback}}<button class="icon-button" aria-label="关闭登记反馈" @click="feedback=''"><PortIcon name="close" :size="14"/></button></p><button v-if="uncertain&&!previewOpen" class="button" @click="reopenPreview">核对未确认的登记</button></header>
    <div class="op-workspace">
      <section class="op-docket glass-panel" aria-label="船舶清单" :aria-busy="listLoading">
        <header><h3>船舶清单</h3><span>{{visits?.totalCount??'—'}} 艘次</span></header>
        <form class="op-search" @submit.prevent="search"><PortIcon name="search" :size="17"/><input v-model="input" type="search" aria-label="查找作业到访" placeholder="船名 / 到访编号" @compositionstart="composing=true" @compositionend="composing=false"/><button type="submit">查询</button></form>
        <div class="op-filters" role="group" aria-label="下一动作筛选"><button v-for="filterItem in filters" :key="filterItem.code" :aria-pressed="task===filterItem.code" @click="filter(filterItem.code)">{{filterItem.label}}</button></div>
        <div v-if="keyword" class="op-applied-query"><span :title="keyword">关键词：{{keyword}}</span><button class="icon-button" aria-label="清除作业关键词" @click="clearSearch"><PortIcon name="close" :size="14"/></button></div>
        <div class="op-tasks" :inert="listLoading||busy||undefined">
          <div v-if="listError" class="op-empty"><p role="alert">{{listError}}</p><button class="button" @click="model.loadList">重试清单</button></div>
          <p v-else-if="listLoading&&!visits" class="op-list-empty" role="status">正在读取船舶清单…</p>
          <button v-for="item in visits?.items" v-else :key="item.appointmentId" class="op-task" :aria-pressed="selectedId===item.appointmentId" @click="choose(item.appointmentId)"><strong><PortIcon name="ship" :size="20"/>{{item.shipName}}</strong><small :title="item.callNo">{{item.callNo}}</small><span><b>{{operationTaskLabel(item.taskCode)}}</b><span>{{item.berthName??item.anchorageName??'未安排泊位'}}</span></span></button>
          <p v-if="!listError&&!listLoading&&visits&&!visits.items.length" class="op-list-empty">没有符合条件的到访</p>
        </div>
        <footer class="op-pagination"><button class="icon-button" aria-label="上一页作业到访" :disabled="page<=1||listLoading" @click="changePage(-1)"><PortIcon name="left" :size="16"/></button><span class="op-range" :title="`第${page}页，共${pageCount}页`">{{visibleRange}}</span><button class="icon-button" aria-label="下一页作业到访" :disabled="page>=pageCount||listLoading" @click="changePage(1)"><PortIcon name="right" :size="16"/></button><select v-model.number="pageSize" aria-label="每页船舶数量" :disabled="listLoading" @change="changePageSize"><option :value="10">10条/页</option><option :value="20">20条/页</option><option :value="50">50条/页</option></select></footer>
      </section>
      <div v-if="detail&&visit" class="op-selected" :aria-busy="detailLoading">
        <section class="op-identity glass-panel"><img :src="scene" alt=""/><div class="op-identity-copy"><h2 :title="visit.shipName">{{visit.shipName}}</h2><span :title="visit.callNo">{{visit.callNo}}</span><nav aria-label="本次到访关联记录"><button @click="navigate('appointment')">进港预约 <PortIcon name="arrow" :size="14"/></button><button v-if="hasAnchorage" @click="navigate('anchorage')">锚地停留 <PortIcon name="arrow" :size="14"/></button><button v-if="visit.berthPlanId" @click="navigate('berth')">泊位安排 <PortIcon name="arrow" :size="14"/></button></nav></div></section>
        <div class="op-handling">
          <section class="op-registration glass-panel" aria-labelledby="op-action-title">
            <header><h3 id="op-action-title">{{formTitle}}</h3><button v-if="correction||dirty" class="op-link" :disabled="busy||uncertain" @click="clearForm();model.refresh(false)">取消编辑</button></header>
            <div class="op-route" aria-label="实际作业进展"><div v-for="step in steps" :key="step.code" :class="{done:!!stepFact(step.code),current:visit.taskCode===step.code}"><span class="op-orb"><PortIcon :name="step.icon" :size="21"/></span><strong>{{step.label}}</strong><time>{{stepFact(step.code)?operationTime(stepFact(step.code)?.eventTime).slice(5,16):'未登记'}}</time></div></div>
            <form v-if="canWrite&&(action||correction)" class="op-entry" @submit.prevent="buildPreview">
              <div v-if="correction" class="op-original"><span>原时间</span><strong>{{operationTime(correction.eventTime)}}</strong></div>
              <label for="op-time">{{correction?'更正后时间':`实际${actionName}时间`}} <span>北京时间</span></label>
              <div class="op-time-entry"><input id="op-time" ref="timeInput" v-model="eventTime" type="datetime-local" step="1" required :disabled="busy||uncertain||detailLoading" @input="touch"/><button type="button" class="button" :disabled="busy||uncertain" @click="adjustTime()">此刻</button></div>
              <div class="op-quick"><button type="button" :disabled="busy||uncertain" @click="adjustTime(-5)">往前5分钟</button><button type="button" :disabled="busy||uncertain" @click="adjustTime(5)">往后5分钟</button></div>
              <label for="op-reason">{{correction?'更正原因':'备注'}} <span v-if="!correction">选填</span></label><input id="op-reason" v-model="reason" :required="!!correction" maxlength="200" :disabled="busy||uncertain" @input="touch"/>
              <footer><p v-if="formError&&!previewOpen" class="op-error" role="alert">{{formError}}</p><span v-if="action==='UNBERTHING'&&!correction" class="op-muted">离泊后结束本次到访</span><button class="button button-primary" type="submit" :disabled="busy||uncertain||detailLoading">{{correction?'核对更正时间':`核对${actionName}时间`}}<PortIcon name="arrow" :size="16"/></button></footer>
            </form>
            <div v-else class="op-blocked"><template v-if="visit.taskCode==='COMPLETED'"><PortIcon name="ship" :size="36"/><p>实际离泊 {{operationTime(visit.unberthedAt)}}</p><button class="button" @click="showHistory">查看完整记录</button></template><template v-else-if="visit.taskCode==='ANCHORAGE_LEAVE'"><p>{{visit.anchorageName}} · {{anchorageInstruction}}</p><button v-if="waitingForPlan" class="button button-primary" @click="navigate('berth')">查看泊位安排<PortIcon name="arrow" :size="16"/></button><button class="button" :class="{'button-primary':!waitingForPlan}" @click="navigate('anchorage')">前往离锚登记<PortIcon name="arrow" :size="16"/></button></template><template v-else-if="visit.taskCode==='NEEDS_PLAN'"><p>尚无适用的确认计划</p><button class="button button-primary" @click="navigate('berth')">查看泊位安排<PortIcon name="arrow" :size="16"/></button></template><template v-else-if="visit.taskCode==='CLOSED'"><p>{{visit.appointmentStatusCode==='CANCELLED'?'本次申请已撤销，保留实际事实历史':'本次申请待审批，暂停后续登记'}}</p><button class="button" @click="navigate('appointment')">查看预约</button></template><template v-else><p>当前账号可查看实际记录</p><button class="button" @click="showHistory">查看完整记录</button></template></div>
          </section>
          <aside class="op-support glass-panel" aria-label="占用与计划核对">
            <section class="op-occupancy" :aria-busy="resourcesLoading"><header><h3>实际泊位占用</h3></header><div v-if="resourcesError" class="op-error" role="alert">{{resourcesError}}<button class="op-link" @click="model.loadResources">重试</button></div><div v-else class="op-berths"><button v-for="resource in resources" :key="resource.berthId" :class="{occupied:!!resource.appointmentId,selected:resource.appointmentId===selectedId}" :disabled="!resource.appointmentId||busy" @click="resource.appointmentId&&choose(resource.appointmentId)"><span>{{resource.berthName}}</span><strong v-if="resource.shipName"><PortIcon name="ship" :size="19"/>{{resource.shipName}}</strong><small v-else>{{resource.statusCode==='AVAILABLE'?'暂无实际占用':resource.statusCode==='MAINTENANCE'?'维护中':'暂无实际占用'}}</small></button><p v-if="resources&&!resources.length" class="op-muted">暂无泊位资料</p></div></section>
            <section class="op-comparison"><header><h3>计划与实际</h3><button v-if="visit.berthPlanId" class="op-link" @click="navigate('berth')">查看计划</button></header><div v-for="(pair,index) in [{plan:visit.plannedBerthingAt,actual:visit.berthedAt},{plan:visit.plannedUnberthingAt,actual:visit.unberthedAt}]" :key="index"><strong>{{index?'离泊':'靠泊'}}</strong><dl><dt>计划</dt><dd>{{pair.plan?operationTime(pair.plan).slice(5,16):'未安排'}}</dd><dt>实际</dt><dd>{{pair.actual?operationTime(pair.actual).slice(5,16):'未登记'}}</dd></dl></div><details v-if="detail.impactedPlans.length"><summary>受影响安排 · {{detail.impactedPlans.length}}项</summary><button v-for="affected in detail.impactedPlans" :key="affected.appointmentId" class="op-impact" @click="navigate('berth',affected.appointmentId)">{{affected.shipName}} · {{affected.berthName}}<br/>{{operationTime(affected.plannedBerthingAt)}}</button></details></section>
          </aside>
        </div>
        <section class="op-history-strip glass-panel"><div><h3>到访记录</h3><p v-if="latestFact">{{latestFact.label}} <time>{{operationTime(latestFact.time)}}</time></p><p v-else>尚无实际记录</p></div><button class="op-link" @click="showHistory">完整时间线 <PortIcon name="arrow" :size="17"/></button></section>
      </div>
      <div v-else class="op-empty glass-panel"><PortIcon name="document" :size="34"/><p :role="detailError?'alert':undefined">{{detailError||(detailLoading?'正在读取本次到访…':'选择船舶查看本次到访')}}</p><button v-if="detailError" class="button" @click="model.select(selectedId)">重试详情</button></div>
    </div>
  </template>
  <dialog ref="confirmDialog" class="op-dialog" aria-labelledby="op-confirm-title" @cancel.prevent="closePreview"><template v-if="preview"><header><h2 id="op-confirm-title">{{preview.label}}确认</h2><button class="icon-button" :disabled="busy" aria-label="关闭登记确认" @click="closePreview"><PortIcon name="close"/></button></header><strong class="op-dialog-ship">{{preview.shipName}}</strong>
    <dl class="op-confirm-facts"><dt>本次到访</dt><dd>{{preview.baseline.visit.callNo}}</dd><template v-if="preview.oldTime"><dt>原时间</dt><dd>{{operationTime(preview.oldTime)}}</dd></template><dt>{{preview.oldTime?'更正后':'实际时间'}}</dt><dd>{{operationTime(preview.body.eventTime)}}</dd><template v-if="preview.baseline.visit.berthName"><dt>泊位</dt><dd>{{preview.baseline.visit.berthName}}</dd></template><template v-if="preview.body.reason"><dt>{{preview.oldTime?'更正原因':'备注'}}</dt><dd>{{preview.body.reason}}</dd></template></dl>
    <p v-if="plannedCheck" class="op-muted">{{plannedCheck}}</p>
    <p v-if="formError" class="op-error" role="alert">{{formError}}</p><footer><button class="button" :disabled="busy" @click="closePreview">{{uncertain?'稍后核对':'返回修改'}}</button><button v-if="uncertain" class="button" :disabled="busy" @click="reconcile">{{busy?'正在核对…':'只读核对结果'}}</button><button v-if="!uncertain||retryAllowed" class="button button-primary" :disabled="busy" @click="confirm">{{busy?'正在保存…':retryAllowed?'用原请求重试':preview.oldTime?'确认更正':`确认${operationEventLabel(preview.body.action as OperationEventType).slice(2)}`}}</button></footer></template></dialog>
  <dialog ref="historyDialog" class="op-dialog op-history-dialog" aria-labelledby="op-history-title" @cancel.prevent="closeHistory"><header><h2 id="op-history-title">{{visit?.shipName}} · 完整到访记录</h2><button class="icon-button" aria-label="关闭完整时间线" @click="closeHistory"><PortIcon name="close"/></button></header><ol class="op-full-timeline"><li v-for="entry in detail?.timeline" :key="entry.key" :data-event="entry.eventId||undefined"><div><strong>{{entry.label}}</strong><time>{{operationTime(entry.time)}}</time><span v-if="entry.actorName">{{entry.actorName}}</span><p v-if="entry.eventId&&(eventById(entry.eventId)?.remark||expandedEvent===entry.eventId)" class="op-fact-meta">{{eventById(entry.eventId)?.remark||'无备注'}}<template v-if="eventById(entry.eventId)?.executedRevisionId"> · 执行版本 {{eventById(entry.eventId)?.executedRevisionId}}</template></p></div><button class="op-link" :disabled="!!entry.eventId&&canWrite&&uncertain" @click="timelineNavigate(entry)">{{entry.eventId?(canWrite?'更正时间':'查看事实'):entry.revisionId?'查看计划':'查看记录'}}</button></li></ol><h3 v-if="detail?.corrections.length">时间更正记录</h3><article v-for="change in detail?.corrections" :key="change.auditId" class="op-correction"><strong>{{operationEventLabel(change.eventTypeCode)}}</strong><p><del>{{operationTime(change.beforeTime)}}</del> → {{operationTime(change.afterTime)}}</p><p>{{change.reason}}</p><span>{{change.actorName}} · {{operationTime(change.correctedAt)}}</span></article><footer><button class="button" @click="closeHistory">返回登记</button></footer></dialog>
</section>
</template>

