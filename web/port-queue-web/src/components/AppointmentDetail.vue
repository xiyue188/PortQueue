<script setup lang="ts">
// 详情先显示记录事实，完整申报读取成功后才允许审核；空值不解释为零。
import { computed, onScopeDispose, ref, watch } from 'vue'
import PortIcon from './PortIcon.vue'
import AppointmentProgress from './AppointmentProgress.vue'
import AppointmentReview from './AppointmentReview.vue'
import type { AppointmentItem, AppointmentDetail, AppointmentResubmission } from '../types/appointment'
import type { SessionClient } from '../composables/useSession'
import { formatDate, statusLabel } from '../utils/appointmentPresentation'
const props = defineProps<{ item: AppointmentItem; accountSession: SessionClient }>()
const emit = defineEmits<{ saved: [id: string, decision: 'APPROVED' | 'REJECTED']; reconcile: [id: string]; anchorage: [id: string]; berth: [id:string]; operations: [id:string] }>()
const detail = computed(() => 'estimatedOperationHours' in props.item ? props.item as AppointmentDetail : null)
const quantity = (value: number | null, unit: string) => value === null ? '未申报' : `${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} ${unit}`
const history = ref<AppointmentResubmission[]>()
const historyLoading = ref(false)
const historyError = ref(false)
const historyUser = computed(() => props.accountSession.session.value?.user?.userId)
let historyRequest: AbortController | undefined
watch(() => [detail.value?.appointmentId, detail.value?.editVersion, historyUser.value], () => {
  historyRequest?.abort()
  historyRequest = undefined
  history.value = undefined
  historyLoading.value = false
  historyError.value = false
})
onScopeDispose(() => historyRequest?.abort())
async function loadHistory() {
  if (!historyUser.value || !detail.value || history.value || historyLoading.value) return
  const request = new AbortController()
  historyRequest = request
  historyLoading.value = true
  historyError.value = false
  const timeout = setTimeout(() => request.abort(), 12_000)
  try {
    const response = await fetch(`/api/appointments/${detail.value.appointmentId}/resubmissions`, { signal: request.signal, cache: 'no-store' })
    if (!response.ok) throw new Error('历史申报读取失败')
    const rows = await response.json() as AppointmentResubmission[]
    if (request === historyRequest && !request.signal.aborted) history.value = rows
  } catch {
    if (request === historyRequest) historyError.value = true
  } finally {
    clearTimeout(timeout)
    if (request === historyRequest) historyLoading.value = false
  }
}
</script>
<template>
  <aside id="appointment-detail" class="glass-panel detail-panel" aria-labelledby="detail-title" tabindex="-1">
    <div class="panel-heading"><h2 id="detail-title">预约详情</h2><PortIcon name="document" :size="20" /></div>
    <AppointmentProgress :item="item"/>
    <AppointmentReview v-if="detail" :item="detail" :account-session="accountSession" @saved="(id, decision) => emit('saved', id, decision)" @reconcile="id => emit('reconcile', id)"/>
    <template v-if="detail">
      <section class="declaration-section"><h3>船舶资料</h3><dl class="detail-facts">
        <div><dt>IMO / MMSI</dt><dd>{{ item.imoNo }} / {{ item.mmsi }}</dd></div>
        <div><dt>船型</dt><dd>{{ detail.shipType }}</dd></div><div><dt>船公司</dt><dd>{{ detail.companyName }}</dd></div>
        <div><dt>船长 / 船宽</dt><dd>{{ detail.lengthM }} / {{ detail.breadthM }} 米</dd></div><div><dt>最大吃水</dt><dd>{{ detail.maxDraftM }} 米</dd></div>
        <div><dt>总吨 / 载重吨</dt><dd>{{ detail.grossTonnage ?? '未登记' }} / {{ quantity(detail.deadweightT, '吨') }}</dd></div>
      </dl></section>
      <section class="declaration-section"><h3>申报作业</h3><dl class="detail-facts">
        <div><dt>申报吃水</dt><dd>{{ detail.declaredDraftM }} 米</dd></div><div><dt>预计作业</dt><dd>{{ detail.estimatedOperationHours }} 小时</dd></div>
        <div><dt>优先级</dt><dd>{{ detail.priorityLevel }} 级</dd></div><div><dt>危险品</dt><dd :class="{ 'dangerous-goods': detail.dangerousGoodsFlag }">{{ detail.dangerousGoodsFlag ? '涉及危险品' : '不涉及' }}</dd></div>
        <div><dt>箱量 / 货重</dt><dd>{{ quantity(detail.cargoTeu, 'TEU') }} / {{ quantity(detail.cargoWeightT, '吨') }}</dd></div>
        <div><dt>特殊要求</dt><dd class="long-value">{{ detail.specialRequirement ?? '无' }}</dd></div><div><dt>提交时间</dt><dd>{{ formatDate(detail.submittedAt) }}</dd></div>
      </dl></section>
      <details class="call-details visit-plan"><summary>到访计划 <span>{{ detail.callNo }}</span></summary><dl class="detail-facts">
        <div><dt>前一港 / 下一港</dt><dd>{{ detail.previousPortName ?? '未申报' }} / {{ detail.nextPortName ?? '未申报' }}</dd></div>
        <div><dt>计划到港</dt><dd>{{ formatDate(detail.plannedArrivalAt) }}</dd></div><div><dt>计划离港</dt><dd>{{ formatDate(detail.plannedDepartureAt) }}</dd></div>
      </dl></details>
    </template>
    <div class="review-section"><h3>审核记录</h3>
      <div v-if="item.reviewedAt" class="review-line"><span class="review-icon"><PortIcon name="document" :size="18" /></span><span><strong>{{ item.reviewerName }}</strong><small>{{ formatDate(item.reviewedAt) }}</small></span></div>
      <p class="review-comment">{{ item.reviewedAt ? item.reviewComment ?? '未填写审核意见' : '尚未审核' }}</p>
      <details v-if="detail?.cancellationReason && historyUser" class="call-details"><summary>撤销原因</summary><p class="review-comment long-value">{{ detail.cancellationReason }}</p></details>
      <details v-if="detail && historyUser" :key="`${detail.appointmentId}:${detail.editVersion}:${historyUser}`" class="call-details" @toggle="($event.currentTarget as HTMLDetailsElement).open && loadHistory()">
        <summary>历次申报</summary>
        <p v-if="historyLoading" role="status">正在读取…</p>
        <button v-else-if="historyError" class="button" @click="loadHistory">重新读取历次申报</button>
        <p v-else-if="history?.length === 0">暂无历史申报。</p>
        <details v-for="attempt in history" :key="attempt.auditId" class="call-details">
          <summary>{{ formatDate(attempt.submittedAt) }} · {{ statusLabel(attempt.previousStatusCode ?? 'REJECTED') }}</summary>
          <dl class="detail-facts">
            <div><dt>审核人 / 时间</dt><dd>{{ attempt.reviewerName ?? '未记录' }} / {{ formatDate(attempt.reviewedAt) }}</dd></div>
            <div><dt>{{ attempt.previousStatusCode === 'APPROVED' ? '原批准意见' : '驳回原因' }}</dt><dd class="long-value">{{ attempt.reviewComment ?? '未填写审核意见' }}</dd></div>
            <div><dt>{{ attempt.previousStatusCode === 'APPROVED' ? '提请复审人 / 时间' : '重新申报人 / 时间' }}</dt><dd>{{ attempt.resubmittedBy }} / {{ formatDate(attempt.resubmittedAt) }}</dd></div>
            <div v-if="attempt.changeReason"><dt>变更原因</dt><dd class="long-value">{{ attempt.changeReason }}</dd></div>
            <div><dt>申请到港 / 离港</dt><dd>{{ formatDate(attempt.requestedArrivalAt) }} / {{ formatDate(attempt.requestedDepartureAt) }}</dd></div>
            <div><dt>计划到港 / 离港</dt><dd>{{ formatDate(attempt.plannedArrivalAt) }} / {{ formatDate(attempt.plannedDepartureAt) }}</dd></div>
            <div><dt>前一港 / 下一港</dt><dd>{{ attempt.previousPortName ?? '未申报' }} / {{ attempt.nextPortName ?? '未申报' }}</dd></div>
            <div><dt>箱量 / 货重</dt><dd>{{ quantity(attempt.cargoTeu, 'TEU') }} / {{ quantity(attempt.cargoWeightT, '吨') }}</dd></div>
            <div><dt>申报吃水 / 预计作业</dt><dd>{{ attempt.declaredDraftM }} 米 / {{ attempt.estimatedOperationHours }} 小时</dd></div>
            <div><dt>优先级 / 危险品</dt><dd>{{ attempt.priorityLevel }} 级 / {{ attempt.dangerousGoodsFlag ? '涉及危险品' : '不涉及' }}</dd></div>
            <div><dt>特殊要求</dt><dd class="long-value">{{ attempt.specialRequirement ?? '无' }}</dd></div>
          </dl>
        </details>
      </details>
    </div>
    <footer v-if="detail && accountSession.session.value?.user && (detail.hasAnchorageStay || detail.hasBerthPlan || ['APPROVED','COMPLETED'].includes(item.appointmentStatusCode))" class="detail-related">
      <button v-if="detail.hasAnchorageStay" class="button" @click="emit('anchorage',item.appointmentId)">查看锚地停留 <PortIcon name="arrow" :size="16"/></button>
      <button v-if="detail.hasBerthPlan || ['APPROVED','COMPLETED'].includes(item.appointmentStatusCode)" class="button" @click="emit('berth',item.appointmentId)">查看泊位安排 <PortIcon name="berth" :size="16"/></button>
      <button v-if="detail.hasAnchorageStay || ['APPROVED','COMPLETED'].includes(item.appointmentStatusCode)" class="button" @click="emit('operations',item.appointmentId)">进港与靠离泊 <PortIcon name="document" :size="16"/></button>
    </footer>
  </aside>
</template>
