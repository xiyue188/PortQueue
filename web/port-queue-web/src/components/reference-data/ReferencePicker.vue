<script setup lang="ts">
import { onScopeDispose, ref, watch } from 'vue'
import { fetchReferencePage } from '../../api/referenceData'
import type { ReferenceKind, ReferenceRecord } from '../../types/referenceData'
const props = defineProps<{ kind: ReferenceKind; modelValue: string; label: string; initialName?: string; disabled?: boolean; status?: string; required?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; selected: [row: ReferenceRecord] }>()
const text = ref(props.initialName ?? ''), rows = ref<ReferenceRecord[]>([]), open = ref(false), loading = ref(false), error = ref(''), page = ref(1), total = ref(0), composing = ref(false), focused = ref(-1)
let controller: AbortController | undefined, sequence = 0, timer: ReturnType<typeof setTimeout> | undefined, query = ''
watch(() => props.initialName, name => { if (!open.value) text.value = name ?? '' })
async function load(keyword = query, next = 1) {
  controller?.abort(); controller = new AbortController(); const current = ++sequence; loading.value = true; error.value = ''; focused.value = -1; query = keyword
  try { const result = await fetchReferencePage(props.kind, { keyword, status: props.status ?? (['companies', 'ships'].includes(props.kind) ? 'ACTIVE' : 'ENABLED'), parentId: '', page: next, pageSize: 20 }, controller.signal); if (current === sequence) { rows.value = result.items; total.value = result.totalCount; page.value = next } }
  catch (failure) { if (current === sequence) { rows.value = []; total.value = 0; error.value = failure instanceof Error ? failure.message : '候选读取失败。' } }
  finally { if (current === sequence) loading.value = false }
}
function change() { emit('update:modelValue', ''); controller?.abort(); sequence++; rows.value = []; open.value = true; clearTimeout(timer); if (!composing.value) timer = setTimeout(() => void load(text.value.trim()), 180) }
function choose(row: ReferenceRecord) { emit('update:modelValue', row.id); emit('selected', row); text.value = row.name; open.value = false }
function key(event: KeyboardEvent) {
  if (event.isComposing || composing.value) return
  if (event.key === 'Escape') { event.stopPropagation(); open.value = false }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); focused.value = Math.max(0, Math.min(rows.value.length - 1, focused.value + (event.key === 'ArrowDown' ? 1 : -1))) }
  if (event.key === 'Enter' && open.value) { event.preventDefault(); if (rows.value[focused.value]) choose(rows.value[focused.value]!) }
}
onScopeDispose(() => { sequence++; controller?.abort(); clearTimeout(timer) })
</script>
<template>
  <div class="rd-picker" @focusout="event => { if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node)) open = false }">
    <input v-model="text" :aria-label="label" :placeholder="`搜索${label}`" :disabled="disabled" :required="required" :aria-invalid="!!text && !modelValue" role="combobox" :aria-expanded="open" autocomplete="off" maxlength="150" @focus="open = true; load('', 1)" @input="change" @keydown="key" @compositionstart="composing = true" @compositionend="composing = false; change()" />
    <div v-if="open" class="rd-picker-options"><p v-if="loading" role="status">正在读取…</p><p v-if="error" role="alert">{{ error }}<button type="button" @click="load()">重试</button></p>
      <ul role="listbox" :aria-label="label"><li v-for="(row, index) in rows" :key="row.id" role="option" :aria-selected="row.id === modelValue" :class="{ focused: focused === index }"><button type="button" @mousedown.prevent @click="choose(row)"><strong>{{ row.name }}</strong><small>{{ row.code }}</small></button></li></ul>
      <p v-if="!loading && !error && !rows.length">没有符合条件的资料</p><footer><span>共 {{ total }} 条</span><button type="button" :disabled="loading || page <= 1" @click="load(query, page - 1)">上一页</button><button type="button" :disabled="loading || page * 20 >= total" @click="load(query, page + 1)">下一页</button></footer>
    </div>
  </div>
</template>
