// 管理资料清单与档案读取，换类别或退出管理身份后旧响应不得覆盖新选择。
import { computed, onScopeDispose, reactive, ref, watch, type ComputedRef } from 'vue'
import { fetchReferenceDetail, fetchReferencePage, ReferenceError } from '../api/referenceData'
import { queryFailure } from '../utils/queryFailure'
import type { SessionClient } from './useSession'
import { referenceKinds, type ReferenceDetail, type ReferenceKind, type ReferenceQuery, type ReferenceRecord } from '../types/referenceData'
export function useReferenceData(active: ComputedRef<boolean>, session: SessionClient) {
  const kind = ref<ReferenceKind>('ships')
  const states = reactive(Object.fromEntries(referenceKinds.map(k => [k, { query: { keyword: '', status: '', parentId: '', page: 1, pageSize: 20 }, pending: null, rows: [], total: 0, selectedId: '', stale: true, loadedAt: 0 }])) as unknown as Record<ReferenceKind, { query: ReferenceQuery; pending: ReferenceQuery | null; rows: ReferenceRecord[]; total: number; selectedId: string; stale: boolean; loadedAt: number }>)
  const state = computed(() => states[kind.value]), detail = ref<ReferenceDetail>(), loading = ref(false), detailLoading = ref(false), error = ref(''), detailError = ref('')
  const allowed = computed(() => session.session.value?.user?.roleCode === 'ADMIN')
  let sequence = 0, detailSequence = 0, listController: AbortController | undefined, detailController: AbortController | undefined
  let detailLoadedAt = 0
  const cacheDuration = 30_000
  function stop() { sequence++; detailSequence++; listController?.abort(); detailController?.abort(); loading.value = false; detailLoading.value = false }
  async function unauthorized(failure: unknown) { if (failure instanceof ReferenceError && [401,403].includes(failure.status)) { clear(); await session.refresh() } }
  async function load(next = { ...(state.value.pending ?? state.value.query) }) {
    if (!active.value || !allowed.value || document.hidden) return
    listController?.abort(); const request = new AbortController(); listController = request; const current = ++sequence, targetKind = kind.value, target = states[targetKind]
    target.pending = { ...next }; loading.value = true; error.value = ''
    try {
      const page = await fetchReferencePage(targetKind, next, request.signal)
      if (current !== sequence) return
      target.query = { ...next }; target.pending = null; target.rows = page.items; target.total = page.totalCount; target.stale = false; target.loadedAt = Date.now()
      if (!target.selectedId && page.items[0]) { target.selectedId = page.items[0].id; void select(target.selectedId) }
    } catch (failure) {
      if (current !== sequence) return
      target.rows = []; target.total = 0; target.stale = true; target.loadedAt = 0; error.value = queryFailure(failure, '读取失败，请重试。'); await unauthorized(failure)
    } finally { if (current === sequence) loading.value = false }
  }
  async function select(id: string) {
    detailController?.abort(); const request = new AbortController(); detailController = request; const current = ++detailSequence, targetKind = kind.value
    state.value.selectedId = id; detail.value = undefined; detailLoadedAt = 0; detailError.value = ''; detailLoading.value = true
    try { const result = await fetchReferenceDetail(targetKind, id, request.signal); if (current === detailSequence) { detail.value = result; detailLoadedAt = Date.now() } }
    catch (failure) { if (current === detailSequence) { detailError.value = queryFailure(failure, '详情读取失败。'); await unauthorized(failure) } }
    finally { if (current === detailSequence) detailLoading.value = false }
  }
  function clear() { stop(); detail.value = undefined; detailLoadedAt = 0; error.value = ''; detailError.value = ''; for (const k of referenceKinds) { states[k].rows = []; states[k].total = 0; states[k].stale = true; states[k].loadedAt = 0; states[k].selectedId = '' } }
  function invalidate() { stop(); for (const k of referenceKinds) { states[k].stale = true; states[k].loadedAt = 0 }; detail.value = undefined; detailLoadedAt = 0; if (active.value && allowed.value && !document.hidden) { void load(); if (state.value.selectedId) void select(state.value.selectedId) } }
  function resume() {
    if (!active.value || !allowed.value || document.hidden) { stop(); return }
    const expired = !state.value.loadedAt || Date.now() - state.value.loadedAt >= cacheDuration
    if (state.value.stale || state.value.pending || expired) void load()
    if (state.value.selectedId && (!detail.value || expired || Date.now() - detailLoadedAt >= cacheDuration)) void select(state.value.selectedId)
  }
  watch([active, allowed], resume, { immediate: true })
  watch(() => session.session.value?.user, () => { clear(); resume() })
  watch(kind, () => { stop(); detail.value = undefined; error.value = ''; detailError.value = ''; resume() })
  document.addEventListener('visibilitychange', resume)
  onScopeDispose(() => { stop(); document.removeEventListener('visibilitychange', resume) })
  return { kind, state, detail, loading, detailLoading, error, detailError, allowed, load, select, clear, invalidate, refresh: invalidate }
}

