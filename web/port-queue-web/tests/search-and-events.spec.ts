// 验证完整检索、动态分页/轮播及状态语义；业务数据读取本机真实 SQL API。
import { expect, test } from '@playwright/test'

// 查询读取当前开发库总量，不因用户新增或审核预约而误报产品故障。
let allCount = 0, approvedCount = 0
test.beforeEach(async ({ request }) => {
  allCount = (await (await request.get('/api/appointments')).json()).totalCount
  approvedCount = (await (await request.get('/api/appointments?status=APPROVED')).json()).totalCount
})

test('候选总量、继续加载与全部结果一致，状态不会截断全局搜索', async ({ page, request }) => {
  const data = await (await request.get('/api/appointments?pageSize=100')).json()
  await page.goto('/#appointments')
  await page.getByRole('button', { name: '待审核', exact: true }).click()
  const input = page.getByRole('combobox', { name: '预约关键词' })
  await input.click()
  await expect(page.locator('.search-result-heading')).toHaveText(`共 ${data.totalCount} 条匹配预约`)
  await expect(page.locator('.search-option')).toHaveCount(6)
  await page.getByRole('button', { name: '加载更多', exact: true }).click()
  await expect(page.locator('.search-option')).toHaveCount(12)
  await expect(page.locator('.search-option').nth(6)).toContainText(data.items[6].appointmentNo)
  await page.getByRole('button', { name: '查看全部结果' }).click()
  await expect(page.locator('.appointments-pane tbody tr')).toHaveCount(20)
  await expect(page.locator('.appointments-pane .pagination')).toContainText(`共 ${data.totalCount} 条`)
  for (const keyword of [data.items[0].imoNo, data.items[0].mmsi].filter(Boolean)) {
    await input.fill(keyword)
    await input.click()
    const expected = await (await request.get(`/api/appointments?keyword=${keyword}`)).json()
    await expect(page.locator('.search-result-heading')).toHaveText(`共 ${expected.totalCount} 条匹配预约`)
    await expect(page.locator('.search-option').first()).toContainText(expected.items[0].shipName)
  }
})

test('加载候选失败可重试，新关键词不会被旧分页覆盖', async ({ page }) => {
  await page.goto('/')
  const input = page.getByRole('combobox', { name: '预约关键词' })
  await input.click()
  await expect(page.locator('.search-option')).toHaveCount(6)
  const nextBatch = (url: URL) => url.pathname === '/api/appointments' && url.searchParams.get('pageSize') === '6' && url.searchParams.get('page') === '2'
  await page.route(nextBatch, route => route.fulfill({ status: 503, body: '{}' }))
  await page.getByRole('button', { name: '加载更多', exact: true }).click()
  await expect(page.locator('.search-message[role=alert]')).toBeVisible()
  await expect(page.locator('.search-option')).toHaveCount(6)
  await page.unroute(nextBatch)
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.search-option')).toHaveCount(12)
  let release: (() => void) | undefined
  let intercepted: (() => void) | undefined
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { intercepted = resolve })
  await page.route(url => url.pathname === '/api/appointments' && url.searchParams.get('page') === '3' && url.searchParams.get('pageSize') === '6', async route => {
    const response = await route.fetch()
    intercepted?.(); await held
    await route.fulfill({ response }).catch(() => { /* 关键词变化会取消这次分页。 */ })
  })
  await page.getByRole('button', { name: '加载更多', exact: true }).click()
  await started
  await input.fill('海岚')
  await expect(page.locator('.search-option').first()).toContainText('海岚')
  release?.()
  const names = await page.locator('.search-option strong').allTextContents()
  expect(names.every(name => name.includes('海岚'))).toBeTruthy()
})

test('动态翻页失败停止轮播，重试恢复原请求页的真实记录', async ({ page, request }) => {
  await page.goto('/')
  await expect(page.locator('.recent-events li')).toHaveCount(12)
  const expected = await (await request.get('/api/overview?eventsPage=2')).json()
  await page.route(url => url.pathname === '/api/overview' && url.searchParams.get('eventsPage') === '2', route => route.fulfill({ status: 503, body: '{}' }), { times: 1 })
  await page.getByRole('button', { name: '较早动态' }).click()
  await expect(page.locator('.recent-events [role=alert]')).toBeVisible()
  await expect(page.locator('.recent-events li')).toHaveCount(0)
  await expect(page.locator('.metric strong')).toHaveText(['—', '—', '—'])
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.recent-events li')).toHaveCount(12)
  await expect(page.locator('.event-range')).toContainText('13–24')
  await expect(page.locator('.recent-events .event-ship').first()).toHaveText(expected.recentEvents[0].shipName)
})

test('动态遍历完整历史，标题固定，暂停和关联预约可用', async ({ page, request }) => {
  const summary = await (await request.get('/api/overview')).json()
  await page.goto('/')
  await expect(page.locator('.recent-events li')).toHaveCount(12)
  const viewport = page.getByRole('region', { name: '港口动态记录' })
  const heading = await page.locator('.events-heading').boundingBox()
  await page.mouse.move(0, 0)
  await expect.poll(() => viewport.evaluate(element => element.scrollTop), { timeout: 7000 }).toBeGreaterThan(15)
  expect(await page.locator('.events-heading').boundingBox()).toEqual(heading)
  await page.getByRole('button', { name: '暂停动态滚动' }).click()
  const pausedTop = await viewport.evaluate(element => element.scrollTop)
  await page.waitForTimeout(500)
  expect(await viewport.evaluate(element => element.scrollTop)).toBe(pausedTop)
  const seen: string[] = []
  for (let batch = 1; batch <= Math.ceil(summary.totalEvents / 12); batch++) {
    const expected = await (await request.get(`/api/overview?eventsPage=${batch}`)).json()
    if (batch > 1) await page.getByRole('button', { name: '较早动态' }).click()
    await expect(page.locator('.recent-events .event-ship').first()).toHaveText(expected.recentEvents[0].shipName)
    await expect(page.locator('.event-range')).toContainText(`/ ${summary.totalEvents}`)
    seen.push(...await page.locator('.event-ship').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')!)))
  }
  expect(seen.length).toBe(summary.totalEvents)
  expect(new Set(seen).size).toBeGreaterThan(5)
  await expect(page.getByRole('button', { name: '较早动态' })).toBeDisabled()
  const label = await page.locator('.event-ship').first().getAttribute('aria-label')
  await page.locator('.event-ship').first().click()
  await expect(page.locator('#appointment-detail')).toContainText(label!.split('预约 ')[1])
  await expect(page.locator('.appointments-pane tbody tr')).toHaveCount(20)
  await expect(page.locator('.appointments-pane .pagination')).toContainText(`共 ${allCount} 条预约`)
})

test('完整入口与候选保留清单范围，筛选和分页仍能查看其他预约', async ({ page, request }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '查看全部预约', exact: true }).click()
  await expect(page.locator('.appointments-pane tbody tr')).toHaveCount(20)
  await expect(page.locator('.appointments-pane .pagination')).toContainText(`共 ${allCount} 条预约`)
  await expect(page.getByRole('combobox', { name: '预约关键词' })).toHaveValue('')
  await page.screenshot({ path: '../../.impeccable/review/details-with-full-list.png', fullPage: true })
  await page.getByRole('button', { name: '已批准', exact: true }).click()
  await expect(page.locator('.appointments-pane tbody tr')).toHaveCount(Math.min(20, approvedCount))
  await page.getByLabel('每页条数').selectOption('2')
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(page.locator('.page-number')).toHaveText('2')
  const rows = await page.locator('.appointments-pane tbody').innerText()
  const candidate = (await (await request.get('/api/appointments?status=COMPLETED')).json()).items[0]
  const input = page.getByRole('combobox', { name: '预约关键词' })
  await input.fill(candidate.appointmentNo)
  const option = page.getByRole('listbox', { name: '预约候选' }).getByRole('option').first()
  await expect(option).toContainText(candidate.appointmentNo)
  await option.click()
  await expect(page.locator('#appointment-detail')).toContainText(candidate.appointmentNo)
  await expect.poll(() => page.locator('.appointments-pane tbody').innerText()).toBe(rows)
  await expect(page.locator('.page-number')).toHaveText('2')
  await expect(page.getByRole('button', { name: '已批准', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(input).toHaveValue('')
  await page.locator('.appointments-pane .vessel-row').first().click()
  await expect(page.locator('#appointment-detail')).not.toContainText(candidate.appointmentNo)
  await page.screenshot({ path: '../../.impeccable/review/selection-preserves-list.png', fullPage: true })
  await input.fill('海岚')
  await page.getByRole('button', { name: '查询', exact: true }).click()
  await expect(page.locator('.applied-keyword')).toContainText('海岚')
  await page.getByRole('button', { name: '清除关键词筛选' }).click()
  await expect(page.locator('.applied-keyword')).toHaveCount(0)
  await expect(page.locator('.appointments-pane .pagination')).toContainText(`共 ${approvedCount} 条预约`)
})

test('独立详情失败可以恢复且不会清空清单，迟到详情不能覆盖新选择', async ({ page,request }) => {
  const overview=await(await request.get('/api/overview')).json()
  const eventDetail=await(await request.get(`/api/appointments/${overview.recentEvents[0].appointmentId}`)).json()
  const detailEndpoint = (url: URL) => /^\/api\/appointments\/\d+$/.test(url.pathname)
  await page.goto('/')
  await page.route(detailEndpoint, route => route.fulfill({ status: 503, body: '{}' }))
  await page.locator('.event-ship').first().click()
  await expect(page.locator('.detail-host [role=alert]')).toContainText('详情暂时无法读取')
  await expect(page.locator('.appointments-pane tbody tr')).toHaveCount(20)
  await page.unroute(detailEndpoint)
  await page.getByRole('button', { name: '重试详情' }).click()
  await expect(page.locator('#appointment-detail')).toContainText(eventDetail.appointmentNo)
  await page.getByRole('button', { name: '总览', exact: true }).click()
  let release: (() => void) | undefined
  let intercepted: (() => void) | undefined
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { intercepted = resolve })
  await page.route(detailEndpoint, async route => {
    const response = await route.fetch()
    intercepted?.(); await held
    await route.fulfill({ response }).catch(() => { /* 后选记录已取消旧详情请求。 */ })
  })
  await page.locator('.event-ship').first().click()
  await started
  const row = page.locator('.appointments-pane .vessel-row').first()
  const rowNo = await row.locator('small').innerText()
  await row.click()
  release?.()
  await expect(page.locator('#appointment-detail')).toContainText(rowNo)
  await expect(page.locator('.appointments-pane tbody tr')).toHaveCount(20)
})

test('清单失败后独立选择仍显示成功详情，保留清单错误与恢复入口', async ({ page }) => {
  const listEndpoint = (url: URL) => url.pathname === '/api/appointments' && url.searchParams.get('pageSize') === '20'
  await page.route(listEndpoint, route => route.fulfill({ status: 503, body: '{}' }))
  await page.goto('/#appointments')
  await expect(page.locator('.appointments-pane .records-panel [role=alert]')).toBeVisible()
  const input = page.getByRole('combobox', { name: '预约关键词' })
  await input.click()
  const candidate = page.getByRole('listbox', { name: '预约候选' }).getByRole('option').first()
  await expect(candidate).toBeVisible()
  const no = await candidate.locator('div span').innerText()
  await candidate.click()
  await expect(page.locator('#appointment-detail')).toContainText(no)
  await expect(page.locator('.appointments-pane .records-panel [role=alert]')).toBeVisible()
  await page.getByRole('button', { name: '总览', exact: true }).click()
  const event = page.locator('.event-ship').first()
  const eventNo = (await event.getAttribute('aria-label'))!.split('预约 ')[1]
  await event.click()
  await expect(page.locator('#appointment-detail')).toContainText(eventNo)
  await expect(page.locator('.appointments-pane .records-panel [role=alert]')).toBeVisible()
  await page.screenshot({ path: '../../.impeccable/review/detail-after-list-error.png', fullPage: true })
  await page.unroute(listEndpoint)
  await page.getByRole('button', { name: '重新查询', exact: true }).click()
  await expect(page.locator('.appointments-pane tbody tr')).toHaveCount(20)
})

test('自动到页尾换页，减少动画默认暂停，手动阅读与隐藏停止运动', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const viewport = page.getByRole('region', { name: '港口动态记录' })
  await expect(page.getByRole('button', { name: '继续动态滚动' })).toBeVisible()
  await expect(page.locator('.recent-events li')).toHaveCount(12)
  expect(await viewport.evaluate(element => element.scrollTop)).toBe(0)
  await page.getByRole('button', { name: '继续动态滚动' }).click()
  await page.mouse.move(0, 0)
  await viewport.evaluate(element => { element.scrollTop = element.scrollHeight })
  await expect(page.locator('.event-range')).toContainText('13–', { timeout: 7000 })
  await viewport.hover()
  const top = await viewport.evaluate(element => element.scrollTop)
  await page.waitForTimeout(500)
  expect(await viewport.evaluate(element => element.scrollTop)).toBe(top)
  await viewport.dispatchEvent('touchstart')
  await expect(page.getByRole('button', { name: '继续动态滚动' })).toBeVisible()
  await page.getByRole('button', { name: '继续动态滚动' }).click()
  await page.getByRole('navigation', { name: '业务导航' }).getByRole('button', { name: '进港预约', exact: true }).click()
  const hiddenViewport = page.locator('.events-viewport')
  const hiddenTop = await hiddenViewport.evaluate(element => element.scrollTop)
  await page.waitForTimeout(500)
  expect(await hiddenViewport.evaluate(element => element.scrollTop)).toBe(hiddenTop)
})

test('总览涵盖全部状态且不请求单船摘要，批准入口覆盖完整清单', async ({ page, request }) => {
  const summary = await (await request.get('/api/overview')).json()
  let listRequests = 0
  page.on('request', req => { if (new URL(req.url()).pathname === '/api/appointments') listRequests++ })
  await page.goto('/')
  await expect(page.locator('.state-distribution button')).toHaveCount(6)
  expect(listRequests).toBe(0)
  await expect(page.locator('.overview-pane tbody, .cycle-actions, .workflow-track, .metric-fact')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '进港流程' })).toBeVisible()
  for (const state of summary.appointmentStates) {
    const data = await (await request.get(`/api/appointments?status=${state.code}`)).json()
    expect(data.totalCount).toBe(state.count)
    await page.locator('.state-distribution button').filter({ has: page.locator(`.status-${state.code.toLowerCase()}`) }).click()
    await expect(page.locator('.appointments-pane .pagination')).toContainText(`共 ${data.totalCount} 条预约`)
    await expect(page.locator('.appointments-pane tbody tr')).toHaveCount(Math.min(data.totalCount, 20))
    await expect(page.getByLabel('预约关键词', { exact: true })).toHaveValue('')
    if (data.items.length) {
      await expect(page.locator('#appointment-detail .status-badge')).toHaveClass(new RegExp(`status-${state.code.toLowerCase()}`))
      await expect(page.locator('#appointment-detail .progress-track [aria-current="step"]')).toContainText({ DRAFT: '草稿', PENDING: '待审核', APPROVED: '已批准', COMPLETED: '已完成', REJECTED: '已驳回', CANCELLED: '已撤销' }[state.code as 'DRAFT'])
      if (['REJECTED', 'CANCELLED'].includes(state.code)) await expect(page.locator('#appointment-detail .progress-track')).not.toContainText('已完成')
      // 逐状态截图供语义颜色审查：正常办理、批准与终止不能共用误导色。
      await page.screenshot({ path: `../../.impeccable/review/stage3b-state-${state.code}.png`, fullPage: true })
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator('.appointment-progress').scrollIntoViewIfNeeded()
      await page.screenshot({ path: `../../.impeccable/review/stage3b-state-${state.code}-mobile.png` })
      await page.setViewportSize({ width: 1440, height: 1024 })
    }
    await page.getByRole('button', { name: '总览', exact: true }).click()
  }
})
