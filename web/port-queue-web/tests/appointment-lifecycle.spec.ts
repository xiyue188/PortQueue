// 验证撤销与变更时的关联影响预览，以及用户确认后的页面反馈。
import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import type { AppointmentDetail } from '../src/types/appointment'
import type { BerthSchedule, BerthVisitDetail } from '../src/types/berth'
import type { AnchorageQueue } from '../src/types/anchorage'
import { resourceIssue } from '../src/utils/berthPlanning'
import { loginAnchorage } from './anchorage-support'

test.skip(!process.env.PORTQUEUE_UI_WRITES, '需要显式启用隔离数据库写入验收。')

async function get<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path)
  expect(response.ok(), await response.text()).toBeTruthy()
  return response.json()
}
async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const session = await get<{ csrfToken: string }>(page, '/api/session')
  const response = await page.request.post(path, { data, headers: { 'X-CSRF-TOKEN': session.csrfToken } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return response.json()
}
async function prepareArrival(page: Page, days: number) {
  await loginAnchorage(page, 'pq.admin')
  const { items } = await get<{ items: Array<{ anchorageId: string; statusCode: string; capacity: number | null; occupiedCount: number }> }>(page, '/api/anchorages')
  const area = items.find(item => item.statusCode === 'AVAILABLE' && (item.capacity === null || item.occupiedCount < item.capacity))
  expect(area).toBeTruthy()
  const queue = await Promise.all(items.map(item => get<AnchorageQueue>(page, '/api/anchorages/' + item.anchorageId + '/queue')))
  const atAnchor = new Set(queue.flatMap(item => [...item.items, ...item.cancelled]).filter(stay => stay.enteredAt && !stay.leftAt).map(stay => stay.shipId))
  const from = new Date(Date.now() + days * 86_400_000)
  from.setUTCMinutes(0, 0, 0)
  const to = new Date(from.getTime() + 4 * 3_600_000)
  const schedule = await get<BerthSchedule>(page, '/api/berths/schedule?' + new URLSearchParams({ from: from.toISOString(), to: to.toISOString() }))
  const resources = schedule.resources.filter(resource =>
    !schedule.occupancies.some(occupancy => occupancy.berthId === resource.berthId) &&
    !schedule.revisions.some(revision => revision.berthId === resource.berthId && revision.isCurrent && revision.confirmedAt))
  const list = await get<{ items: BerthVisitDetail[] }> (page, '/api/berths/visits?scope=all&pageSize=100')
  const pairs = list.items.filter(item => !atAnchor.has(item.shipId))
    .map(item => ({ item, berth: resources.find(resource => !resourceIssue(resource, { ...item, declaredDraftM: Math.min(item.declaredDraftM, 6) })) }))
  const pair = pairs.find(candidate => candidate.berth)
  expect(pair).toBeTruthy()
  const source = pair!.item
  const berth = pair!.berth!
  const { appointmentId } = await post<{ appointmentId: string }>(page, '/api/appointments', {
    submit: true, requestKey: crypto.randomUUID(),
    data: { shipId: source.shipId, requestedArrivalAt: from, requestedDepartureAt: to, plannedArrivalAt: from,
      plannedDepartureAt: to, cargoTeu: 120, estimatedOperationHours: 4, declaredDraftM: Math.min(source.declaredDraftM, 6),
      priorityLevel: 3, dangerousGoodsFlag: false },
  })
  const appointment = '/api/appointments/' + appointmentId
  const initial = await get<AppointmentDetail>(page, appointment)
  await post(page, appointment + '/review', { expectedVersion: initial.editVersion, decision: 'APPROVED', reviewComment: '原批准意见' })
  const approved = await get<AppointmentDetail>(page, appointment)
  const { queueEntryId } = await post<{ queueEntryId: string }>(page, '/api/anchorages/' + area!.anchorageId + '/entries', {
    appointmentId, eventTime: approved.reviewedAt, remark: '验收实船在锚',
  })
  const visitPath = '/api/berths/visits/' + appointmentId
  const write = { berthId: berth.berthId, plannedBerthingAt: from, plannedUnberthingAt: to, reason: '原窗口' }
  await post(page, visitPath + '/draft', { ...write, requestKey: crypto.randomUUID() })
  const original = (await get<BerthVisitDetail>(page, visitPath)).versions[0]!
  await post(page, visitPath + '/confirm', {
    requestKey: crypto.randomUUID(), expectedPlanStatusCode: 'DRAFT', revisionId: original.revisionId,
    expectedCurrentRevisionId: original.revisionId, expectedLatestRevisionId: original.revisionId,
  })
  await page.goto('/#appointments')
  await page.getByLabel('预约关键词', { exact: true }).fill(initial.appointmentNo)
  await page.getByRole('button', { name: '查询', exact: true }).click()
  await expect(page.locator('#appointment-detail')).toContainText(initial.appointmentNo)
  return { appointment, appointmentId, visitPath, queueEntryId, original, from, to, anchorageId: area!.anchorageId }
}

async function evidence(page: Page, stage: string, name: string) {
  const directory = '../../artifacts/' + stage
  await mkdir(directory, { recursive: true })
  for (const [width, height] of [[1366, 768], [1440, 900], [1920, 1080]] as const) {
    await page.setViewportSize({ width, height })
    await page.screenshot({ path: directory + '/' + name + '-' + width + '.png' })
  }
}

test('3D2 撤销释放窗口并保留在场，回执核对后仍可登记离锚', async ({ page }) => {
  const record = await prepareArrival(page, 21)
  await page.getByRole('button', { name: '撤销预约', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: '撤销预约' })
  await expect(confirmation).toContainText('释放')
  await expect(confirmation).toContainText('仍在锚地')
  await confirmation.getByLabel('撤销原因').fill('船方撤回本次预约')
  await evidence(page, 'stage3d2', 'cancel-preview')
  let writes = 0
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === record.appointment + '/cancel') writes++ })
  await page.route(url => url.pathname === record.appointment + '/cancel', async route => {
    expect((await route.fetch()).ok()).toBeTruthy()
    await route.abort()
  }, { times: 1 })
  await confirmation.getByRole('button', { name: '确认撤销' }).click()
  await confirmation.getByRole('button', { name: '核对操作结果' }).click()
  await expect(confirmation).not.toBeVisible()
  expect(writes).toBe(1)
  await expect(page.locator('#appointment-detail')).toContainText('已撤销')
  expect((await get<BerthVisitDetail>(page, record.visitPath)).planStatusCode).toBe('CANCELLED')
  const schedule = await get<BerthSchedule>(page, '/api/berths/schedule?' + new URLSearchParams({ from: record.from.toISOString(), to: record.to.toISOString() }))
  expect(schedule.revisions.some(revision => revision.revisionId === record.original.revisionId)).toBe(false)
  const queue = await get<AnchorageQueue>(page, '/api/anchorages/' + record.anchorageId + '/queue')
  expect(queue.items.some(stay => stay.queueEntryId === record.queueEntryId)).toBe(false)
  expect(queue.cancelled.some(stay => stay.queueEntryId === record.queueEntryId && stay.leftAt === null)).toBe(true)
  await page.getByRole('button', { name: '查看锚地停留' }).click()
  await page.getByRole('button', { name: '登记离锚', exact: true }).click()
  const leave = page.getByRole('dialog', { name: '登记离锚' })
  await leave.getByRole('button', { name: '确认保存' }).click()
  await expect(leave).not.toBeVisible()
  expect((await get<{ leftAt: string | null }>(page, '/api/anchorage-stays/' + record.queueEntryId)).leftAt).toBeTruthy()
})

test('3D3 变更原批准条件后重审，原时段作为新草稿重新确认', async ({ page }) => {
  const record = await prepareArrival(page, 24)
  await page.getByRole('button', { name: '变更并提请复审' }).click()
  const editor = page.getByRole('dialog', { name: '变更并提请复审' })
  await expect(editor.getByLabel('船舶', { exact: true })).not.toBeEditable()
  await editor.getByLabel('集装箱量（TEU）').fill('185')
  await editor.getByLabel('变更原因').fill('船方更新装卸申报')
  await editor.getByRole('button', { name: '预览变更' }).click()
  const confirm = page.getByRole('dialog', { name: '确认变更并提请复审' })
  await expect(confirm).toContainText('120 → 185')
  await expect(confirm).toContainText('暂停排队')
  await evidence(page, 'stage3d3', 'change-preview')
  await confirm.getByRole('button', { name: '确认提交' }).click()
  await expect(confirm).not.toBeVisible()
  const detail = page.locator('#appointment-detail')
  await expect(detail).toContainText('待审核')
  const draft = await get<BerthVisitDetail>(page, record.visitPath)
  expect(draft.planStatusCode).toBe('DRAFT')
  expect(draft.versions.find(version => version.isCurrent)?.confirmedAt).toBeNull()
  await detail.getByRole('button', { name: '查看锚地停留' }).click()
  await expect(page.locator('.aq-state')).toHaveText('暂停排队')
  await page.getByRole('navigation', { name: '业务导航' }).getByRole('button', { name: '进港预约', exact: true }).click()
  await detail.getByText('历次申报', { exact: true }).click()
  await detail.getByText(/· 已批准/).click()
  await expect(detail).toContainText('原批准意见')
  await expect(detail).toContainText('船方更新装卸申报')
  await detail.getByRole('button', { name: '批准预约' }).click()
  await page.getByRole('button', { name: '确认批准' }).click()
  await expect(detail).toContainText('已批准')
  const restored = await get<AnchorageQueue>(page, '/api/anchorages/' + record.anchorageId + '/queue')
  expect(restored.items.at(-1)?.queueEntryId).toBe(record.queueEntryId)
  await detail.getByRole('button', { name: '查看泊位安排' }).click()
  await expect(page.locator('.bp-state')).toHaveText('草稿')
  await page.getByRole('button', { name: '确认安排', exact: true }).click()
  await page.getByRole('button', { name: '确认生效', exact: true }).click()
  await expect(page.locator('.bp-state')).toHaveText('已确认')
  const revised = await get<BerthVisitDetail>(page, record.visitPath)
  expect(revised.versions.find(version => version.isCurrent)?.revisionId).not.toBe(record.original.revisionId)
})
