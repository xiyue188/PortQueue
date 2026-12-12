<script setup lang="ts">
// 核对账号所属角色和联系信息，让授权身份与普通资料字段分开展示。
defineProps<{ roleCode: string; phone?: string }>()
// 四种单角色的既有职责只供核对；真正授权仍由会话、API和数据库重验。
const roles = [{ code: 'ADMIN', name: '管理员', task: '资料维护与全部办理' }, { code: 'DISPATCHER', name: '调度员', task: '预约登记、队列与排期' }, { code: 'REVIEWER', name: '审核员', task: '预约审核' }, { code: 'RECORDER', name: '记录员', task: '实际作业登记' }]
</script>
<template><div class="rd-account-identity"><span class="rd-account-symbol"><svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><circle cx="16" cy="10" r="5" stroke="currentColor" stroke-width="1.5"/><path d="M6 29v-4c0-10 20-10 20 0v4" stroke="currentColor" stroke-width="1.5"/></svg></span><div><h3>{{ roles.find(role => role.code === roleCode)?.name }}</h3><p>{{ roles.find(role => role.code === roleCode)?.task }}</p></div></div><dl class="rd-account-phone"><dt>联系电话</dt><dd>{{ phone || '—' }}</dd></dl><section class="rd-role-section"><h3>角色与办理范围</h3><table class="rd-role-matrix"><thead><tr><th>角色</th><th>主要办理</th></tr></thead><tbody><tr v-for="role in roles" :key="role.code" :class="{ active: role.code === roleCode }"><td>{{ role.name }}</td><td>{{ role.task }}</td></tr></tbody></table></section></template>
