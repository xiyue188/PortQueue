<script setup lang="ts">
// 维护泊位可接纳的船型集合，船型字典和泊位适配关系分别处理。
import { ref, watch } from 'vue'
import ReferencePicker from './ReferencePicker.vue'
import type { ReferenceRecord } from '../../types/referenceData'
const props = defineProps<{ modelValue: string; names?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; names: [value: string]; unauthorized: [] }>()
const candidate = ref(''), candidateName = ref(''), selected = ref<Array<{ id: string; name: string }>>([])
watch(() => props.modelValue, value => { const labels = (props.names ?? '').split(/[,，、]/); selected.value = (value ?? '').split(',').filter(Boolean).map((id, index) => ({ id, name: selected.value.find(r => r.id === id)?.name ?? labels[index]?.trim() ?? '已选船型' })) }, { immediate: true })
function publish() { const ordered = [...selected.value].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1); selected.value = ordered; emit('update:modelValue', ordered.map(r => r.id).join(',')); emit('names', ordered.map(r => r.name).join('、')) }
function add(row: ReferenceRecord) { if (!selected.value.some(r => r.id === row.id)) { selected.value.push({ id: row.id, name: row.name }); publish() }; candidate.value = ''; candidateName.value = '' }
function remove(id: string) { selected.value = selected.value.filter(r => r.id !== id); publish() }
</script>
<template><div class="rd-ship-types"><div class="rd-type-chips"><button v-for="item in selected" :key="item.id" type="button" :aria-label="`移除${item.name}`" @click="remove(item.id)">{{ item.name }} <span aria-hidden="true">×</span></button></div><ReferencePicker v-model="candidate" kind="ship-types" label="添加支持船型" :initial-name="candidateName" status="ENABLED" @selected="add" @unauthorized="emit('unauthorized')" /></div></template>
