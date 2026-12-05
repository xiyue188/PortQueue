// 此文件只验证正式 Vue 与固定 HTTP 契约；不连接 SQL、不替代真实数据库验收。
import { test, expect, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import type { ReferenceCommand, ReferenceKind, ReferenceRecord } from '../src/types/referenceData'
const stamp = '2026-12-05T10:00:00+08:00', snapshot = 'a'.repeat(64)
const ship = (n: number): ReferenceRecord => ({ id: String(n), code: String(9411000 + n), name: n === 1 ? '海岚晨晖' : `远洋${n}号`, status: 'ACTIVE', fields: { imoNo: String(9411000 + n), mmsi: String(413100000 + n), shipTypeItemId: '1', shipTypeName: '集装箱船', shippingCompanyId: '1', shippingCompanyName: '海岚航运有限公司', lengthM: '238.00', breadthM: '32.20', maxDraftM: '12.50', grossTonnage: '56000.00', deadweightT: '70000.00' } })
async function mock(page: Page, role = 'ADMIN', mode = '') {
  let user: string | null = role, receipt: { kind: string; id: string; action: string; replayed: boolean } | undefined
  const commands: Array<{ kind: string; command: ReferenceCommand }> = [], records: Partial<Record<ReferenceKind, ReferenceRecord[]>> = { ships: Array.from({ length: 24 }, (_, i) => ship(i + 1)), companies: [{ id: '1', code: 'HAILAN', name: '海岚航运有限公司', status: 'ACTIVE', fields: { contactName: '陈海', contactPhone: '021-12345678' } }], 'ship-types': [{ id: '1', code: 'CONTAINER', name: '集装箱船', status: 'ENABLED', fields: { sortNo: '1', description: '' } }] }
  Object.assign(records, { ports: [{ id: '1', code: 'SH-YS', name: '上海洋山深水港', status: 'ENABLED', fields: { countryCode: 'CN', timezone: 'Asia/Shanghai', longitude: '122.0667', latitude: '30.6167' } }], terminals: [{ id: '1', code: 'YS-T01', name: '洋山集装箱一期码头', status: 'AVAILABLE', fields: { portId: '1', portName: '上海洋山深水港', terminalTypeCode: 'CONTAINER', contactPhone: '021-80000001' } }], anchorages: [{ id: '1', code: 'YS-A01', name: '洋山待泊锚地', status: 'AVAILABLE', fields: { portId: '1', portName: '上海洋山深水港', anchorageTypeCode: 'WAITING', capacityVesselCount: '18', longitude: '122.10', latitude: '30.65' } }], berths: Array.from({ length: 9 }, (_, i) => ({ id: String(i + 1), code: `YS-B0${i + 1}`, name: `集装箱${i + 1}号泊位`, status: 'AVAILABLE', fields: { terminalId: '1', terminalName: '洋山集装箱一期码头', berthTypeCode: 'CONTAINER', lengthM: String(350 + i * 10), maxDraftM: '16.00', maxDwt: '150000', remark: null, supportedShipTypeIds: '1', supportedShipTypeNames: '集装箱船' } })) })
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname, parts = path.split('/'), kind = parts[3] as ReferenceKind
    if (!path.startsWith('/api/')) return route.fallback()
    const respond = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === '/api/session/logout') { user = null; return respond({ user: null, permissions: { canRegisterAppointment: false, canReviewAppointment: false }, csrfToken: 'next' }) }
    if (path === '/api/session') return respond({ user: user ? { userId: '1', username: 'pq.admin', displayName: '管理员', roleCode: user, roleName: user === 'ADMIN' ? '管理员' : '调度员' } : null, permissions: { canRegisterAppointment: !!user, canReviewAppointment: user === 'ADMIN' }, csrfToken: 'token' })
    if (path.startsWith('/api/reference-data/requests/')) return receipt ? respond(receipt) : respond({ code: 'NOT_FOUND' }, 404)
    if (parts[2] !== 'reference-data') return respond({})
    if (parts[4] === 'commands') {
      expect(route.request().headers()['x-csrf-token']).toBe('token')
      const command = route.request().postDataJSON() as ReferenceCommand; commands.push({ kind, command })
      if (mode === 'expired') { user = null; return respond({ code: 'UNAUTHENTICATED' }, 401) }
      if (mode === 'conflict') return respond({ code: 'REFERENCE_SNAPSHOT_CHANGED', detail: '资料已变化。' }, 409)
      if (mode === 'protected') return respond({ code: 'IN_USE', detail: '该资料仍有有效到访，不能停用。' }, 409)
      const rows = records[kind] ?? (records[kind] = [])
      const id = command.id ?? String(rows.length + 1), previous = rows.find(r => r.id === id)
      if (command.data) { const row = { id, ...command.data }; if (previous) Object.assign(previous, row); else rows.unshift(row) }
      receipt = { kind, id, action: command.action, replayed: false }
      if (mode === 'unknown') return route.abort('failed')
      return respond(receipt)
    }
    const rows = records[kind] ?? []
    if (parts[4]) { const row = rows.find(r => r.id === parts[4]); return row ? respond({ record: row, snapshot, impacts: [{ id: 'impact-1', label: '当前引用', detail: '关联记录保留，变更由事务重验。', appointmentId: null }], history: [{ id: '1', action: 'CREATE', actorName: '管理员', recordedAt: stamp, reason: '登记资料', changes: [] }] }) : respond({}, 404) }
    const q = url.searchParams, keyword = q.get('keyword') ?? '', status = q.get('status'), p = Number(q.get('page') ?? 1), pageSize = Number(q.get('pageSize') ?? 20), filtered = rows.filter(r => (!keyword || r.name.includes(keyword) || r.code.includes(keyword)) && (!status || r.status === status))
    return respond({ kind, page: p, pageSize, totalCount: filtered.length, items: filtered.slice((p - 1) * pageSize, p * pageSize) })
  })
  return { commands, records }
}
const editor = (page: Page) => page.locator('.rd-dialog')
async function newCompany(page: Page) {
  await page.getByRole('button', { name: '船公司', exact: true }).click(); await page.getByRole('button', { name: '新增船公司', exact: true }).click()
  await editor(page).getByLabel('公司代码').fill('HAIFENG'); await editor(page).getByLabel('船公司名称').fill('海风航运有限公司'); await editor(page).getByLabel('办理原因').fill('登记合作公司')
  await editor(page).getByRole('button', { name: '核对资料' }).click()
}
test('完整分页与已提交条件独立于输入和详情', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', e => { errors.push(e.message); console.log(e.stack) }); await mock(page); await page.goto('/#reference-data')
  await expect(page.locator('.rd-profile-head h2')).toHaveText('海岚晨晖'); await expect(page.locator('.rd-table-scroll tbody tr')).toHaveCount(20)
  await page.getByRole('button', { name: '下一页', exact: true }).click(); await expect(page.locator('.rd-table-scroll tbody tr')).toHaveCount(4)
  await page.getByLabel('资料关键词').fill('远洋22'); await expect(page.locator('.rd-table-scroll tbody tr')).toHaveCount(4)
  await page.getByRole('button', { name: '查询', exact: true }).click(); await expect(page.locator('.rd-table-scroll tbody tr')).toHaveCount(1)
  await page.locator('.rd-row-name').click(); await expect(page.locator('.rd-profile-head h2')).toHaveText('远洋22号'); await expect(page.locator('.rd-query-chip')).toContainText('远洋22'); expect(errors).toEqual([])
})
test('新公司经过差异确认保存，输入不含只读派生字段', async ({ page }) => {
  const state = await mock(page); await page.goto('/#reference-data'); await newCompany(page); await expect(editor(page).getByLabel('资料变更预览')).toContainText('海风航运有限公司'); await editor(page).getByRole('button', { name: '返回编辑' }).click(); await expect(editor(page).getByLabel('公司代码')).toHaveValue('HAIFENG'); await editor(page).getByRole('button', { name: '核对资料' }).click(); await editor(page).getByRole('button', { name: '确认保存' }).click(); await expect(page.locator('.rd-profile-head h2')).toHaveText('海风航运有限公司')
  expect(state.commands[0]?.command.data?.fields).toEqual({ contactName: null, contactPhone: null }); expect(state.commands[0]?.command.requestKey).toMatch(/^[a-f\d-]{36}$/)
})
test('未知保存可退出，原请求回执核对不重复写', async ({ page }) => {
  const state = await mock(page, 'ADMIN', 'unknown'); await page.goto('/#reference-data'); await newCompany(page); await editor(page).getByRole('button', { name: '确认保存' }).click(); await expect(editor(page)).not.toBeVisible(); await expect(page.locator('.rd-unknown')).toContainText('保存结果待核对'); await page.getByRole('button', { name: '进港预约', exact: true }).click(); await page.getByRole('button', { name: '基础资料', exact: true }).click(); await page.getByRole('button', { name: '核对结果', exact: true }).click(); await expect(page.locator('.rd-unknown')).not.toBeVisible(); expect(state.commands).toHaveLength(1)
})
test('401 清除资料和编辑，旧页面不保留管理入口', async ({ page }) => {
  await mock(page, 'ADMIN', 'expired'); await page.goto('/#reference-data'); await newCompany(page); await editor(page).getByRole('button', { name: '确认保存' }).click(); await expect(page.getByRole('heading', { name: '请先登录' })).toBeVisible(); await expect(editor(page)).toHaveCount(0); await expect(page.locator('.rd-table-scroll')).toHaveCount(0); await expect(page.locator('.side-nav').getByRole('button', { name: '基础资料' })).toHaveCount(0)
})
test('并发冲突关闭旧预览，启停保护反馈具体原因', async ({ page }) => {
  await mock(page, 'ADMIN', 'conflict'); await page.goto('/#reference-data'); await page.getByRole('button', { name: '编辑资料', exact: true }).click(); await editor(page).getByLabel('船舶名称').fill('更正后的船名'); await editor(page).getByLabel('办理原因').fill('核对登记'); await editor(page).getByRole('button', { name: '核对资料' }).click(); await editor(page).getByRole('button', { name: '确认保存' }).click(); await expect(editor(page).getByRole('alert')).toContainText('关联业务已变化'); await expect(editor(page).getByRole('button', { name: '确认保存' })).toHaveCount(0)
})
for (const role of ['DISPATCHER', 'REVIEWER', 'RECORDER']) test(`${role} hash直达无管理写入口`, async ({ page }) => { const state = await mock(page, role); await page.goto('/#reference-data'); await expect(page.getByRole('heading', { name: '无管理权限' })).toBeVisible(); await expect(page.getByRole('button', { name: '新增船舶' })).toHaveCount(0); expect(state.commands).toHaveLength(0) })
for (const size of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) test(`船舶资料桌面 ${size.width}`, async ({ page }) => {
  await page.setViewportSize(size); await mock(page); await page.goto('/#reference-data'); await expect(page.locator('.rd-profile-head h2')).toHaveText('海岚晨晖'); await expect(page.locator('.rd-vessel-image img')).toHaveJSProperty('complete', true)
  const bounds = await page.locator('.rd-detail').boundingBox(), footer = await page.locator('.rd-detail-footer').boundingBox(); expect(bounds!.width).toBeGreaterThanOrEqual(360); expect(footer!.y + footer!.height).toBeLessThanOrEqual(size.height - 35)
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBeTruthy()
  await page.screenshot({ path: fileURLToPath(new URL(`../../../artifacts/stage7d/frontend-ships-${size.width}.png`, import.meta.url)) })
})
test('设施HTML原型先行：资源层级、能力预览、取消与在用保护', async ({ page }) => {
  const requests: string[] = []; page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  await page.goto(new URL('../../../docs/design/facility-prototype/index.html', import.meta.url).href)
  await expect(page.locator('.profile-head h2')).toHaveText('集装箱1号泊位')
  for (const size of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) { await page.setViewportSize(size); expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBeTruthy(); await page.screenshot({ path: fileURLToPath(new URL(`../../../artifacts/stage7d/prototype-facilities-${size.width}.png`, import.meta.url)) }) }
  await page.locator('#edit').click(); await page.locator('[name=lengthM]').fill('300'); await page.locator('#reason').fill('核对能力'); await page.locator('#form').getByRole('button', { name: '核对资料' }).click(); await expect(page.locator('#changes')).toContainText('300'); await page.locator('#save').click(); await expect(page.locator('#error')).toContainText('存在已确认计划'); await page.locator('#cancel').click()
  await page.getByRole('button', { name: '港口', exact: true }).click(); await page.getByRole('button', { name: '查看码头' }).click(); await expect(page.locator('#parent-name')).toHaveText('上海洋山深水港'); await page.getByRole('button', { name: '查看泊位' }).click(); await expect(page.locator('#parent-name')).toHaveText('洋山集装箱一期码头'); expect(requests).toEqual([])
})
test('设施正式资源浏览与能力预览绑定快照，支持船型显示名称', async ({ page }) => {
  const state = await mock(page); await page.goto('/#reference-data'); await page.getByRole('button', { name: '港口与设施', exact: true }).click(); await expect(page.locator('.rd-profile-head h2')).toHaveText('上海洋山深水港'); await expect(page.locator('.rd-detail-footer').getByRole('button', { name: '停用', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '查看码头', exact: true }).click(); await expect(page.locator('.rd-parent-context')).toContainText('上海洋山深水港'); await expect(page.locator('.rd-profile-head h2')).toHaveText('洋山集装箱一期码头'); await page.getByRole('button', { name: '查看泊位', exact: true }).click(); await expect(page.locator('.rd-profile-head h2')).toHaveText('集装箱1号泊位')
  await page.getByRole('button', { name: '编辑资料', exact: true }).click(); await expect(editor(page).getByRole('button', { name: '移除集装箱船' })).toBeVisible(); await editor(page).getByLabel('泊位长度 (m)', { exact: true }).fill('360.50'); await editor(page).getByLabel('办理原因').fill('更正测量'); await editor(page).getByRole('button', { name: '核对资料' }).click(); await expect(editor(page).getByLabel('资料变更预览')).toContainText('360.50'); await editor(page).getByRole('button', { name: '确认保存' }).click(); await expect(page.locator('.rd-feedback')).toContainText('资料已保存')
  const command = state.commands[0]?.command; expect(command?.expectedSnapshot).toBe(snapshot); expect(command?.data?.fields.lengthM).toBe('360.50'); expect(command?.data?.fields.supportedShipTypeIds).toBe('1'); expect(command?.data?.fields).not.toHaveProperty('terminalName')
})
for (const size of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) test(`设施正式桌面 ${size.width}`, async ({ page }) => {
  await page.setViewportSize(size); await mock(page); await page.goto('/#reference-data'); await page.getByRole('button', { name: '港口与设施', exact: true }).click(); await page.getByRole('button', { name: '泊位', exact: true }).click(); await expect(page.locator('.rd-profile-head h2')).toHaveText('集装箱1号泊位'); expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBeTruthy(); await page.screenshot({ path: fileURLToPath(new URL(`../../../artifacts/stage7d/frontend-facilities-${size.width}.png`, import.meta.url)) })
})
test('新公司→船舶且总吨载重吨选填，均使用真实候选契约', async ({ page }) => {
  const state = await mock(page); await page.goto('/#reference-data'); await newCompany(page); await editor(page).getByRole('button', { name: '确认保存' }).click(); await expect(page.locator('.rd-feedback')).toContainText('资料已保存'); await page.getByRole('button', { name: '船舶', exact: true }).click(); await page.getByRole('button', { name: '新增船舶', exact: true }).click()
  for (const [label, value] of Object.entries({ '船舶名称': '海风新程', 'IMO': '9411999', 'MMSI': '413909999', '船长 (m)': '225.50', '船宽 (m)': '31.20', '最大吃水 (m)': '11.80' })) await editor(page).getByLabel(label, { exact: true }).fill(value)
  await editor(page).getByRole('combobox', { name: '船型', exact: true }).click(); await editor(page).getByRole('listbox', { name: '船型' }).getByRole('button').click(); await editor(page).getByRole('combobox', { name: '船公司', exact: true }).fill('海风'); await editor(page).getByRole('listbox', { name: '船公司' }).getByRole('button').click(); await editor(page).getByLabel('办理原因').fill('登记新船'); await editor(page).getByRole('button', { name: '核对资料' }).click(); await expect(editor(page).getByLabel('资料变更预览')).toContainText('海风航运有限公司'); await editor(page).getByRole('button', { name: '确认保存' }).click(); await expect(page.locator('.rd-profile-head h2')).toHaveText('海风新程'); expect(state.commands[1]?.command.data?.fields.grossTonnage).toBeNull(); expect(state.commands[1]?.command.data?.fields.deadweightT).toBeNull()
})


