<script setup lang="ts">
// 呈现港口、码头与设施的从属关系，避免仅凭同名资源判断归属。
import type { ReferenceKind, ReferenceRecord } from '../../types/referenceData'
import { statusName } from '../../utils/referenceDataSchema'
defineProps<{ kind: ReferenceKind; rows: ReferenceRecord[]; selectedId: string; parentName: string; parentId: string; keyword: string; loading: boolean; error: string; total: number; page: number; pages: number }>()
const emit = defineEmits<{ kind: [value: ReferenceKind]; select: [id: string]; page: [page: number]; clearParent: []; clearKeyword: []; retry: [] }>()
const kinds: Array<{ kind: ReferenceKind; name: string }> = [{ kind: 'ports', name: '港口' }, { kind: 'terminals', name: '码头' }, { kind: 'berths', name: '泊位' }, { kind: 'anchorages', name: '锚地' }]
</script>
<template><section class="rd-directory glass-panel rd-facilities" :aria-busy="loading" aria-label="设施资源"><header><h2>设施资源</h2><span>{{ total }} 项</span><button v-if="keyword" class="rd-query-chip" :title="keyword" @click="emit('clearKeyword')">{{ keyword }} ×</button></header>
  <nav class="rd-resource-route" aria-label="资源层级"><template v-for="(item, index) in kinds" :key="item.kind"><span v-if="index === 1 || index === 2" aria-hidden="true">›</span><button :aria-current="kind === item.kind ? 'page' : undefined" @click="emit('kind', item.kind)">{{ item.name }}</button></template></nav>
  <div v-if="parentId" class="rd-parent-context"><strong>{{ parentName || '已筛选所属资源' }}</strong><button class="rd-link" @click="emit('clearParent')">查看全部</button></div>
  <div class="rd-resource-scroll"><p v-if="loading" class="rd-loading" role="status">正在更新资源…</p><div v-if="error" class="rd-empty"><p role="alert">{{ error }}</p><button class="rd-secondary" @click="emit('retry')">重试读取</button></div><div v-else class="rd-resource-grid">
    <button v-for="row in rows" :key="row.id" class="rd-resource-card" :aria-pressed="row.id === selectedId" @click="emit('select', row.id)"><strong>{{ row.name }}</strong><small>{{ row.code }}</small><span class="rd-capability" v-if="kind === 'berths'">{{ row.fields.lengthM }} m · {{ row.fields.maxDraftM }} m 吃水</span><span v-else-if="kind === 'anchorages'" class="rd-capability">{{ row.fields.capacityVesselCount ? `容量 ${row.fields.capacityVesselCount} 艘` : '未设容量' }}</span><span v-else class="rd-capability">{{ row.fields.portName || row.fields.countryCode || '—' }}</span><span class="rd-status" :class="{ disabled: row.status === 'DISABLED' }">{{ statusName(kind, row.status) }}</span></button>
  </div><p v-if="!error && !loading && !rows.length" class="rd-empty">没有符合条件的设施</p></div>
  <footer class="rd-pager"><span>第 {{ page }} / {{ pages }} 页 · 共 {{ total }} 项</span><div><button class="rd-quiet" :disabled="loading || page <= 1" @click="emit('page', page - 1)">上一页</button><button class="rd-quiet" :disabled="loading || page >= pages" @click="emit('page', page + 1)">下一页</button></div></footer>
</section></template>
