<script setup lang="ts">
// 撤销和变更共用关联预览，区分有效排位、实际在场与计划窗口。
import type { AppointmentLifecycleImpact } from '../types/appointment'
import { formatDate } from '../utils/appointmentPresentation'
defineProps<{ impact: AppointmentLifecycleImpact; cancelling: boolean }>()
</script>

<template>
  <dl class="lifecycle-impact">
    <div>
      <dt>锚地队列</dt>
      <dd v-if="impact.queuePosition !== null">
        当前第 {{ impact.queuePosition }} 位，{{ cancelling ? '撤销后退出队列' : '提交后暂停排队' }}。
      </dd>
      <dd v-else>当前无有效队位。</dd>
    </div>
    <div>
      <dt>实际在场</dt>
      <dd v-if="impact.isAtAnchorage">{{ cancelling ? '撤销' : '提交' }}后船舶仍在锚地，可登记实际离锚。<template v-if="!cancelling">复审通过时仍在锚的船舶恢复到队尾。</template></dd>
      <dd v-else>当前无在锚停留。</dd>
    </div>
    <div>
      <dt>泊位安排</dt>
      <dd v-if="impact.planStatusCode === 'CONFIRMED' || impact.planStatusCode === 'DRAFT'">
        <strong>{{ impact.berthName }}<template v-if="impact.currentVersionNo"> · V{{ impact.currentVersionNo }}</template></strong>
        <span v-if="impact.plannedBerthingAt">{{ formatDate(impact.plannedBerthingAt) }} → {{ formatDate(impact.plannedUnberthingAt) }}</span>
        <template v-if="cancelling">{{ impact.planStatusCode === 'CONFIRMED' ? '取消原计划并释放窗口。' : '取消未确认的草稿。' }}</template>
        <template v-else>{{ impact.planStatusCode === 'CONFIRMED' ? '释放原窗口，原时段转为待确认草稿。' : '原时段转为待确认草稿。' }}复审通过后可复核、调整并确认。</template>
      </dd>
      <dd v-else>{{ cancelling ? '当前无待取消的计划。' : '当前无生效的计划窗口。' }}</dd>
    </div>
  </dl>
</template>
