<script setup lang="ts">
// 管理资料编辑、差异核对和保存结果，保留提交时的原始版本依据。
import { computed, nextTick, onScopeDispose, reactive, ref, watch } from 'vue'
import { operateReference, ReferenceError } from '../../api/referenceData'
import type { SessionClient } from '../../composables/useSession'
import type { PendingReferenceReceipt, ReferenceAction, ReferenceCommand, ReferenceDetail, ReferenceInput, ReferenceKind, ReferenceReceipt } from '../../types/referenceData'
import { schemaFor, statusName } from '../../utils/referenceDataSchema'
import ReferencePicker from './ReferencePicker.vue'
import ReferenceShipTypes from './ReferenceShipTypes.vue'
import PortIcon from '../PortIcon.vue'
const props = defineProps<{ kind: ReferenceKind; session: SessionClient }>()
const emit = defineEmits<{ saved: [receipt: ReferenceReceipt]; unknown: [pending: PendingReferenceReceipt]; reload: []; unauthorized: [] }>()
const dialog = ref<HTMLDialogElement>(), form = ref<HTMLFormElement>(), base = ref<ReferenceDetail>(), action = ref<ReferenceAction>('CREATE'), preview = ref(false), busy = ref(false), error = ref(''), reason = ref(''), password = ref(''), discard = ref(false), stale = ref(false)
const draft = reactive<ReferenceInput>({ code: '', name: '', status: '', fields: {} }), names = reactive<Record<string, string>>({})
const schema = computed(() => schemaFor(props.kind)), title = computed(() => action.value === 'SET_STATUS' ? `${statusName(props.kind, draft.status)}${schema.value.label}` : action.value === 'RESET_PASSWORD' ? '重置账号密码' : `${action.value === 'CREATE' ? '新增' : '编辑'}${schema.value.label}`)
let controller: AbortController | undefined, sequence = 0, key = '', returnFocus: HTMLElement | null = null
let submitted: PendingReferenceReceipt | undefined
const display = (field: string, value: string | null | undefined, prior = false) => field === 'status' ? statusName(props.kind, value ?? '') : schema.value.fields.find(f => f.key === field)?.options?.find(option => option.code === value)?.name ?? (schema.value.fields.find(f => f.key === field)?.reference ? (prior ? base.value?.record.fields[field === 'shipTypeItemId' ? 'shipTypeName' : field === 'shippingCompanyId' ? 'shippingCompanyName' : field === 'portId' ? 'portName' : field === 'supportedShipTypeIds' ? 'supportedShipTypeNames' : 'terminalName'] : names[field]) || (value ? '已选资料' : '—') : value || '—')
const changes = computed(() => {
  if (action.value === 'RESET_PASSWORD') return [{ label: '密码', before: '现有密码', after: '重置并使旧会话失效' }]
  const rows = [{ key: 'name', label: '名称', value: draft.name }, { key: 'code', label: schema.value.codeLabel, value: draft.code }, { key: 'status', label: '状态', value: draft.status }, ...schema.value.fields.map(f => ({ key: f.key, label: f.label, value: draft.fields[f.key] }))]
  return rows.filter(row => action.value !== 'SET_STATUS' || row.key === 'status').filter(row => !base.value || (row.value ?? '') !== ((['name', 'code', 'status'].includes(row.key) ? base.value.record[row.key as 'name' | 'code' | 'status'] : base.value.record.fields[row.key]) ?? ''))
    .map(row => ({ label: row.label, before: base.value ? display(row.key, ['name', 'code', 'status'].includes(row.key) ? base.value.record[row.key as 'name' | 'code' | 'status'] : base.value.record.fields[row.key], true) : '—', after: display(row.key, row.value) }))
})
function clear() { sequence++; controller?.abort(); submitted = undefined; busy.value = false; password.value = ''; reason.value = ''; error.value = ''; discard.value = false; stale.value = false; base.value = undefined; draft.fields = {}; Object.keys(names).forEach(k => delete names[k]); dialog.value?.close() }
function close() {
  // 关闭在途请求只能停止等待，不能断言数据库未写入。先保存回执定位，再清密码与草稿。
  if (busy.value && submitted) emit('unknown', { ...submitted })
  clear(); returnFocus?.focus({ preventScroll: true })
}
function requestClose() { if (busy.value) return; if (!preview.value && (draft.name || reason.value || password.value)) discard.value = true; else close() }
async function open(operation: ReferenceAction, detail?: ReferenceDetail) {
  clear(); returnFocus = document.activeElement as HTMLElement; action.value = operation; base.value = detail; key = crypto.randomUUID(); preview.value = operation === 'SET_STATUS'
  Object.assign(draft, { code: detail?.record.code ?? '', name: detail?.record.name ?? '', status: detail?.record.status ?? schema.value.statuses[0]!.code,
    fields: Object.fromEntries(schema.value.fields.map(f => [f.key, detail?.record.fields[f.key] ?? ''])) })
  if (operation === 'SET_STATUS') draft.status = detail?.record.status === 'DISABLED' || detail?.record.status === 'LOCKED' ? schema.value.statuses[0]!.code : 'DISABLED'
  for (const f of schema.value.fields) if (f.reference) names[f.key] = display(f.key, draft.fields[f.key], true)
  await nextTick(); dialog.value?.showModal()
}
function review() {
  if (stale.value) return
  error.value = ''
  if (!form.value?.reportValidity()) return
  if (!reason.value.trim()) { error.value = '请填写办理原因。'; return }
  if (action.value === 'RESET_PASSWORD') { if (password.value.length < 6 || password.value.length > 128) { error.value = '新密码须为 6—128 个字符。'; return } }
  else if (action.value !== 'SET_STATUS') {
    if (props.kind === 'ships') { draft.code = draft.fields.imoNo ?? ''; if (!/^\d{7}$/.test(draft.code) || !/^\d{9}$/.test(draft.fields.mmsi ?? '')) { error.value = 'IMO 须为 7 位数字，MMSI 须为 9 位数字。'; return } }
    for (const f of schema.value.fields) {
      const value = draft.fields[f.key] ?? ''
      if (f.required && !value) { error.value = `请填写或选择${f.label}。`; return }
      if (f.numeric && value && (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) < 0 || (Number(value) === 0 && !['grossTonnage','sortNo'].includes(f.key)))) { error.value = `${f.label}数值无效。`; return }
      if (['sortNo','capacityVesselCount'].includes(f.key) && value && !/^\d+$/.test(value)) { error.value = `${f.label}须为整数。`; return }
    }
    if (!changes.value.length) { error.value = '资料没有变化。'; return }
  }
  preview.value = true
}
async function save() {
  if (busy.value || props.session.session.value?.user?.roleCode !== 'ADMIN') return
  if (!reason.value.trim()) { error.value = '请填写办理原因。'; return }
  if ((action.value === 'RESET_PASSWORD' || (props.kind === 'accounts' && action.value === 'CREATE')) && (password.value.length < 6 || password.value.length > 128)) { preview.value = false; error.value = '请重新填写 6—128 个字符的新密码。'; return }
  const command: ReferenceCommand = { action: action.value, requestKey: key, reason: reason.value.trim(), ...(base.value ? { id: base.value.record.id, expectedSnapshot: base.value.snapshot } : {}),
    ...(action.value === 'RESET_PASSWORD' ? { password: password.value } : { data: { code: draft.code.trim(), name: draft.name.trim(), status: draft.status, fields: Object.fromEntries(Object.entries(draft.fields).map(([k,v]) => [k, v?.trim() || null])) } }), ...(props.kind === 'accounts' && action.value === 'CREATE' ? { password: password.value } : {}) }
  controller = new AbortController(); const current = ++sequence; busy.value = true; error.value = ''
  submitted = { requestKey: key, kind: props.kind, id: base.value?.record.id, name: draft.name.trim() }
  try { const result = await operateReference(props.kind, command, props.session.session.value?.csrfToken ?? '', controller.signal); if (current === sequence) { submitted = undefined; close(); emit('saved', result) } }
  catch (failure) {
    if (current !== sequence) return
    password.value = ''
    if (failure instanceof ReferenceError && failure.status > 0 && failure.status < 500) {
      submitted = undefined
      error.value = failure.message
      if (failure.status === 401 || failure.status === 403) { close(); emit('unauthorized') }
      else if (failure.code === 'REFERENCE_SNAPSHOT_CHANGED') { stale.value = true; preview.value = false; error.value = '资料或关联业务已变化，请读取最新资料后重新核对。' }
      else if (action.value === 'RESET_PASSWORD') preview.value = false
    } else close()
  } finally { if (current === sequence) busy.value = false }
}
watch(() => props.session.session.value?.user, () => clear())
watch(() => props.kind, close)
onScopeDispose(clear)
defineExpose({ open, close })
</script>
<template>
  <dialog ref="dialog" class="rd-dialog" aria-labelledby="rd-editor-title" @cancel.prevent="requestClose">
    <header><h2 id="rd-editor-title">{{ title }}</h2><button type="button" class="rd-icon" :disabled="busy" aria-label="关闭资料编辑" @click="requestClose"><PortIcon name="close" :size="20" /></button></header>
    <template v-if="discard"><p>尚未保存的内容将被清除。</p><footer><button class="rd-secondary" @click="discard = false">继续编辑</button><button class="rd-primary" @click="close">放弃修改</button></footer></template>
    <template v-else>
      <form v-if="!preview" ref="form" @submit.prevent="review"><div v-if="action !== 'RESET_PASSWORD' && action !== 'SET_STATUS'" class="rd-form-grid">
        <label v-if="kind !== 'ships'" class="rd-field">{{ schema.codeLabel }}<input v-model="draft.code" required maxlength="30" :readonly="action !== 'CREATE'" /></label>
        <label class="rd-field">{{ kind === 'accounts' ? '姓名' : `${schema.label}名称` }}<input v-model="draft.name" required :maxlength="kind === 'companies' ? 150 : kind === 'accounts' ? 50 : 100" /></label>
        <label v-for="field in schema.fields" :key="field.key" class="rd-field" :class="{ full: field.multiline }">{{ field.label }}
          <ReferenceShipTypes v-if="field.key === 'supportedShipTypeIds'" v-model="draft.fields[field.key] as string" :names="names[field.key]" @names="value => names[field.key] = value" @unauthorized="close(); emit('unauthorized')" />
          <ReferencePicker v-else-if="field.reference" v-model="draft.fields[field.key] as string" :kind="field.reference" :label="field.label" :initial-name="names[field.key]" :disabled="field.stable && action !== 'CREATE'" :required="field.required" :status="['ports','ship-types'].includes(field.reference) ? 'ENABLED' : field.reference === 'terminals' ? 'AVAILABLE' : 'ACTIVE'" @selected="row => names[field.key] = row.name" @unauthorized="close(); emit('unauthorized')" />
          <select v-else-if="field.options" v-model="draft.fields[field.key]" :aria-label="field.label" :disabled="field.stable && action !== 'CREATE'" :required="field.required"><option value="">请选择</option><option v-for="option in field.options" :key="option.code" :value="option.code">{{ option.name }}</option></select>
          <textarea v-else-if="field.multiline" v-model="draft.fields[field.key] as string" :maxlength="field.maxLength ?? 500" rows="3"></textarea>
          <input v-else v-model="draft.fields[field.key]" :required="field.required" :readonly="(field.stable && action !== 'CREATE') || (kind === 'ports' && draft.code === 'SH-YS' && field.key === 'timezone' && action !== 'CREATE')" :inputmode="field.numeric ? 'decimal' : undefined" :maxlength="field.maxLength ?? (field.numeric ? 24 : 100)" />
        </label>
        <label v-if="!['companies','ships'].includes(kind)" class="rd-field">状态<select v-model="draft.status"><option v-for="option in schema.statuses" :key="option.code" :value="option.code" :disabled="kind === 'ports' && draft.code === 'SH-YS' && option.code === 'DISABLED'">{{ option.name }}</option></select></label>
      </div>
      <label v-if="action === 'RESET_PASSWORD' || (kind === 'accounts' && action === 'CREATE')" class="rd-field">新密码<input v-model="password" type="password" autocomplete="new-password" minlength="6" maxlength="128" required /></label>
      <label class="rd-field rd-reason">办理原因<textarea v-model="reason" required maxlength="500" rows="2"></textarea></label>
      <p v-if="error" class="rd-error" role="alert">{{ error }}</p><footer><button type="button" class="rd-secondary" @click="requestClose">取消</button><button v-if="stale" type="button" class="rd-primary" @click="close(); emit('reload')">读取最新资料</button><button v-else type="submit" class="rd-primary">核对资料</button></footer></form>
      <section v-else aria-label="资料变更预览"><p v-if="base" class="rd-preview-name">{{ base.record.name }}</p><table class="rd-changes"><thead><tr><th>字段</th><th>原资料</th><th>本次资料</th></tr></thead><tbody><tr v-for="(change, index) in changes" :key="index"><td>{{ change.label }}</td><td>{{ change.before }}</td><td>{{ change.after }}</td></tr></tbody></table>
        <details v-if="base?.impacts.length" class="rd-impact"><summary>关联业务 · {{ base.impacts.length }}</summary><ul><li v-for="impact in base.impacts" :key="impact.id"><strong>{{ impact.label }}</strong><span>{{ impact.detail }}</span></li></ul></details>
        <label class="rd-field rd-reason">办理原因<textarea v-model="reason" :disabled="busy" required maxlength="500" rows="2"></textarea></label><p v-if="error" class="rd-error" role="alert">{{ error }}</p>
        <footer><button class="rd-secondary" :disabled="busy" @click="preview = false">返回编辑</button><button class="rd-primary" :disabled="busy" @click="save">{{ busy ? '正在保存…' : '确认保存' }}</button></footer>
      </section>
    </template>
  </dialog>
</template>

