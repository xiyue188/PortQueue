<script setup lang="ts">
// 展示所选资料的字段和引用信息，编辑前先核对当前档案。
import { computed } from 'vue'
import type { ReferenceDetail, ReferenceKind } from '../../types/referenceData'
import { fieldLabel, schemaFor, statusName } from '../../utils/referenceDataSchema'
import vesselImage from '../../assets/vessel-reference.png'
import ReferenceAccountRole from './ReferenceAccountRole.vue'
const props = defineProps<{ kind: ReferenceKind; detail?: ReferenceDetail; loading: boolean; error: string; writeBlocked?: boolean }>()
const emit = defineEmits<{ edit: []; status: []; resetPassword: []; retry: []; appointment: [id: string]; linked: [kind: ReferenceKind, id: string]; browse: [kind: ReferenceKind, id: string, name: string] }>()
const schema = computed(() => schemaFor(props.kind))
const value = (key: string) => props.detail?.record.fields[key] || '—'
const displayField = (key: string) => {
  const referenceName = { shipTypeItemId: 'shipTypeName', shippingCompanyId: 'shippingCompanyName', portId: 'portName', terminalId: 'terminalName', supportedShipTypeIds: 'supportedShipTypeNames', roleCode: 'roleName' }[key]
  if (referenceName) return value(referenceName)
  const f = schema.value.fields.find(field => field.key === key)
  return f?.options?.find(o => o.code === value(key))?.name ?? value(key)
}
const timestamp = (time: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' }).format(new Date(time))
function historyValue(field: string, value: string | null) {
  if (!value) return '—'
  const key = field.replace(/^fields\./, '')
  if (key === 'status') return statusName(props.kind, value)
  if (key === 'roleCode') return ({ ADMIN: '管理员', ADMINISTRATOR: '管理员', DISPATCHER: '调度员', REVIEWER: '审核员', RECORDER: '记录员' })[value.toUpperCase()] ?? value
  return value
}
function impactDetail(text: string) {
  const labels: Record<string, string> = { DRAFT: '草稿', PENDING: '待审核', APPROVED: '已批准', REJECTED: '已驳回', COMPLETED: '已完成', CANCELLED: '已撤销', WAITING: '待泊', PLANNED: '已安排', IN_PROGRESS: '进行中', CONFIRMED: '已确认', EXECUTING: '执行中', BERTHED: '已靠泊' }
  // SQL引用格式首段为业务对象名称，后续独立枚举段才翻译，不能改写名称里的同名词。
  return text.split(' · ').map((part, index) => index > 0 ? labels[part] ?? part : part).join(' · ')
}
</script>
<template>
  <section class="rd-detail glass-panel" aria-label="所选资料详情" :aria-busy="loading">
    <p v-if="loading" class="rd-empty" role="status">正在读取详情…</p><div v-else-if="error" class="rd-empty"><p role="alert">{{ error }}</p><button class="rd-secondary" @click="emit('retry')">重试读取</button></div>
    <template v-else-if="detail">
      <header class="rd-profile-head"><div><h2>{{ detail.record.name }}</h2><button v-if="kind === 'ships'" class="rd-link rd-company-link" @click="emit('linked', 'companies', value('shippingCompanyId'))">{{ value('shippingCompanyName') }}</button><p v-else class="rd-code">{{ detail.record.code }}</p></div><span class="rd-status" :class="{ disabled: ['DISABLED','LOCKED'].includes(detail.record.status) }">{{ statusName(kind, detail.record.status) }}</span></header>
      <div v-if="kind === 'ships'" class="rd-vessel-image"><img :src="vesselImage" alt="" /></div>
      <div v-if="kind === 'companies'" class="rd-company-identity"><svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M9 42V12h20v30M29 25h10v17M5 42h38M16 18h6m-6 7h6m-6 7h6m-4 10v-5m16-5h1" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg><strong>{{ detail.record.code }}</strong></div>
      <div class="rd-profile-body">
        <div v-if="kind === 'ships'" class="rd-identifiers"><span><small>IMO</small>{{ value('imoNo') }}</span><span><small>MMSI</small>{{ value('mmsi') }}</span><span><small>船型</small>{{ value('shipTypeName') }}</span></div>
        <dl v-if="kind !== 'accounts'" class="rd-facts" :class="{ 'company-facts': kind === 'companies', 'resource-facts': !['companies','ships'].includes(kind) }"><template v-for="field in schema.fields.filter(f => kind !== 'ships' || !['imoNo','mmsi','shippingCompanyId','shipTypeItemId'].includes(f.key))" :key="field.key"><div><dt>{{ field.label }}</dt><dd>{{ displayField(field.key) }}</dd></div></template></dl>
        <ReferenceAccountRole v-if="kind === 'accounts'" :role-code="value('roleCode')" :phone="detail.record.fields.phone ?? undefined" />
        <div v-if="['ports','terminals','companies'].includes(kind)" class="rd-resource-children"><button class="rd-secondary" @click="emit('browse', kind === 'ports' ? 'terminals' : kind === 'companies' ? 'ships' : 'berths', detail.record.id, detail.record.name)">{{ kind === 'ports' ? '查看码头' : kind === 'companies' ? '查看所属船舶' : '查看泊位' }}</button><button v-if="kind === 'ports'" class="rd-secondary" @click="emit('browse', 'anchorages', detail.record.id, detail.record.name)">查看锚地</button></div>
        <section class="rd-detail-section"><header><h3>关联业务</h3><span>{{ detail.impacts.length }} 项</span></header><p v-if="!detail.impacts.length" class="rd-muted">暂无关联记录</p><ul v-else class="rd-impact-list"><li v-for="impact in detail.impacts" :key="impact.id"><button v-if="impact.appointmentId" class="rd-link" @click="emit('appointment', impact.appointmentId)">{{ impact.label }}</button><strong v-else>{{ impact.label }}</strong><span>{{ impactDetail(impact.detail) }}</span></li></ul></section>
        <details class="rd-history"><summary>变更记录 · {{ detail.history.length }}</summary><ol><li v-for="history in detail.history" :key="history.id"><header><strong>{{ ({ CREATE: '登记', UPDATE: '更正', SET_STATUS: '状态变更', RESET_PASSWORD: '重置密码' })[history.action] ?? history.action }}</strong><time>{{ timestamp(history.recordedAt) }}</time></header><p>{{ history.actorName }} · {{ history.reason }}</p><dl v-if="history.changes.length"><div v-for="(change, index) in history.changes" :key="index"><dt>{{ fieldLabel(kind, change.field) }}</dt><dd>{{ historyValue(change.field, change.before) }} → {{ historyValue(change.field, change.after) }}</dd></div></dl></li></ol></details>
      </div>
      <footer class="rd-detail-footer"><button class="rd-quiet" :disabled="writeBlocked || (kind === 'ports' && detail.record.code === 'SH-YS')" :title="kind === 'ports' && detail.record.code === 'SH-YS' ? '本港不允许停用' : undefined" @click="emit('status')">{{ ['DISABLED','LOCKED'].includes(detail.record.status) ? '启用' : '停用' }}</button><div><button v-if="kind === 'accounts'" class="rd-secondary" :disabled="writeBlocked" @click="emit('resetPassword')">重置密码</button><button class="rd-primary" :disabled="writeBlocked" @click="emit('edit')">编辑资料</button></div></footer>
    </template>
    <p v-else class="rd-empty">请从目录选择{{ schema.label }}</p>
  </section>
</template>
