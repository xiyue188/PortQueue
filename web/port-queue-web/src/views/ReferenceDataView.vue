<script setup lang="ts">
// 将资料目录、所选档案和维护表单串联；离开管理身份时清理数据。
import { computed, onScopeDispose, reactive, ref, watch } from 'vue'
import type { SessionClient } from '../composables/useSession'
import { useReferenceData } from '../composables/useReferenceData'
import { fetchReferenceReceipt, ReferenceError } from '../api/referenceData'
import type { PendingReferenceReceipt, ReferenceKind, ReferenceReceipt } from '../types/referenceData'
import { schemaFor, statusName } from '../utils/referenceDataSchema'
import ReferenceDetail from '../components/reference-data/ReferenceDetail.vue'
import ReferenceEditor from '../components/reference-data/ReferenceEditor.vue'
import ReferencePicker from '../components/reference-data/ReferencePicker.vue'
import ReferenceFacilities from '../components/reference-data/ReferenceFacilities.vue'
import '../styles/reference-data.css'
const props = defineProps<{ active: boolean; accountSession: SessionClient }>()
const emit = defineEmits<{ changed: []; appointment: [id: string] }>()
const data = useReferenceData(computed(() => props.active), props.accountSession)
const { kind, state, detail, loading, detailLoading, error, detailError, allowed } = data
const editor = ref<InstanceType<typeof ReferenceEditor>>(), keyword = ref(''), status = ref(''), parentId = ref(''), parentName = ref(''), feedback = ref(''), unknownKey = ref(''), receiptBusy = ref(false), receiptError = ref('')
const pendingReceipts = ref<PendingReferenceReceipt[]>([])
const activeReceipt = computed(() => pendingReceipts.value.find(item => item.requestKey === unknownKey.value))
const parkedReceipts = computed(() => pendingReceipts.value.filter(item => item.requestKey !== unknownKey.value))
const schema = computed(() => schemaFor(kind.value)), pages = computed(() => Math.max(1, Math.ceil(state.value.total / state.value.query.pageSize)))
const knownParents = reactive<Record<string, string>>({})
const parentKey = (id: string) => `${schema.value.parent?.kind}:${id}`
const governance = computed(() => ['accounts','ship-types'].includes(kind.value))
const categoryTabs = computed(() => governance.value ? (['ship-types','accounts'] as const) : (['ships','companies'] as const))
const facility = computed(() => ['ports','terminals','anchorages','berths'].includes(kind.value))
let receiptController: AbortController | undefined, receiptSequence = 0
watch(kind, () => { keyword.value = state.value.query.keyword; status.value = state.value.query.status; parentId.value = state.value.query.parentId; parentName.value = knownParents[parentKey(state.value.query.parentId)] ?? ''; feedback.value = '' })
function submit() { void data.load({ keyword: keyword.value.trim(), status: status.value, parentId: parentId.value, page: 1, pageSize: 20 }) }
function reset() { keyword.value = ''; status.value = ''; parentId.value = ''; parentName.value = ''; submit() }
function changed(receipt: ReferenceReceipt, requestKey?: string) { if (requestKey) pendingReceipts.value = pendingReceipts.value.filter(item => item.requestKey !== requestKey); unknownKey.value = ''; kind.value = receipt.kind; feedback.value = '资料已保存。'; emit('changed'); state.value.selectedId = receipt.id; data.invalidate() }
async function unauthorized() { editor.value?.close(); unknownKey.value = ''; pendingReceipts.value = []; data.clear(); await props.accountSession.refresh() }
function unknown(pending: PendingReferenceReceipt) { if (!pendingReceipts.value.some(item => item.requestKey === pending.requestKey)) pendingReceipts.value.push(pending); unknownKey.value = pending.requestKey; receiptError.value = ''; feedback.value = '' }
function endReconciliation() { receiptSequence++; receiptController?.abort(); receiptBusy.value = false; unknownKey.value = ''; receiptError.value = ''; feedback.value = '已结束本次核对，原请求保留在待核对记录中。' }
function continueReconciliation(pending: PendingReferenceReceipt) { unknownKey.value = pending.requestKey; receiptError.value = ''; feedback.value = '' }
async function reconcile() {
  if (!props.active || document.hidden) return
  receiptController?.abort(); receiptController = new AbortController(); const current = ++receiptSequence, requestKey = unknownKey.value; receiptBusy.value = true; receiptError.value = ''
  try { const receipt = await fetchReferenceReceipt(requestKey, receiptController.signal); if (current === receiptSequence) changed(receipt, requestKey) }
  catch (failure) { if (current !== receiptSequence) return; if (failure instanceof ReferenceError && [401,403].includes(failure.status)) await unauthorized(); else receiptError.value = failure instanceof ReferenceError && failure.status === 404 ? '尚未找到办理回执。请稍后再核对，不要重复提交。' : '暂未读到办理结果，请重试核对。' }
  finally { if (current === receiptSequence) receiptBusy.value = false }
}
async function linked(target: ReferenceKind, id: string) { kind.value = target; await Promise.resolve(); void data.select(id) }
async function browse(target: ReferenceKind, id: string, name: string) { kind.value = target; await Promise.resolve(); parentId.value = id; parentName.value = name; knownParents[parentKey(id)] = name; keyword.value = ''; status.value = ''; submit() }
watch(() => props.accountSession.session.value?.user, () => { receiptSequence++; receiptController?.abort(); unknownKey.value = ''; pendingReceipts.value = []; receiptError.value = ''; feedback.value = ''; receiptBusy.value = false })
watch(() => props.active, active => { if (!active) { receiptSequence++; receiptController?.abort(); receiptBusy.value = false; editor.value?.close() } })
function pauseReceipt() { if (document.hidden) { receiptSequence++; receiptController?.abort(); receiptBusy.value = false } }
document.addEventListener('visibilitychange', pauseReceipt)
onScopeDispose(() => { receiptSequence++; receiptController?.abort(); document.removeEventListener('visibilitychange', pauseReceipt) })
defineExpose({ refresh: data.refresh, invalidate: data.invalidate, readLoading: computed(() => data.loading.value || data.detailLoading.value) })
</script>
<template>
  <section class="view-pane rd-view" :hidden="!active" aria-label="基础资料工作区">
    <div v-if="!allowed" class="glass-panel rd-access" role="status"><h2>{{ accountSession.session.value?.user ? '无管理权限' : '请先登录' }}</h2><p>{{ accountSession.session.value?.user ? '基础资料由管理员维护。' : '请通过左下角账号区登录管理员账号。' }}</p></div>
    <template v-else>
      <header class="rd-toolbar"><div class="rd-group-tabs" role="group" aria-label="资料分组"><button :aria-pressed="!facility && !governance" @click="kind = 'ships'">船舶与公司</button><button :aria-pressed="facility" @click="kind = 'ports'">港口与设施</button><button :aria-pressed="governance" @click="kind = 'ship-types'">字典与账号</button></div><div v-if="!facility" class="rd-kind-tabs" role="group" aria-label="资料分类"><button v-for="tab in categoryTabs" :key="tab" :aria-pressed="kind === tab" @click="kind = tab">{{ schemaFor(tab).label }}</button></div><button class="rd-primary" :disabled="!!unknownKey" @click="editor?.open('CREATE')">新增{{ schema.label }}</button></header>
      <div v-if="unknownKey" class="rd-unknown" role="status"><div><strong>保存结果待核对</strong><p>{{ activeReceipt?.name }} · {{ activeReceipt ? schemaFor(activeReceipt.kind).label : '' }}</p><p>可继续浏览或离开本页；结束本次核对后，原请求仍可继续核对。</p><p v-if="receiptError" role="alert">{{ receiptError }}</p></div><div class="rd-receipt-actions"><button class="rd-secondary" @click="endReconciliation">结束本次核对</button><button class="rd-primary" :disabled="receiptBusy" @click="reconcile">{{ receiptBusy ? '正在核对…' : '核对结果' }}</button></div></div><details v-if="parkedReceipts.length" class="rd-pending-receipts"><summary>待核对记录 · {{ parkedReceipts.length }}</summary><ul><li v-for="pending in parkedReceipts" :key="pending.requestKey"><span>{{ pending.name }} · {{ schemaFor(pending.kind).label }}</span><button class="rd-link" @click="continueReconciliation(pending)">继续核对</button></li></ul></details>
      <p v-if="feedback" class="rd-feedback" role="status">{{ feedback }}<span v-if="error || detailError">保存已完成，部分内容读取失败，请刷新资料。</span></p>
      <form class="rd-query" role="search" aria-label="资料查询" @submit.prevent="submit"><input v-model="keyword" type="search" aria-label="资料关键词" :placeholder="schema.keyword" maxlength="150" /><ReferencePicker v-if="schema.parent" :active="active" v-model="parentId" :kind="schema.parent.kind" :label="`筛选${schema.parent.label}`" :initial-name="parentName" status="" @selected="row => { parentName = row.name; knownParents[parentKey(row.id)] = row.name }" @unauthorized="unauthorized" /><select v-model="status" aria-label="筛选资料状态"><option value="">全部状态</option><option v-for="option in schema.statuses" :key="option.code" :value="option.code">{{ option.name }}</option></select><button class="rd-secondary" type="submit">查询</button><button class="rd-quiet" type="button" @click="reset">重置</button></form>
      <div class="rd-workspace" :class="{ 'rd-facility-workspace': facility }"><ReferenceFacilities v-if="facility" :kind="kind" :rows="state.rows" :selected-id="state.selectedId" :parent-name="knownParents[parentKey(state.query.parentId)] ?? ''" :parent-id="state.query.parentId" :keyword="state.query.keyword" :loading="loading" :error="error" :total="state.total" :page="state.query.page" :pages="pages" @kind="value => kind = value" @select="data.select" @page="value => data.load({ ...state.query, page: value })" @clear-parent="parentId = ''; submit()" @clear-keyword="keyword = ''; submit()" @retry="data.load()" /><section v-else class="rd-directory glass-panel" :aria-busy="loading" aria-label="资料目录"><header><h2>{{ schema.label }}名录</h2><span>{{ state.total }} 条</span><button v-if="state.query.keyword" class="rd-query-chip" :title="state.query.keyword" @click="keyword = ''; submit()">{{ state.query.keyword }} ×</button></header>
        <div class="rd-table-scroll"><p v-if="loading" class="rd-loading" role="status">正在更新目录…</p><div v-if="error" class="rd-empty"><p role="alert">{{ error }}</p><button class="rd-secondary" @click="data.load()">重试读取</button></div><table v-else><thead><tr><th>{{ schema.label }}</th><th>{{ kind === 'ships' ? '船型 / 船公司' : kind === 'accounts' ? '角色' : kind === 'ship-types' ? '排序' : '联系人' }}</th><th>状态</th></tr></thead><tbody><tr v-for="row in state.rows" :key="row.id" :class="{ selected: state.selectedId === row.id }"><td><button class="rd-row-name" :title="row.name" @click="data.select(row.id)">{{ row.name }}</button><small>{{ row.code }}</small></td><td><template v-if="kind === 'ships'"><span>{{ row.fields.shipTypeName || '—' }}</span><small>{{ row.fields.shippingCompanyName || '—' }}</small></template><template v-else-if="kind === 'accounts'">{{ schema.fields[0]?.options?.find(option => option.code === row.fields.roleCode)?.name || row.fields.roleName || '—' }}</template><template v-else-if="kind === 'ship-types'">{{ row.fields.sortNo }}</template><template v-else>{{ row.fields.contactName || '—' }}<small>{{ row.fields.contactPhone || '—' }}</small></template></td><td><span class="rd-status" :class="{ disabled: row.status === 'DISABLED' }">{{ statusName(kind, row.status) }}</span></td></tr></tbody></table><p v-if="!loading && !error && !state.rows.length" class="rd-empty">没有符合条件的{{ schema.label }}</p></div>
        <footer class="rd-pager"><span>第 {{ state.query.page }} / {{ pages }} 页 · 共 {{ state.total }} 条</span><div><button class="rd-quiet" :disabled="loading || state.query.page <= 1" @click="data.load({ ...state.query, page: state.query.page - 1 })">上一页</button><button class="rd-quiet" :disabled="loading || state.query.page >= pages" @click="data.load({ ...state.query, page: state.query.page + 1 })">下一页</button></div></footer>
      </section>
      <ReferenceDetail :kind="kind" :detail="detail" :loading="detailLoading" :error="detailError" :write-blocked="!!unknownKey" @retry="data.select(state.selectedId)" @edit="!unknownKey && editor?.open('UPDATE', detail)" @status="!unknownKey && editor?.open('SET_STATUS', detail)" @reset-password="!unknownKey && editor?.open('RESET_PASSWORD', detail)" @appointment="id => emit('appointment', id)" @linked="linked" @browse="browse" />
      </div>
      <ReferenceEditor ref="editor" :kind="kind" :session="accountSession" @saved="changed" @unknown="unknown" @reload="data.invalidate" @unauthorized="unauthorized" />
    </template>
  </section>
</template>
