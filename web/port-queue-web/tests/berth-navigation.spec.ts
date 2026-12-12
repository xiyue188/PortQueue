// 导航与密集重叠使用固定API响应；不向开发数据库写入。
import {test,expect,type Page} from '@playwright/test'
import {mkdir} from 'node:fs/promises'
import type {BerthRevision,BerthResource} from '../src/types/berth'
const evidence='../../artifacts/ui-fix-dec1'
const resources:BerthResource[]=[1,2,3].map(n=>({berthId:String(n),code:`B${n}`,name:n===1?'综合泊位':`集装箱${n-1}号泊位`,terminalName:'洋山码头',statusCode:'AVAILABLE',terminalStatusCode:'AVAILABLE',portStatusCode:'ENABLED',lengthM:400,maxDraftM:20,maxDwt:200000,shipTypes:[{itemId:'1',name:'集装箱船'}]}))
const revisions:BerthRevision[]=Array.from({length:9},(_,i)=>({revisionId:String(100+i),berthPlanId:String(i===8?2:i+1),appointmentId:String(i===8?2:i+1),shipName:i===8?'远洋2号':`远洋${i+1}号`,callNo:`CALL-${i+1}`,berthId:'1',versionNo:i===8?2:1,plannedBerthingAt:'2026-12-01T10:00:00+08:00',plannedUnberthingAt:'2026-12-01T14:00:00+08:00',planStatusCode:'CONFIRMED',isCurrent:i!==8,confirmedAt:i===8?null:'2026-11-30T10:00:00+08:00',revisedAt:'2026-11-30T09:00:00+08:00',revisionReason:'排期',revisedByName:'调度员',confirmedByName:i===8?null:'调度员'}))
async function setup(page:Page,entries=revisions){
  await page.clock.install({time:new Date('2026-12-01T15:30:00+08:00')})
  const errors:string[]=[],writes:string[]=[],reads:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',e=>{if(e.type()==='error')errors.push(e.text())})
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname
    if(!path.startsWith('/api/'))return route.fallback()
    if(request.method()!=='GET')writes.push(path)
    if(path==='/api/session')return route.fulfill({json:{user:{userId:'101',username:'pq.dispatcher',displayName:'调度员',roleCode:'DISPATCHER',roleName:'调度员'},csrfToken:'csrf',permissions:{canRegisterAppointment:true,canReviewAppointment:false}}})
    if(path==='/api/session/options')return route.fulfill({json:{accounts:[]}})
    if(path==='/api/berths/schedule'){
      reads.push(url.search)
      const from=url.searchParams.get('from')!,to=url.searchParams.get('to')!
      return route.fulfill({json:{observedAt:'2026-12-01T07:30:00Z',from,to,resources,revisions:from.startsWith('2026-11-30')?entries:[],occupancies:[]}})
    }
    if(path==='/api/berths/visits')return route.fulfill({json:{items:[],page:1,pageSize:8,totalCount:0}})
    if(path.startsWith('/api/berths/visits/')){
      const id=path.split('/').at(-1)!,r=revisions.find(r=>r.appointmentId===id)!
      return route.fulfill({json:{appointmentId:id,appointmentNo:`AP-${id}`,portCallId:id,callNo:`CALL-${id}`,shipId:id,shipName:r.shipName,appointmentStatusCode:'APPROVED',requestedArrivalAt:r.plannedBerthingAt,estimatedOperationHours:4,shipTypeItemId:'1',shipTypeName:'集装箱船',lengthM:200,declaredDraftM:10,deadweightT:30000,planStatusCode:'CONFIRMED',berthPlanId:id,queueEntryId:null,anchorageName:null,manualEstimatedBerthingAt:null,cancelledAt:null,cancelReason:null,submittedAt:null,reviewedAt:null,reviewerName:null,enteredAt:null,leftAt:null,versions:revisions.filter(r=>r.appointmentId===id),events:[]}})
    }
    return route.fulfill({json:{items:[],totalCount:0}})
  })
  await page.goto('/#plans');await expect(page.locator('.bp-resource-row')).toHaveCount(3)
  await expect(page).toHaveURL(/#plans$/);await expect(page).toHaveTitle(/PortQueue/)
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
  await mkdir(evidence,{recursive:true})
  return {errors,writes,reads}
}
test('历史空日期返回当前时刻会重读今天并从明细切回时间轴',async({page})=>{
  const state=await setup(page)
  await page.getByLabel('排期日期',{exact:true}).fill('2026-11-20')
  await expect(page.locator('.bp-ticks small').first()).toHaveText('11/20')
  await expect(page.locator('.bp-now')).toHaveCount(0)
  expect(await page.locator('.bp-axis-scroll').evaluate(el=>el.scrollLeft)).toBe(0)
  await page.getByRole('button',{name:'明细',exact:true}).click()
  await page.clock.setFixedTime(new Date('2026-12-01T16:15:00+08:00'))
  await page.getByRole('button',{name:'当前时刻',exact:true}).dblclick()
  await expect(page.getByLabel('排期日期',{exact:true})).toHaveValue('2026-12-01')
  await expect(page.getByRole('button',{name:'时间轴',exact:true})).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('.bp-now-label')).toHaveText('当前 16:15')
  await expect(page.locator('.bp-now-label')).toBeInViewport()
  await expect(page.locator('.bp-resource-row')).toHaveCount(3)
  expect(state.reads).toHaveLength(3);expect(state.writes).toEqual([]);expect(state.errors).toEqual([])
  await page.screenshot({path:`${evidence}/berth-current.png`})
})
test('晚班三次到访四个版本按时段分轨，短条可读且不把版本数误称为冲突',async({page})=>{
 const entries=[['海岚凌波','16:00','20:59'],['海岚新舟','19:30','21:30'],['海岚远帆','22:30','02:30'],['海岚远帆','22:30','03:00']].map(([shipName,from,to],i)=>({
   ...revisions[i]!,shipName:shipName!,appointmentId:String(Math.min(i+1,3)),berthPlanId:String(Math.min(i+1,3)),versionNo:i===3?2:1,isCurrent:i!==3,confirmedAt:i===3?null:revisions[i]!.confirmedAt,
   plannedBerthingAt:`2026-12-01T${from}:00+08:00`,plannedUnberthingAt:`2026-12-0${i<2?1:2}T${to}:00+08:00`,planStatusCode:i<2?'COMPLETED':'CONFIRMED'
 }))
 await page.setViewportSize({width:1440,height:900});await setup(page,entries)
 const row=page.locator('.bp-resource-row').first()
 await expect(row.getByRole('button',{name:/3次到访，4个版本/})).toBeVisible()
 await expect(row.locator('.bp-plan-bar')).toHaveCount(4)
 await expect(page.locator('.bp-ticks small').last()).toHaveText('12/02')
 const widths=await row.locator('.bp-plan-bar').evaluateAll(bars=>bars.map(bar=>bar.getBoundingClientRect().width))
 expect(widths[2]!/widths[1]!).toBeCloseTo(2)
 expect(widths[3]!/widths[1]!).toBeCloseTo(2.25)
 await page.setViewportSize({width:1366,height:768})
 await expect(row.locator('.bp-plan-bar')).toHaveCount(4)
 for(const bar of await row.locator('.bp-plan-bar').all()){
   await expect(bar).toBeInViewport({ratio:.96})
   expect(await bar.locator('.bp-plan-caption').evaluate(el=>Array.from(el.children).every(c=>c.scrollWidth<=c.clientWidth+1))).toBe(true)
 }
 await row.locator('.bp-overlap-choice').click();await expect(page.locator('.bp-overlap-options')).toContainText('调整待确认')
})
test('完整重叠清单定位候选版本，保持时间比例与拖动取消',async({page})=>{
  await page.setViewportSize({width:1366,height:768})
  const state=await setup(page),entry=page.getByRole('button',{name:'综合泊位，8次到访，9个版本'})
  await page.getByLabel('时间轴比例',{exact:true}).selectOption('48')
  await expect(page.locator('.bp-track-pages')).toHaveCount(0)
  for(const r of revisions){
    await entry.click();await expect(page.locator('.bp-overlap-options>button')).toHaveCount(9)
    await page.locator(`.bp-overlap-options>button[data-revision-id="${r.revisionId}"]`).click()
    const bar=page.locator(`.bp-plan-bar[data-revision-id="${r.revisionId}"]`)
    await expect(bar).toBeInViewport();await expect(bar).toBeFocused();await expect(bar).toHaveAttribute('aria-pressed','true')
    expect(await bar.evaluate(el=>parseFloat((el as HTMLElement).style.width))).toBe(192)
    await expect(page.locator('.bp-identity h2')).toHaveText(r.shipName)
  }
  const bar=page.locator('.bp-plan-bar[data-revision-id="108"]')
  await expect(bar).toHaveAttribute('aria-pressed','true')
  for(const [width,height] of [[1366,768],[1440,900],[1920,1080]]){
    await page.setViewportSize({width:width!,height:height!})
    await expect(bar).toBeVisible()
    await expect.poll(()=>page.locator('.bp-axis-scroll').evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(1)
    await page.screenshot({path:`${evidence}/berth-overlap-${width}.png`})
  }
  await page.setViewportSize({width:1366,height:768})
  for(const scale of [48,96]){
    await page.getByLabel('时间轴比例',{exact:true}).selectOption(String(scale));await bar.scrollIntoViewIfNeeded()
    const host=await page.locator('.bp-axis-scroll').boundingBox(),box=await bar.boundingBox(),x=Math.max(host!.x+200,box!.x+30),y=box!.y+22
    const before=await bar.evaluate(el=>parseFloat((el as HTMLElement).style.left))
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+scale/4,y,{steps:4})
    await expect(page.locator('.bp-drop-preview')).toBeVisible()
    const after=await page.locator('.bp-drop-preview').evaluate(el=>parseFloat((el as HTMLElement).style.left))
    expect((after-before)/scale*60).toBe(15)
    await page.keyboard.press('Escape');await page.mouse.up();await expect(page.locator('.bp-drop-preview')).toHaveCount(0)
    await expect(page.locator('.bp-operation[open]')).toHaveCount(0)
  }
  await entry.click();await page.screenshot({path:`${evidence}/berth-overlap-chooser.png`});await page.keyboard.press('Escape');await expect(entry).toBeFocused()
  expect(state.errors).toEqual([]);expect(state.writes).toEqual([])
})

test('返回今天读取失败清除旧排期并允许重读',async({page})=>{
  await setup(page)
  await page.getByLabel('排期日期',{exact:true}).fill('2026-11-20')
  await expect(page.locator('.bp-ticks small').first()).toHaveText('11/20')
  await page.route('**/api/berths/schedule?**',route=>route.fulfill({status:503,json:{title:'读取失败'}}))
  await page.getByRole('button',{name:'当前时刻',exact:true}).click()
  await expect(page.locator('.bp-chart-host [role=alert]')).toContainText('暂时无法读取')
  await expect(page.locator('.bp-resource-row')).toHaveCount(0)
  await expect(page.getByRole('button',{name:'重新读取',exact:true})).toBeVisible()
})
