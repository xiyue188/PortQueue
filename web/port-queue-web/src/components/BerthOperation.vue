<script setup lang="ts">
// 同一表单承接按钮与拖动；保存候选不替换正式安排，网络不确定时按请求键核对。
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import type { SessionClient } from '../composables/useSession'
import type { BerthSchedule, BerthVisitDetail } from '../types/berth'
import { BerthWriteError, checkBerthRequest, writeBerth, type BerthWriteBody, type BerthWriteResult } from '../api/berthOperations'
import { BerthReadError, fetchBerthSchedule, fetchBerthVisit } from '../api/berths'
import { arrangementIssue, findBerthWindow, latestRevision, resourceIssue, searchStart, type BerthOperationMode, type BerthProposal } from '../utils/berthPlanning'
import { formatDate } from '../utils/appointmentPresentation'
import PortIcon from './PortIcon.vue'
const props = defineProps<{accountSession:SessionClient;active:boolean;schedule:BerthSchedule|null}>()
const emit = defineEmits<{saved:[id:string,message:string,plannedStart?:string];refresh:[]}>()
const dialog = ref<HTMLDialogElement>(), form = ref<HTMLFormElement>(), opened = ref(false)
const target = ref<BerthVisitDetail>(), mode = ref<BerthOperationMode>('draft')
const berth = ref(''), from = ref(''), to = ref(''), reason = ref(''), error = ref(''), checked = ref('')
const busy = ref(false), uncertain = ref(false), conflict = ref(false), windowMessage = ref('')
const checkedMissing = ref(false)
const current = computed(() => target.value?.versions.find(v => v.isCurrent))
const latest = computed(() => target.value ? latestRevision(target.value) : undefined)
const editing = computed(() => mode.value === 'draft' || mode.value === 'adjustments')
const executing = computed(() => target.value?.planStatusCode === 'EXECUTING')
const title = computed(() => ({draft:target.value?.canRecompile?'重新编制泊位计划':current.value?'编辑草稿':'编制泊位计划',adjustments:executing.value?'延期离泊':'调整泊位安排',confirm:'确认泊位安排',cancel:'取消泊位计划'}[mode.value]))
const identity = computed(() => {const user=props.accountSession.session.value?.user;return user?`${user.userId}:${user.roleCode}`:''})
const permitted = computed(() => ['ADMIN','DISPATCHER'].includes(props.accountSession.session.value?.user?.roleCode ?? ''))
const local = (time:string) => new Date(Date.parse(time)+8*3600_000).toISOString().slice(0,19)
const iso = (time:string) => `${time.length===16?time+':00':time}+08:00`
const previewTime = (time:string) => Number.isFinite(Date.parse(time))?formatDate(time):'—'
const proposal = computed<BerthProposal>(() => ({berthId:berth.value,plannedBerthingAt:iso(from.value),plannedUnberthingAt:iso(to.value)}))
const searching = ref(false), searched = ref<BerthSchedule>()
let search:AbortController|undefined
const source = computed(()=>searched.value ?? props.schedule)
const warning = computed(() => source.value && target.value && from.value && to.value && mode.value !== 'cancel' ? arrangementIssue(source.value,target.value,proposal.value) : '')
const notice = computed(()=>{
  if(!target.value || !source.value || mode.value==='cancel' || executing.value || !from.value) return ''
  const previous=source.value.occupancies.find(o=>o.berthId===berth.value && o.appointmentId!==target.value?.appointmentId && !o.actualUnberthingAt)
  return [Date.parse(proposal.value.plannedBerthingAt)<Date.parse(target.value.requestedArrivalAt)?'计划早于申请到港，请核对日期。':'',
    previous?`${previous.shipName}仍在泊，可排后续计划，实际靠泊前须确认前船已离泊。`:''].join('')
})
const qualificationError = computed(()=>{const r=props.schedule?.resources.find(r=>r.berthId===berth.value);return target.value&&r?resourceIssue(r,target.value):'请选择泊位'})
let trigger:HTMLElement|null=null, generation=0
let pending:{id:string;body:BerthWriteBody;mode:BerthOperationMode}|undefined
function resume() {opened.value=true;dialog.value?.showModal()}
async function open(kind:BerthOperationMode,visit:BerthVisitDetail,drop?:BerthProposal) {
  if (!permitted.value || busy.value) return
  if (uncertain.value && pending) {resume();return}
  target.value=JSON.parse(JSON.stringify(visit));mode.value=kind;error.value='';checked.value='';conflict.value=false;checkedMissing.value=false;windowMessage.value='';reason.value='';pending=undefined
  // 实际已开始时只能延长生效安排，不能沿用执行前未确认的调泊候选。
  const selected = executing.value && kind === 'adjustments' ? current.value : latest.value ?? current.value
  stopSearch(); searched.value=undefined
  const initial = drop ?? (visit.canRecompile ? undefined : selected)
  const start=searchStart(visit)
  berth.value=initial?.berthId ?? ''
  from.value=local(initial?.plannedBerthingAt ?? new Date(start).toISOString())
  to.value=local(initial?.plannedUnberthingAt ?? new Date(start+visit.estimatedOperationHours*3600_000).toISOString())
  trigger=document.activeElement as HTMLElement;resume();await nextTick();dialog.value?.querySelector<HTMLElement>('select,input,textarea')?.focus()
  if(!initial && opened.value && editing.value)await findWindow()
}
function stopSearch(){search?.abort();search=undefined;searching.value=false}
function close(force=false) {if (!force && busy.value)return;stopSearch();opened.value=false;dialog.value?.close();trigger?.focus({preventScroll:true})}
watch([from,to,berth],()=>{windowMessage.value='';error.value=''}, {flush:'sync'})
async function findWindow() {
  const visit=target.value
  if (!visit || searching.value || busy.value || !editing.value || executing.value) return
  const preferred=Date.parse(proposal.value.plannedBerthingAt)
  const duration=Date.parse(proposal.value.plannedUnberthingAt)-preferred
  windowMessage.value='';error.value=''
  if(!Number.isFinite(duration)||duration<=0){error.value='请填写有效的靠离泊时间，离泊须晚于靠泊。';return}
  if(duration>48*3600_000){error.value='全港查找限连续 48 小时，较长作业请手动安排。';return}
  const start=searchStart(visit,preferred), end=start+48*3600_000
  const request=new AbortController();search=request;searching.value=true
  try {
    const result=await fetchBerthSchedule(new Date(start).toISOString(),new Date(end).toISOString(),request.signal)
    if(request.signal.aborted)return
    searched.value=result
    const found=findBerthWindow(result,visit,start,duration)
    const scope=`全港 ${result.resources.length} 个泊位 · ${local(result.from).slice(5,16).replace('T',' ')} 起 48 小时`
    if(!found){windowMessage.value=`${scope}，未找到连续空档。请调整靠离泊时间。`;return}
    berth.value=found.berthId;from.value=local(found.plannedBerthingAt);to.value=local(found.plannedUnberthingAt)
    windowMessage.value=`${scope} · 已选 ${result.resources.find(r=>r.berthId===found.berthId)?.name}`
  }catch(e){
    if(request.signal.aborted)return
    error.value=e instanceof BerthReadError?e.message:'未能读取全港排期，请重试。'
    if(e instanceof BerthReadError && e.status===401)await props.accountSession.refresh()
  }finally{if(search===request)stopSearch()}
}
function saved(result:BerthWriteResult) {
  const message = result.unchanged ? '安排未变化，未新增版本。' : mode.value==='cancel' ? '计划已取消，原版本保留。' : mode.value==='confirm' ? '安排已确认生效。' : mode.value==='adjustments' ? '调整已保存，确认后生效。' : '泊位草稿已保存。'
  uncertain.value=false;pending=undefined;close(true);emit('saved',result.appointmentId,message,mode.value==='cancel'?undefined:proposal.value.plannedBerthingAt)
}
async function submit() {
  if (!target.value || busy.value || searching.value || uncertain.value || conflict.value || !permitted.value || !form.value?.reportValidity())return
  if(mode.value!=='cancel' && qualificationError.value){error.value=qualificationError.value;return}
  if (editing.value && (!Number.isFinite(Date.parse(proposal.value.plannedBerthingAt)) || Date.parse(proposal.value.plannedUnberthingAt)<=Date.parse(proposal.value.plannedBerthingAt))) {error.value='计划离泊须晚于计划靠泊。';return}
  if (mode.value!=='confirm' && !reason.value.trim()) {error.value='请填写原因。';return}
  const body:BerthWriteBody={requestKey:crypto.randomUUID(),expectedPlanStatusCode:target.value.planStatusCode,expectedCurrentRevisionId:current.value?.revisionId??null,expectedLatestRevisionId:latest.value?.revisionId??null,
    ...(editing.value?{...proposal.value,reason:reason.value.trim()}:mode.value==='confirm'?{revisionId:latest.value?.revisionId}:{reason:reason.value.trim()})}
  pending={id:target.value.appointmentId,body,mode:mode.value};busy.value=true;error.value='';const token=generation
  try {const result=await writeBerth(pending.id,pending.mode,body,props.accountSession.session.value?.csrfToken??'');if(token===generation)saved(result)}
  catch(failure) {
    if(token!==generation)return
    error.value=failure instanceof Error?failure.message:'保存结果未确认。'
    uncertain.value=!(failure instanceof BerthWriteError)||failure.uncertain
    conflict.value=failure instanceof BerthWriteError&&failure.code==='BERTH_VERSION_CHANGED'
    if(failure instanceof BerthWriteError&&([401,403].includes(failure.status)||failure.code==='INVALID_CSRF_TOKEN')) await props.accountSession.refresh()
  }finally{if(token===generation)busy.value=false}
}
async function reconcile() {
  if(!pending||busy.value)return
  busy.value=true;checked.value='';const token=generation
  try {
    if(uncertain.value) {
      const result=await checkBerthRequest(pending.body.requestKey);if(token!==generation)return
      if(result){saved(result);return}
      checked.value='当前未查到提交记录。可返回编辑，核对最新版本后再保存。';checkedMissing.value=true
    }else if(conflict.value){
      const result=await fetchBerthVisit(pending.id,new AbortController().signal);if(token!==generation)return
      target.value=result;conflict.value=false;error.value='记录已更新，请核对当前版本后重新办理。';checked.value='';emit('refresh')
      // 状态可能已进入执行/完成。退出过期表单，重新从最新详情选择合法操作。
      close(true)
    }
  }catch(failure){if(token===generation)checked.value=failure instanceof Error?failure.message:'暂时无法核对，请稍后重试。'}
  finally{if(token===generation)busy.value=false}
}
async function returnToEdit(){
  if(!pending||busy.value)return
  busy.value=true;const token=generation
  try{
    const fresh=await fetchBerthVisit(pending.id,new AbortController().signal);if(token!==generation)return
    const changed=target.value?.planStatusCode!==fresh.planStatusCode || pending.body.expectedCurrentRevisionId!==(fresh.versions.find(v=>v.isCurrent)?.revisionId??null) || pending.body.expectedLatestRevisionId!==(latestRevision(fresh)?.revisionId??null)
    target.value=fresh;uncertain.value=false;checkedMissing.value=false;pending=undefined;error.value='';checked.value='';emit('refresh')
    // 同状态也可能出现新候选。旧预览不能确认新版本，基准变化即重新选择办理。
    if(changed)close(true)
  }catch{if(token===generation)checked.value='最新记录暂未读取成功，请稍后再试。'}finally{if(token===generation)busy.value=false}
}
function reset(){generation++;busy.value=false;uncertain.value=false;pending=undefined;close(true)}
watch(identity,reset);watch(()=>props.active,value=>{if(!value)close(true)});onScopeDispose(reset)
defineExpose({open,busy,opened})
</script>
<template>
  <div v-if="uncertain && !opened && active" class="bp-feedback" role="status"><span>{{ target?.shipName }}的保存结果待核对</span><button class="button" @click="resume">核对原操作</button></div>
  <dialog ref="dialog" class="bp-dialog bp-operation" aria-labelledby="bp-operation-title" @cancel.prevent="close()">
    <header><h2 id="bp-operation-title">{{ title }}</h2><button class="icon-button" :disabled="busy" aria-label="关闭泊位办理" @click="close()"><PortIcon name="close"/></button></header>
    <p class="bp-operation-ship"><PortIcon name="ship" :size="28"/><strong>{{ target?.shipName }}</strong><span>{{ target?.callNo }}</span><span v-if="target && mode!=='cancel'">申请到港 {{ formatDate(target.requestedArrivalAt) }}</span></p>
    <form ref="form" @submit.prevent="submit">
      <fieldset :disabled="busy || searching || uncertain || conflict">
        <div v-if="editing" class="bp-operation-fields">
          <label>泊位<select v-model="berth" required :disabled="executing"><option disabled value="">请选择泊位</option><option v-for="r in schedule?.resources" :key="r.berthId" :value="r.berthId" :disabled="!!target && !!resourceIssue(r,target)">{{ r.name }}{{ target && resourceIssue(r,target) ? '（不适用）' : '' }}</option></select></label>
          <button v-if="!executing" type="button" class="bp-quiet bp-window" @click="findWindow">{{ searching?'正在查找…':'全港找空档' }} <PortIcon name="search" :size="16"/></button>
          <label>计划靠泊（北京时间）<input v-model="from" type="datetime-local" step="1" required :disabled="executing"/></label>
          <label>计划离泊（北京时间）<input v-model="to" type="datetime-local" step="1" required/></label>
        </div>
        <div v-if="mode !== 'cancel'" class="bp-change-preview">
          <div v-if="current && editing"><small>{{ target?.canRecompile ? '取消前安排' : current.confirmedAt ? '当前生效' : '原草稿' }} · V{{ current.versionNo }}</small><strong>{{ schedule?.resources.find(r=>r.berthId===current?.berthId)?.name }}</strong><span>{{ formatDate(current.plannedBerthingAt) }} → {{ formatDate(current.plannedUnberthingAt) }}</span></div>
          <div><small>{{ mode==='confirm'?'即将生效':mode==='adjustments'?'调整预览':'草稿预览' }}</small><strong>{{ schedule?.resources.find(r=>r.berthId===berth)?.name }}</strong><span>{{ previewTime(proposal.plannedBerthingAt) }} → {{ previewTime(proposal.plannedUnberthingAt) }}</span></div>
        </div>
        <p v-if="mode === 'adjustments'" class="bp-operation-note">保存后等待确认，当前安排继续生效。</p>
        <p v-if="mode === 'cancel'" class="bp-operation-note">取消后释放计划窗口；已登记的锚地停留和历史版本保留。</p>
        <label v-if="mode !== 'confirm'" class="bp-reason">{{ mode==='draft'?'编制说明':'原因' }}<textarea v-model="reason" rows="2" maxlength="500" required></textarea></label>
      </fieldset>
      <p v-if="warning" class="bp-operation-warning">{{ warning }}{{ editing && !qualificationError ? '；可保存为待确认版本，正式确认前须处理。' : '' }}</p>
      <p v-else-if="notice" class="bp-operation-warning">{{notice}}</p>
      <p v-if="windowMessage" class="bp-operation-note" role="status">{{ windowMessage }}</p>
      <p v-if="error" class="bp-operation-error" role="alert">{{ error }}</p><p v-if="checked" class="bp-operation-note" role="status">{{ checked }}</p>
      <footer><button type="button" class="button" :disabled="busy" @click="close()">{{ uncertain?'稍后核对':'返回' }}</button><button v-if="uncertain && checkedMissing" type="button" class="button" :disabled="busy" @click="returnToEdit">返回编辑</button><button v-if="uncertain || conflict" type="button" class="button button-primary" :disabled="busy" @click="reconcile">{{ busy?'正在核对…':'核对最新记录' }}</button><button v-else type="submit" class="button button-primary" :disabled="busy || searching || (mode!=='cancel' && !!qualificationError)">{{ busy?'正在保存…':mode==='confirm'?'确认生效':mode==='cancel'?'确认取消':mode==='adjustments'?'保存调整':'保存草稿' }}</button></footer>
    </form>
  </dialog>
</template>
