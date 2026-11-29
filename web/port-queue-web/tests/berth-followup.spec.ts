// 第五阶段收口：用数据库真实完整场景核对状态、命名、长条可读性和执行中延期。
import { test, expect, type Page, type BrowserContext } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import type { BerthSchedule, BerthVisitDetail, BerthVisitPage } from '../src/types/berth'
const evidence='../../artifacts/stage5-followup'
let cookies:Awaited<ReturnType<BrowserContext['cookies']>>|undefined
async function login(page:Page){
  if(cookies)await page.context().addCookies(cookies)
  const session=await(await page.request.get('/api/session')).json()
  if(session.user?.username!=='pq.dispatcher'){
    const response=await page.request.post('/api/session/login',{headers:{'X-CSRF-TOKEN':session.csrfToken},data:{username:'pq.dispatcher',password:'123456'}})
    expect(response.ok()).toBeTruthy();cookies=await page.context().cookies()
  }
  await page.goto('/#plans');await expect(page.locator('.bp-resource-row')).toHaveCount(3)
}
async function currentSchedule(page:Page):Promise<BerthSchedule>{
  const date=await page.getByLabel('排期日期',{exact:true}).inputValue()
  const to=new Date(Date.parse(date+'T00:00:00+08:00')+86400_000).toISOString()
  return await(await page.request.get(`/api/berths/schedule?from=${encodeURIComponent(date+'T00:00:00+08:00')}&to=${encodeURIComponent(to)}`)).json()
}
test('同日真实四种计划状态、中文泊位与长条船名可读',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
  await page.setViewportSize({width:1440,height:800});await login(page)
  const schedule=await currentSchedule(page)
  expect(new Set(schedule.revisions.map(r=>r.planStatusCode))).toEqual(new Set(['DRAFT','CONFIRMED','EXECUTING','COMPLETED']))
  await expect(page.locator('.bp-resource-label strong')).toHaveText(['综合泊位','集装箱1号泊位','集装箱2号泊位'])
  const executing=schedule.revisions.find(r=>r.shipName==='海岚海越')!
  expect(schedule.revisions.filter(r=>r.appointmentId===executing.appointmentId)).toHaveLength(1)
  const bar=page.locator(`.bp-plan-bar[data-revision-id="${executing.revisionId}"]`)
  await bar.scrollIntoViewIfNeeded()
  await page.locator('.bp-axis-scroll').evaluate((element,start)=>{element.scrollLeft=start},(Date.parse(executing.plannedBerthingAt)-Date.parse(schedule.from))/3600_000*48+30)
  const label=bar.locator('.bp-plan-caption strong')
  await expect(label).toBeVisible()
  await expect.poll(async()=>{const name=await label.boundingBox();const resource=await page.locator('.bp-resource-label').first().boundingBox();return name!.x>=resource!.x+resource!.width}).toBeTruthy()
  await mkdir(evidence,{recursive:true});await page.screenshot({path:`${evidence}/desktop.png`,fullPage:true})
  await page.setViewportSize({width:390,height:844})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy()
  await page.screenshot({path:`${evidence}/mobile.png`,fullPage:true})
  expect(errors).toEqual([])
})
test('执行前调泊候选保留历史，执行中从生效泊位延期并确认',async({page})=>{
  test.skip(!process.env.PORTQUEUE_UI_WRITES,'仅允许专用测试库写入')
  await login(page)
  const list:BerthVisitPage=await(await page.request.get('/api/berths/visits?scope=all&keyword='+encodeURIComponent('海岚海越'))).json()
  const visit=list.items[0]!
  const old:BerthVisitDetail=await(await page.request.get(`/api/berths/visits/${visit.appointmentId}`)).json()
  const current=old.versions.find(r=>r.isCurrent)!
  expect(old.versions).toHaveLength(2)
  expect(old.versions.find(r=>!r.isCurrent)!.berthId).not.toBe(current.berthId)
  await page.getByRole('button',{name:'全部到访',exact:true}).click()
  await page.getByRole('searchbox',{name:'查找泊位到访'}).fill(visit.callNo)
  await page.locator('.bp-search').getByRole('button',{name:'查询',exact:true}).click()
  await expect(page.locator('.bp-visits>button')).toHaveCount(1);await page.locator('.bp-visits>button').click()
  await expect(page.locator('.bp-state')).toHaveText('执行中')
  await expect(page.getByRole('button',{name:'确认安排',exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'延期离泊',exact:true}).click()
  const form=page.locator('.bp-operation[open]')
  await expect(form.getByRole('combobox',{name:'泊位',exact:true})).toHaveValue(current.berthId)
  expect(Date.parse((await form.getByLabel('计划靠泊（北京时间）',{exact:true}).inputValue())+'+08:00')).toBe(Date.parse(current.plannedBerthingAt))
  const extended=new Date(Math.max(Date.parse(current.plannedUnberthingAt),Date.now())+3600_000+8*3600_000).toISOString().slice(0,16)
  await form.getByLabel('计划离泊（北京时间）',{exact:true}).fill(extended)
  await form.getByLabel('原因',{exact:true}).fill('装卸进度调整，延长计划作业窗口')
  await page.screenshot({path:`${evidence}/extension.png`,fullPage:true})
  await form.getByRole('button',{name:'保存调整',exact:true}).click();await expect(form).toHaveCount(0)
  await page.getByRole('button',{name:'确认安排',exact:true}).click()
  await form.getByRole('button',{name:'确认生效',exact:true}).click();await expect(form).toHaveCount(0)
  const updated:BerthVisitDetail=await(await page.request.get(`/api/berths/visits/${visit.appointmentId}`)).json()
  expect(updated.planStatusCode).toBe('EXECUTING');expect(updated.versions).toHaveLength(3)
  expect(updated.versions.find(r=>r.isCurrent)!.berthId).toBe(current.berthId)
  expect(updated.events).toEqual(old.events)
})
