<script setup lang="ts">
// 登记抽屉与提交确认共用工作区会话；已确认写入与后续刷新分开处理。
import { computed, nextTick, reactive, ref, watch } from 'vue'
import type { AppointmentDetail, AppointmentLifecycleImpact as LifecycleImpact, AppointmentResubmission } from '../types/appointment'
import type { SessionClient } from '../composables/useSession'
import { fetchAppointment, fetchAppointmentImpact, findAppointmentLifecycleReceipt } from '../api/appointments'
import { formatDate } from '../utils/appointmentPresentation'
import AppointmentLifecycleImpact from './AppointmentLifecycleImpact.vue'
import ReferenceSelect, { type ReferenceOption } from './ReferenceSelect.vue'
import PortIcon from './PortIcon.vue'
const props = defineProps<{ accountSession: SessionClient; item?: AppointmentDetail }>()
const emit = defineEmits<{ saved: [id: string, status: string, operation?: 'cancel' | 'change']; reconcile: [id: string] }>()
const allowed = computed(() => !!props.accountSession.session.value?.permissions.canRegisterAppointment)
const drawer = ref<HTMLDialogElement>(), confirmation = ref<HTMLDialogElement>(), form = ref<HTMLFormElement>()
const ship = ref<ReferenceOption | null>(null), previous = ref<ReferenceOption | null>(null), next = ref<ReferenceOption | null>(null)
const busy = ref(false), error = ref(''), uncertain = ref(false), mode = ref<'create' | 'edit' | 'resubmit' | 'cancel' | 'change'>('create')
const fields = reactive({ requestedArrivalAt: '', requestedDepartureAt: '', plannedArrivalAt: '', plannedDepartureAt: '', cargoTeu: '', cargoWeightT: '', estimatedOperationHours: '', declaredDraftM: '', priorityLevel: '3', dangerousGoodsFlag: false, specialRequirement: '' })
const target = ref<AppointmentDetail>()
const resubmitting = computed(() => mode.value === 'resubmit')
const changing = computed(() => mode.value === 'change')
const cancelling = computed(() => mode.value === 'cancel')
const lifecycle = computed(() => changing.value || cancelling.value)
const lifecycleMode = () => cancelling.value ? 'cancel' as const : changing.value ? 'change' as const : undefined
const canExit = computed(() => !busy.value && (!uncertain.value || resubmitting.value || lifecycle.value))
const title = computed(() => changing.value ? '变更并提请复审' : resubmitting.value ? '更正并重新申报' : mode.value === 'create' ? '登记进港预约' : '编辑预约草稿')
const confirmTitle = computed(() => cancelling.value ? '撤销预约' : changing.value ? '确认变更并提请复审' : resubmitting.value ? '确认重新申报' : '提交审核')
const reason = ref('')
const impact = ref<LifecycleImpact>()
const changes = ref<Array<{ label: string; before: string; after: string }>>([])
const availableImpact = ref<LifecycleImpact>()
const eligibilityError = ref(false)
const userId = computed(() => props.accountSession.session.value?.user?.userId)
const eligibleItem = computed(() => allowed.value && props.item && !['CANCELLED', 'COMPLETED'].includes(props.item.appointmentStatusCode) ? props.item : undefined)
const markEligibility = ref(0)
const parked = ref(false)
let actor: string | undefined
let submittedBody: string | undefined
let requestKey = '', pendingRequest: { path: string; method: string; body: object } | undefined
let resultUnknown = false
let returnFocus: HTMLElement | null = null
const local = (value: string | null) => value ? new Date(Date.parse(value) + 8 * 3600_000).toISOString().slice(0, 19) : ''
const iso = (value: string) => `${value.length === 16 ? value + ':00' : value}+08:00`
watch([eligibleItem, userId, markEligibility], async ([item], _, onCleanup) => {
  availableImpact.value = undefined
  eligibilityError.value = false
  if (!item) return
  const request = new AbortController()
  onCleanup(() => request.abort())
  try {
    const preview = await fetchAppointmentImpact(item.appointmentId, AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]))
    if (!request.signal.aborted) availableImpact.value = preview
  } catch {
    if (!request.signal.aborted) eligibilityError.value = true
  }
}, { immediate: true })

watch(userId, id => {
  if (id === actor || !lifecycle.value) return
  parked.value = false
  uncertain.value = false
  pendingRequest = undefined
  submittedBody = undefined
  impact.value = undefined
  reason.value = ''
  drawer.value?.close()
  confirmation.value?.close()
})
function fill(item?: AppointmentDetail) {
  target.value = item; ship.value = item ? { id: item.shipId, name: item.shipName, detail: `IMO ${item.imoNo}`, maxDraftM: item.maxDraftM } : null
  previous.value = item?.previousPortId ? { id: item.previousPortId, name: item.previousPortName ?? '', detail: '', maxDraftM: null } : null
  next.value = item?.nextPortId ? { id: item.nextPortId, name: item.nextPortName ?? '', detail: '', maxDraftM: null } : null
  Object.assign(fields, { requestedArrivalAt: local(item?.requestedArrivalAt ?? null), requestedDepartureAt: local(item?.requestedDepartureAt ?? null), plannedArrivalAt: local(item?.plannedArrivalAt ?? null), plannedDepartureAt: local(item?.plannedDepartureAt ?? null), cargoTeu: item?.cargoTeu?.toString() ?? '', cargoWeightT: item?.cargoWeightT?.toString() ?? '', estimatedOperationHours: item?.estimatedOperationHours.toString() ?? '', declaredDraftM: item?.declaredDraftM.toString() ?? '', priorityLevel: item?.priorityLevel.toString() ?? '3', dangerousGoodsFlag: item?.dangerousGoodsFlag ?? false, specialRequirement: item?.specialRequirement ?? '' })
}
async function open(item?: AppointmentDetail) {
  if (!allowed.value || busy.value || parked.value) return
  returnFocus = document.activeElement as HTMLElement
  mode.value = item?.appointmentStatusCode === 'REJECTED' ? 'resubmit' : item ? 'edit' : 'create'
  requestKey = crypto.randomUUID(); fill(item)
  resultUnknown = false
  error.value = ''; uncertain.value = false; pendingRequest = undefined; drawer.value?.showModal()
  await nextTick(); document.getElementById('registration-ship')?.focus()
}
async function nextVisit() {
  const previous=props.item
  if(!previous||previous.appointmentStatusCode!=='COMPLETED'||!allowed.value||busy.value||parked.value||drawer.value?.open)return
  // Reuse reference data and declaration values, never old dates, status, request keys or visit IDs.
  await open()
  if(!drawer.value?.open)return
  ship.value={id:previous.shipId,name:previous.shipName,detail:`IMO ${previous.imoNo??''}`,maxDraftM:previous.maxDraftM}
  fields.declaredDraftM=String(previous.declaredDraftM)
  fields.estimatedOperationHours=String(previous.estimatedOperationHours)
}
async function openLifecycle(kind: 'cancel' | 'change') {
  const item = eligibleItem.value
  if (!item || busy.value || parked.value || !availableImpact.value) return
  returnFocus = document.activeElement as HTMLElement
  const identity = userId.value
  mode.value = kind
  actor = identity
  busy.value = true
  error.value = ''
  reason.value = ''
  impact.value = undefined
  uncertain.value = false
  resultUnknown = false
  requestKey = crypto.randomUUID()
  pendingRequest = undefined
  submittedBody = undefined
  fill(item)
  const dialog = kind === 'cancel' ? confirmation.value : drawer.value
  dialog?.showModal()
  try {
    const signal = AbortSignal.timeout(12_000)
    const preview = await fetchAppointmentImpact(item.appointmentId, signal)
    const latest = await fetchAppointment(item.appointmentId, signal)
    if (identity !== userId.value) return
    if (latest.editVersion !== item.editVersion || preview.appointmentStatusCode !== item.appointmentStatusCode ||
        !(kind === 'cancel' ? preview.canCancel : preview.canRequestReapproval)) {
      dialog?.close()
      emit('reconcile', item.appointmentId)
      return
    }
    impact.value = preview
  } catch {
    if (identity === userId.value) error.value = '暂时无法读取关联影响。请关闭后重新打开。'
  } finally { busy.value = false }
  await nextTick()
  dialog?.querySelector<HTMLElement>(kind === 'cancel' ? '#appointment-cancel-reason' : '#registration-ship')?.focus()
}
function reopenLifecycle() {
  if (!parked.value || busy.value || actor !== userId.value) return
  returnFocus = document.activeElement as HTMLElement
  parked.value = false
  if (changing.value) drawer.value?.showModal()
  confirmation.value?.showModal()
}
function close() {
  if (!canExit.value) return
  if ((resubmitting.value || changing.value) && confirmation.value?.open && !uncertain.value) {
    confirmation.value.close()
    pendingRequest = undefined
    return
  }
  drawer.value?.close(); confirmation.value?.close(); returnFocus?.focus({ preventScroll: true })
  if (lifecycle.value && uncertain.value) parked.value = true
  if (resubmitting.value && uncertain.value && target.value) emit('reconcile', target.value.appointmentId)
}
function data() {
  return { shipId: ship.value!.id, previousPortId: previous.value?.id ?? null, nextPortId: next.value?.id ?? null,
    requestedArrivalAt: iso(fields.requestedArrivalAt), requestedDepartureAt: iso(fields.requestedDepartureAt),
    plannedArrivalAt: iso(fields.plannedArrivalAt), plannedDepartureAt: fields.plannedDepartureAt ? iso(fields.plannedDepartureAt) : null,
    cargoTeu: fields.cargoTeu === '' ? null : Number(fields.cargoTeu), cargoWeightT: fields.cargoWeightT === '' ? null : Number(fields.cargoWeightT),
    estimatedOperationHours: Number(fields.estimatedOperationHours), declaredDraftM: Number(fields.declaredDraftM),
    priorityLevel: Number(fields.priorityLevel), dangerousGoodsFlag: fields.dangerousGoodsFlag, specialRequirement: fields.specialRequirement.trim() || null }
}
function changedFields(item: AppointmentDetail, updated: ReturnType<typeof data>) {
  const number = (value: number | null) => value === null ? '未申报' : String(value)
  const text = (value: string | null) => value || '未申报'
  const dangerous = (value: boolean) => value ? '有' : '无'
  const rows = [
    ['上一港', text(item.previousPortName), text(previous.value?.name ?? null), item.previousPortId !== updated.previousPortId],
    ['下一港', text(item.nextPortName), text(next.value?.name ?? null), item.nextPortId !== updated.nextPortId],
    ['申请到港', formatDate(item.requestedArrivalAt), formatDate(updated.requestedArrivalAt), local(item.requestedArrivalAt) !== local(updated.requestedArrivalAt)],
    ['申请离港', formatDate(item.requestedDepartureAt), formatDate(updated.requestedDepartureAt), local(item.requestedDepartureAt) !== local(updated.requestedDepartureAt)],
    ['预计到港', formatDate(item.plannedArrivalAt), formatDate(updated.plannedArrivalAt), local(item.plannedArrivalAt) !== local(updated.plannedArrivalAt)],
    ['预计离港', formatDate(item.plannedDepartureAt), formatDate(updated.plannedDepartureAt), local(item.plannedDepartureAt) !== local(updated.plannedDepartureAt)],
    ['集装箱量（TEU）', number(item.cargoTeu), number(updated.cargoTeu), item.cargoTeu !== updated.cargoTeu],
    ['货重（吨）', number(item.cargoWeightT), number(updated.cargoWeightT), item.cargoWeightT !== updated.cargoWeightT],
    ['预计作业（小时）', number(item.estimatedOperationHours), number(updated.estimatedOperationHours), item.estimatedOperationHours !== updated.estimatedOperationHours],
    ['申报吃水（米）', number(item.declaredDraftM), number(updated.declaredDraftM), item.declaredDraftM !== updated.declaredDraftM],
    ['优先级', number(item.priorityLevel), number(updated.priorityLevel), item.priorityLevel !== updated.priorityLevel],
    ['危险品', dangerous(item.dangerousGoodsFlag), dangerous(updated.dangerousGoodsFlag), item.dangerousGoodsFlag !== updated.dangerousGoodsFlag],
    ['特殊要求', text(item.specialRequirement), text(updated.specialRequirement), item.specialRequirement !== updated.specialRequirement],
  ] as const
  return rows.filter(row => row[3]).map(([label, before, after]) => ({ label, before, after }))
}
function prepareLifecycle() {
  if (busy.value || uncertain.value || !impact.value || !target.value || actor !== userId.value) return false
  if (!reason.value.trim()) { error.value = cancelling.value ? '请填写撤销原因。' : '请填写变更原因。'; return false }
  const updated = changing.value ? data() : undefined
  if (updated) {
    changes.value = changedFields(target.value, updated)
    if (!changes.value.length) { error.value = '请至少修改一项申报条件。'; return false }
  }
  const payload = { operationVersion: impact.value.operationVersion, reason: reason.value.trim(), ...(updated && { data: updated }) }
  const fingerprint = JSON.stringify(payload)
  if (submittedBody && submittedBody !== fingerprint) requestKey = crypto.randomUUID()
  submittedBody = fingerprint
  pendingRequest = {
    path: `/api/appointments/${target.value.appointmentId}/${cancelling.value ? 'cancel' : 'request-reapproval'}`,
    method: 'POST',
    body: { ...payload, requestKey },
  }
  error.value = ''
  resultUnknown = false
  return true
}
function save(submit: boolean) {
  if (busy.value || uncertain.value || !form.value?.reportValidity()) return
  if (!ship.value) { error.value = '请从搜索结果中选择船舶。'; return }
  if (Date.parse(iso(fields.requestedDepartureAt)) <= Date.parse(iso(fields.requestedArrivalAt))) { error.value = '申请离港必须晚于申请到港。'; return }
  if (fields.plannedDepartureAt && Date.parse(iso(fields.plannedDepartureAt)) <= Date.parse(iso(fields.plannedArrivalAt))) { error.value = '预计离港时间必须晚于预计到港时间。'; return }
  if (Number(fields.declaredDraftM) > (ship.value.maxDraftM ?? Infinity)) { error.value = `申报吃水不能超过该船最大吃水 ${ship.value.maxDraftM} 米。`; return }
  if (changing.value) {
    if (prepareLifecycle()) confirmation.value?.showModal()
    return
  }
  if (resubmitting.value && target.value) {
    pendingRequest = { path: `/api/appointments/${target.value.appointmentId}/resubmit`, method: 'POST',
      body: { requestKey, expectedVersion: target.value.editVersion, data: data() } }
    resultUnknown = false
    error.value = ''
    confirmation.value?.showModal()
    return
  }
  pendingRequest = mode.value === 'create' ? { path: '/api/appointments', method: 'POST', body: { requestKey, submit, data: data() } }
    : { path: `/api/appointments/${target.value!.appointmentId}/draft`, method: 'PUT', body: { expectedVersion: target.value!.editVersion, data: data() } }
  void write()
}
function confirmSubmit() {
  if (!props.item || !allowed.value || parked.value) return
  mode.value = 'edit'
  returnFocus = document.activeElement as HTMLElement; target.value = props.item; error.value = ''; uncertain.value = false
  pendingRequest = { path: `/api/appointments/${target.value.appointmentId}/submit`, method: 'POST', body: { expectedVersion: target.value.editVersion } }
  confirmation.value?.showModal()
}
async function write() {
  if (busy.value || !pendingRequest || (lifecycle.value && actor !== userId.value)) return
  busy.value = true; error.value = ''
  const request = new AbortController(), timer = setTimeout(() => request.abort(), 25_000)
  try {
    const response = await fetch(pendingRequest.path, { method: pendingRequest.method, credentials: 'same-origin', signal: request.signal,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-TOKEN': props.accountSession.session.value?.csrfToken ?? '' }, body: JSON.stringify(pendingRequest.body) })
    const result = await response.json().catch(() => ({}))
    if (lifecycle.value && actor !== userId.value) return
    if (!response.ok) {
      error.value = response.status === 401 ? '登录已失效，请重新登录后继续。' : response.status === 403 ? '当前账号没有登记权限。'
        : result.errors ? Object.values(result.errors as Record<string, string[]>).flat().join(' ') : result.title ?? '保存暂时无法完成，请重试。'
      if ([401, 403].includes(response.status) || result.code === 'INVALID_CSRF_TOKEN') await props.accountSession.refresh()
      resultUnknown = response.status >= 500
      uncertain.value = resultUnknown || (response.status === 409 && (lifecycle.value || resubmitting.value || result.code !== 'REQUEST_KEY_CONFLICT'))
      return
    }
    if (!/^\d+$/.test(result.appointmentId) || !['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED'].includes(result.appointmentStatusCode)) throw new Error('响应无效')
    if (lifecycle.value && (result.appointmentId !== target.value?.appointmentId ||
        (!result.replayed && result.appointmentStatusCode !== (cancelling.value ? 'CANCELLED' : 'PENDING')))) throw new Error('响应无效')
    uncertain.value = false; parked.value = false; drawer.value?.close(); confirmation.value?.close()
    emit('saved', result.appointmentId, result.appointmentStatusCode, lifecycleMode())
  } catch {
    if (lifecycle.value && actor !== userId.value) return
    resultUnknown = true
    uncertain.value = true
    error.value = lifecycle.value ? '尚未确认操作结果，请先核对。' : resubmitting.value ? '重申结果待核对。' : '尚未确认保存结果，请先核对，勿重新登记。'
  }
  finally { clearTimeout(timer); busy.value = false }
}
async function reconcileLifecycle(id: string, signal: AbortSignal) {
  const saved = await findAppointmentLifecycleReceipt(id, requestKey, signal)
  if (actor !== userId.value) return
  if (saved) {
    uncertain.value = false
    parked.value = false
    drawer.value?.close()
    confirmation.value?.close()
    emit('saved', id, cancelling.value ? 'CANCELLED' : 'PENDING', lifecycleMode())
    return
  }
  const latestImpact = await fetchAppointmentImpact(id, signal)
  if (actor !== userId.value) return
  uncertain.value = false
  pendingRequest = undefined
  if (latestImpact.operationVersion !== impact.value?.operationVersion) {
    drawer.value?.close()
    confirmation.value?.close()
    emit('reconcile', id)
    return
  }
  // 原写入可能仍在完成。基准不变时沿用原键，数据库统一判定重复内容。
  if (!resultUnknown) requestKey = crypto.randomUUID()
  if (changing.value) confirmation.value?.close()
  error.value = '尚未查到操作回执，请核对原输入后再确认。'
}
function confirmOperation() {
  if (uncertain.value) { void reconcile(); return }
  if (cancelling.value && !prepareLifecycle()) return
  void write()
}
async function reconcile() {
  // 新建原键原内容重放由数据库幂等保证；已有草稿先读事实，不重复覆盖用户数据。
  if (mode.value === 'create' && pendingRequest?.path === '/api/appointments') { await write(); return }
  if (!target.value || busy.value) return
  busy.value = true
  try {
    const id = target.value.appointmentId
    const signal = AbortSignal.timeout(15_000)
    if (lifecycle.value) { await reconcileLifecycle(id, signal); return }
    let saved = false
    if (resubmitting.value && resultUnknown) {
      const response = await fetch(`/api/appointments/${id}/resubmissions`, { signal, cache: 'no-store' })
      if (!response.ok) throw new Error('重申结果读取失败')
      const receipts = await response.json() as AppointmentResubmission[]
      saved = receipts.some(receipt => receipt.resubmissionKey === requestKey)
    }
    const latest = await fetchAppointment(id, signal)
    uncertain.value = false; error.value = ''
    if (saved) {
      drawer.value?.close(); confirmation.value?.close()
      emit('saved', latest.appointmentId, latest.appointmentStatusCode)
    }
    else if (resubmitting.value && latest.appointmentStatusCode === 'REJECTED' && latest.editVersion === target.value.editVersion) {
      confirmation.value?.close()
      pendingRequest = undefined
      requestKey = crypto.randomUUID()
      error.value = '尚未查到本次重申记录。请核对内容后再确认。'
    }
    else if (!resubmitting.value && drawer.value?.open && latest.appointmentStatusCode === 'DRAFT') fill(latest)
    else { drawer.value?.close(); confirmation.value?.close(); emit('reconcile', latest.appointmentId) }
  } catch { error.value = '最新内容暂时无法读取，请重试；原输入仍保留。' }
  finally { busy.value = false }
}
defineExpose({ open })
</script>
<template>
  <div v-if="parked || (allowed && item && (['DRAFT', 'REJECTED','COMPLETED'].includes(item.appointmentStatusCode) || availableImpact?.canCancel || availableImpact?.canRequestReapproval || eligibilityError))" class="draft-actions lifecycle-actions">
    <button v-if="parked" class="button button-primary" @click="reopenLifecycle">继续核对 {{ target?.appointmentNo }}</button>
    <template v-else>
      <button v-if="item?.appointmentStatusCode==='COMPLETED'" class="button button-primary" @click="nextVisit">登记下一次到访 <PortIcon name="arrow" :size="16"/></button>
      <template v-if="item?.appointmentStatusCode === 'DRAFT'">
        <button class="button" @click="open(item)">编辑草稿</button>
        <button class="button button-primary" @click="confirmSubmit">提交审核<PortIcon name="arrow" :size="16" /></button>
      </template>
      <button v-if="item?.appointmentStatusCode === 'REJECTED'" class="button button-primary" @click="open(item)">更正并重新申报<PortIcon name="arrow" :size="16" /></button>
      <button v-if="availableImpact?.canRequestReapproval" class="button button-primary" @click="openLifecycle('change')">变更并提请复审</button>
      <button v-if="availableImpact?.canCancel" class="button lifecycle-cancel" @click="openLifecycle('cancel')">撤销预约</button>
      <button v-if="eligibilityError" class="button" @click="markEligibility++">重读可办操作</button>
    </template>
  </div>
  <Teleport to="body">
    <dialog ref="drawer" class="registration-drawer" aria-labelledby="registration-title" @cancel.prevent="close">
      <div class="registration-header"><div><h2 id="registration-title">{{ title }}</h2></div><button class="icon-button" aria-label="关闭登记" :disabled="!canExit" @click="close"><PortIcon name="reset" /></button></div>
      <p v-if="resubmitting" class="registration-role"><strong>原驳回原因</strong> {{ target?.reviewComment ?? '未填写审核意见' }}</p>
      <p v-else-if="changing && busy && !impact" class="registration-role" role="status">正在读取关联影响…</p>
      <p v-else-if="!changing" class="registration-role">调度员依据船方提供的资料代为登记。</p>
      <form ref="form" class="registration-form" @submit.prevent="save(false)">
        <fieldset :disabled="busy || uncertain"><legend>船舶与本次到访</legend><div class="form-grid">
          <label v-if="resubmitting || changing" class="form-span">船舶<input id="registration-ship" :value="ship?.name" readonly /></label>
          <div v-else class="form-span"><ReferenceSelect id="registration-ship" v-model="ship" kind="ships" label="船舶" required :disabled="busy || uncertain" /></div>
          <ReferenceSelect id="registration-previous" v-model="previous" kind="ports" label="上一港（选填）" :disabled="busy || uncertain" />
          <ReferenceSelect id="registration-next" v-model="next" kind="ports" label="下一港（选填）" :disabled="busy || uncertain" />
          <label>集装箱量（TEU）<input v-model="fields.cargoTeu" type="number" min="0" max="2147483647" step="1" placeholder="选填" /></label>
          <label>货重（吨）<input v-model="fields.cargoWeightT" type="number" min="0" max="9999999999.99" step="0.01" placeholder="选填" /></label>
        </div></fieldset>
        <fieldset :disabled="busy || uncertain"><legend>申请与作业</legend><div class="form-grid">
          <label>申请到港 *<input v-model="fields.requestedArrivalAt" type="datetime-local" step="1" required /></label><label>申请离港 *<input v-model="fields.requestedDepartureAt" type="datetime-local" step="1" required /></label>
          <label>预计作业时长（小时）*<input v-model="fields.estimatedOperationHours" type="number" min="0.01" max="9999.99" step="0.01" required /></label><label>申报吃水（米）*<input v-model="fields.declaredDraftM" type="number" min="0.01" :max="ship?.maxDraftM ?? 9999.99" step="0.01" required /></label>
          <div class="form-span planned-heading"><h3>本次到访预计时间</h3><button type="button" class="text-action" :disabled="!fields.requestedArrivalAt" @click="fields.plannedArrivalAt = fields.requestedArrivalAt; fields.plannedDepartureAt = fields.requestedDepartureAt">沿用申请时间</button></div>
          <label>预计到港 *<input v-model="fields.plannedArrivalAt" type="datetime-local" step="1" required /></label><label>预计离港（选填）<input v-model="fields.plannedDepartureAt" type="datetime-local" step="1" /></label>
        </div></fieldset>
        <fieldset :disabled="busy || uncertain"><legend>补充要求</legend><div class="form-grid"><label>优先级<select v-model="fields.priorityLevel"><option v-for="value in 5" :key="value" :value="String(value)">{{ value }} 级</option></select></label><label class="checkbox-field"><input v-model="fields.dangerousGoodsFlag" type="checkbox" />载有危险品</label><label class="form-span">特殊要求（选填）<textarea v-model="fields.specialRequirement" rows="3" maxlength="1000" /></label><label v-if="changing" class="form-span">变更原因<textarea v-model="reason" rows="2" maxlength="500" required /></label></div></fieldset>
        <div class="registration-footer"><p v-if="error" role="alert" class="login-error">{{ error }}</p><div class="dialog-actions"><button type="button" class="button" :disabled="!canExit" @click="close">取消</button><button v-if="uncertain" type="button" class="button button-primary" :disabled="busy" @click="reconcile">{{ mode === 'create' ? '核对登记结果' : '读取最新内容' }}</button><button v-else-if="changing" type="submit" class="button button-primary" :disabled="busy || !impact">预览变更</button><button v-else-if="resubmitting" type="submit" class="button button-primary" :disabled="busy">重新申报</button><template v-else><button type="submit" class="button" :disabled="busy">{{ busy ? '正在保存…' : '保存草稿' }}</button><button v-if="mode === 'create'" type="button" class="button button-primary" :disabled="busy" @click="save(true)">提交审核</button></template></div></div>
      </form>
    </dialog>
    <dialog ref="confirmation" class="review-dialog" :class="{ 'lifecycle-dialog': lifecycle }" aria-labelledby="submit-title" @cancel.prevent="close">
      <div class="panel-heading"><h2 id="submit-title">{{ confirmTitle }}</h2><button class="icon-button" aria-label="关闭提交确认" :disabled="!canExit" @click="close"><PortIcon name="reset" /></button></div>
      <p class="review-target">{{ target?.shipName }}<span>{{ target?.appointmentNo }}</span></p>
      <form @submit.prevent="confirmOperation">
        <template v-if="lifecycle">
          <p v-if="busy && !impact" role="status">正在读取关联影响…</p>
          <p v-else-if="impact" class="submit-consequence">{{ cancelling ? '预约撤销后，本次申报终止。' : '提交后原批准失效，预约转为待审核。复审通过后须确认泊位安排方可执行。' }}</p>
          <dl v-if="changing" class="lifecycle-impact lifecycle-changes">
            <div v-for="change in changes" :key="change.label">
              <dt>{{ change.label }}</dt><dd>{{ change.before }} → {{ change.after }}</dd>
            </div>
            <div><dt>变更原因</dt><dd>{{ reason.trim() }}</dd></div>
          </dl>
          <AppointmentLifecycleImpact v-if="impact" :impact="impact" :cancelling="cancelling"/>
          <template v-if="cancelling && impact">
            <label for="appointment-cancel-reason">撤销原因</label>
            <textarea id="appointment-cancel-reason" v-model="reason" rows="2" maxlength="500" required :disabled="busy || uncertain"/>
          </template>
        </template>
        <p v-else class="submit-consequence">{{ resubmitting ? '更正后的申报将进入待审核，原申报和驳回记录仍可查看。' : '提交后进入待审核状态，申报内容将锁定。' }}</p>
        <p v-if="error" class="login-error" role="alert">{{ error }}</p>
        <div class="dialog-actions">
          <button type="button" class="button" :disabled="!canExit" @click="close">{{ uncertain && lifecycle ? '稍后核对' : resubmitting && uncertain ? '关闭' : changing ? '返回编辑' : '取消' }}</button>
          <button v-if="uncertain" type="button" class="button button-primary" :disabled="busy" @click="reconcile">{{ lifecycle ? '核对操作结果' : resultUnknown && resubmitting ? '核对重申结果' : '查看最新状态' }}</button>
          <button v-else type="submit" class="button button-primary" :disabled="busy || (lifecycle && !impact)">{{ busy ? '正在提交…' : cancelling ? '确认撤销' : '确认提交' }}</button>
        </div>
      </form>
    </dialog>
  </Teleport>
</template>
