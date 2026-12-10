// 故障注入只替换HTTP边界，验证真实页面的刷新、换人和取消恢复；不写业务数据。
import { test, expect } from '@playwright/test'

for (const hidden of ['overview','appointments']) test(`隐藏${hidden}的慢请求不阻断锚地失败后的手动刷新`, async ({ page }) => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let reads = 0
  await page.route('**/api/session', route => route.fulfill({json:{user:{userId:'2',username:'pq.dispatcher',displayName:'周航',roleCode:'DISPATCHER',roleName:'调度员'},csrfToken:'test',permissions:{canRegisterAppointment:true,canReviewAppointment:false}}}))
  await page.route(`**/api/${hidden}?**`, async route => { await held; await route.fulfill({status:503,json:{}}).catch(()=>{}) })
  await page.route('**/api/anchorages', route => {
    reads++
    return reads === 1 ? route.fulfill({status:503,json:{}}) : route.fulfill({json:{observedAt:'2026-12-06T12:00:00Z',portName:'上海洋山深水港',items:[],locatedStay:null}})
  })
  try {
    await page.goto(`/#${hidden}`)
    await expect(page.locator('.account-identity strong')).toHaveText('周航')
    await page.getByRole('navigation',{name:'业务导航'}).getByRole('button',{name:'锚地排队',exact:true}).click()
    await expect(page.locator('.anchorage-workspace [role=alert]').first()).toBeVisible()
    const refresh = page.getByRole('button',{name:'刷新',exact:true})
    await expect(refresh).toBeEnabled()
    await refresh.click()
    await expect(page.locator('.anchorage-workspace [role=alert]')).toHaveCount(0)
    await expect(page.locator('.anchorage-workspace')).toHaveAttribute('aria-busy','false')
    expect(reads).toBe(2)
  } finally { release() }
})

test('预约刷新在途离页再返回：旧响应不能续读详情，失败往返先恢复清单',async({page})=>{
  await page.goto('/#appointments')
  await expect(page.locator('#appointment-detail')).toBeVisible()
  let release!:()=>void,started!:()=>void
  const held=new Promise<void>(r=>{release=r}),pending=new Promise<void>(r=>{started=r})
  let lists=0,details=0
  page.on('request',r=>{if(/^\/api\/appointments\/\d+$/.test(new URL(r.url()).pathname))details++})
  await page.route(url=>url.pathname==='/api/appointments',async route=>{
    if(++lists===1){const response=await route.fetch();started();await held;await route.fulfill({response}).catch(()=>{})}
    else await route.continue()
  })
  try{
    await page.getByRole('button',{name:'刷新',exact:true}).click();await pending
    await page.getByRole('navigation').getByRole('button',{name:'总览',exact:true}).click()
    await page.getByRole('navigation').getByRole('button',{name:'进港预约',exact:true}).click()
    await expect(page.locator('.appointments-pane .query-progress')).toHaveCount(0)
    await expect(page.locator('#appointment-detail')).toBeVisible()
    const recoveredDetails=details;release();await page.waitForTimeout(300)
    expect(details).toBe(recoveredDetails)
    await page.unrouteAll({behavior:'ignoreErrors'})
    await page.route(url=>url.pathname==='/api/appointments',route=>route.fulfill({status:503,json:{}}))
    await page.getByRole('button',{name:'刷新',exact:true}).click()
    await expect(page.locator('.appointments-pane [role=alert]')).toBeVisible()
    await expect(page.locator('#appointment-detail')).toHaveCount(0)
    await page.getByRole('navigation').getByRole('button',{name:'总览',exact:true}).click()
    await page.getByRole('navigation').getByRole('button',{name:'进港预约',exact:true}).click()
    await expect(page.locator('.appointments-pane [role=alert]')).toBeVisible()
    await expect(page.locator('#appointment-detail')).toHaveCount(0)
    await page.unrouteAll({behavior:'ignoreErrors'})
    await page.getByRole('navigation').getByRole('button',{name:'总览',exact:true}).click()
    await page.getByRole('navigation').getByRole('button',{name:'进港预约',exact:true}).click()
    await expect(page.locator('.appointments-pane [role=alert]')).toHaveCount(0)
    await expect(page.locator('#appointment-detail')).toBeVisible()
  }finally{release()}
})

test('锚地首次加载不把尚未读取的队列显示为零艘', async ({page}) => {
  let release!:()=>void
  const held=new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/session',route=>route.fulfill({json:{user:{userId:'2',username:'pq.dispatcher',displayName:'周航',roleCode:'DISPATCHER',roleName:'调度员'},csrfToken:'test',permissions:{canRegisterAppointment:true,canReviewAppointment:false}}}))
  await page.route('**/api/anchorages',async route=>{await held;await route.fulfill({status:503,json:{}}).catch(()=>{})})
  try {
    await page.goto('/#queue')
    await expect(page.locator('.anchorage-workspace')).toHaveAttribute('aria-busy','true')
    await expect(page.getByText('当前没有候泊船舶',{exact:true})).not.toBeVisible()
    await expect(page.getByRole('status').filter({visible:true})).toContainText('读取')
  } finally {release()}
})

test('暂停泊位读取后，晚到结果和自动选择均不能复活旧请求', async ({page}) => {
  await page.goto('/')
  const result=await page.evaluate(async()=>{
    const {effectScope}=await import('/node_modules/.vite/deps/vue.js')
    // 使用真实composable；仅让网络忽略取消，模拟已进入响应解析的晚到结果。
    // @ts-expect-error Vite直接载入项目模块，用于请求竞态回归。
    const {useBerths}=await import('/src/composables/useBerths.ts')
    const original=window.fetch,scope=effectScope()
    let release!:()=>void
    const held=new Promise<void>(resolve=>{release=resolve})
    const model=scope.run(()=>useBerths())!
    window.fetch=async(input)=>{
      await held
      const url=String(input)
      return new Response(JSON.stringify(url.includes('/schedule?')?{observedAt:'2026-12-06T12:00:00Z',from:'2026-12-06T00:00:00Z',to:'2026-12-07T00:00:00Z',resources:[],revisions:[],occupancies:[]}:{page:1,pageSize:8,totalCount:1,items:[{appointmentId:'101',portCallId:'101',shipId:'1',shipTypeItemId:'1',appointmentNo:'PQ-101',callNo:'PC-101',shipName:'旧会话船舶',shipTypeName:'集装箱船',appointmentStatusCode:'APPROVED',requestedArrivalAt:'2026-12-06T12:00:00Z',manualEstimatedBerthingAt:null,lengthM:200,declaredDraftM:8,estimatedOperationHours:6}]}),{status:200})
    }
    try {const pending=model.refresh();model.suspend();release();await pending;return {schedule:model.schedule.value,visits:model.visits.value,selected:model.selectedId.value,loading:model.loading.value}}
    finally{window.fetch=original;scope.stop()}
  })
  expect(result).toEqual({schedule:null,visits:null,selected:'',loading:false})
})

test('读取超时结束加载并保留手动重试入口', async({page})=>{
  await page.addInitScript(()=>{
    const timeout=AbortSignal.timeout.bind(AbortSignal)
    AbortSignal.timeout=()=>timeout(100)
  })
  let release!:()=>void
  const held=new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/session',route=>route.fulfill({json:{user:{userId:'2',username:'pq.dispatcher',displayName:'周航',roleCode:'DISPATCHER',roleName:'调度员'},csrfToken:'test',permissions:{canRegisterAppointment:true,canReviewAppointment:false}}}))
  await page.route('**/api/anchorages',async route=>{await held;await route.fulfill({status:503,json:{}}).catch(()=>{})})
  try{
    await page.goto('/#queue')
    await expect(page.locator('.anchorage-workspace [role=alert]').first()).toContainText('超时')
    await expect(page.locator('.anchorage-workspace')).toHaveAttribute('aria-busy','false')
    await expect(page.getByRole('button',{name:'刷新',exact:true})).toBeEnabled()
    await expect(page.getByRole('button',{name:'重新读取',exact:true})).toBeEnabled()
  }finally{release()}
})
