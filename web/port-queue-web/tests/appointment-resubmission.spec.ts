// 验证驳回后的修改重提和历史回看，确保新旧申报可以区分。
import { test, expect, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import type { AppointmentDetail } from '../src/types/appointment'

test.skip(!process.env.PORTQUEUE_UI_WRITES, '需要显式启用隔离数据库写入验收。')
const evidence = '../../artifacts/stage3d1'

async function post(page: Page, path: string, data: unknown) {
  const session = await (await page.request.get('/api/session')).json()
  return page.request.post(path, { data, headers: { 'X-CSRF-TOKEN': session.csrfToken } })
}

test('在同一到访更正并重申，核对响应丢失并追溯原驳回', async ({ page }) => {
  const login = await post(page, '/api/session/login', { username: 'pq.admin', password: '123456' })
  expect(login.ok()).toBeTruthy()
  const list = await (await page.request.get('/api/appointments')).json()
  const source: AppointmentDetail = await (await page.request.get(`/api/appointments/${list.items[0].appointmentId}`)).json()
  const now = new Date(Date.now() + 7 * 86_400_000)
  now.setUTCMilliseconds(0)
  const arrival = now.toISOString()
  const departure = new Date(now.getTime() + 24 * 3_600_000).toISOString()
  const created = await post(page, '/api/appointments', {
    requestKey: crypto.randomUUID(), submit: true,
    data: { shipId: source.shipId, plannedArrivalAt: arrival, plannedDepartureAt: departure,
      requestedArrivalAt: arrival, requestedDepartureAt: departure, cargoTeu: 120, estimatedOperationHours: 4,
      declaredDraftM: Math.min(source.maxDraftM, 6), priorityLevel: 3, dangerousGoodsFlag: false },
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const { appointmentId } = await created.json()
  const path = `/api/appointments/${appointmentId}`
  const initial: AppointmentDetail = await (await page.request.get(path)).json()
  const denied = await post(page, path + '/review', {
    decision: 'REJECTED', reviewComment: '请核对原集装箱量', expectedVersion: initial.editVersion,
  })
  expect(denied.ok()).toBeTruthy()
  await page.goto('/#appointments')
  await page.getByLabel('预约关键词', { exact: true }).fill(initial.appointmentNo)
  await page.getByRole('button', { name: '查询', exact: true }).click()
  const detail = page.locator('#appointment-detail')
  await expect(detail).toContainText(initial.appointmentNo)
  await page.getByRole('button', { name: '更正并重新申报' }).click()
  const drawer = page.getByRole('dialog', { name: '更正并重新申报' })
  await expect(drawer).toContainText('请核对原集装箱量')
  await expect(drawer.getByLabel('船舶', { exact: true })).toHaveValue(initial.shipName)
  await expect(drawer.getByLabel('船舶', { exact: true })).not.toBeEditable()
  await drawer.getByLabel('集装箱量（TEU）').fill('185')
  await mkdir(evidence, { recursive: true })
  await page.screenshot({ path: evidence + '/desktop-editor.png' })
  await drawer.getByRole('button', { name: '重新申报', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: '确认重新申报' })
  await confirm.getByRole('button', { name: '取消', exact: true }).click()
  await expect(drawer.getByLabel('集装箱量（TEU）')).toHaveValue('185')
  await page.setViewportSize({ width: 390, height: 780 })
  await drawer.getByRole('button', { name: '重新申报', exact: true }).click()
  await page.screenshot({ path: evidence + '/narrow-confirm.png' })
  const writes: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === path + '/resubmit' && request.method() === 'POST') writes.push(request.postData() ?? '')
  })
  await page.route(url => url.pathname === path + '/resubmit', route => route.abort(), { times: 1 })
  await confirm.getByRole('button', { name: '确认提交', exact: true }).click()
  await confirm.getByRole('button', { name: '核对重申结果' }).click()
  await expect(confirm).not.toBeVisible()
  await expect(drawer.getByLabel('集装箱量（TEU）')).toHaveValue('185')
  expect(writes).toHaveLength(1)
  const stillRejected: AppointmentDetail = await (await page.request.get(path)).json()
  expect(stillRejected.appointmentStatusCode).toBe('REJECTED')
  await drawer.getByRole('button', { name: '重新申报', exact: true }).click()
  await page.route(url => url.pathname === path + '/resubmit', async route => {
    const committed = await route.fetch()
    expect(committed.ok()).toBeTruthy()
    await route.abort()
  }, { times: 1 })
  await confirm.getByRole('button', { name: '确认提交', exact: true }).click()
  await confirm.getByRole('button', { name: '核对重申结果' }).click()
  await expect(confirm).not.toBeVisible()
  expect(writes).toHaveLength(2)
  const receipts = await (await page.request.get(path + '/resubmissions')).json()
  expect(receipts.map((receipt: { resubmissionKey: string }) => receipt.resubmissionKey)).toEqual([JSON.parse(writes[1]).requestKey])
  await expect(detail).toContainText(initial.appointmentNo)
  await expect(detail).toContainText('185 TEU')
  await expect(detail).toContainText('尚未审核')
  await detail.getByText('历次申报', { exact: true }).click()
  await detail.getByText(/· 已驳回/).click()
  await expect(detail).toContainText('请核对原集装箱量')
  await expect(detail).toContainText('120 TEU')
  await page.screenshot({ path: evidence + '/narrow-history.png' })
  const current: AppointmentDetail = await (await page.request.get(path)).json()
  expect([current.appointmentId, current.callNo, current.shipId]).toEqual([appointmentId, initial.callNo, initial.shipId])
  expect(current.appointmentStatusCode).toBe('PENDING')
  await detail.getByRole('button', { name: '批准预约' }).click()
  await page.getByRole('button', { name: '确认批准' }).click()
  await expect(detail).toContainText('已批准')
})
