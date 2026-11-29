// 5B—5D浏览器验收。必须指向专用测试库的API；真实HTTP/SQL，仅网络故障用route注入。
import { test, expect, type Page, type BrowserContext } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import type { BerthSchedule, BerthVisitDetail, BerthVisitPage } from '../src/types/berth'
import { resourceIssue } from '../src/utils/berthPlanning'
test.skip(!process.env.PORTQUEUE_UI_WRITES,'需要显式启用隔离数据库写入验收。')
const evidence='../../artifacts/stage5'
let cookies:Awaited<ReturnType<BrowserContext['cookies']>>|undefined
const localDate=(days:number)=>new Date(Date.now()+days*86400_000+8*3600_000).toISOString().slice(0,10)
async function login(page:Page){
  if(cookies)await page.context().addCookies(cookies)
  const session=await(await page.request.get('/api/session')).json()
  if(session.user?.username!=='pq.dispatcher'){
    const response=await page.request.post('/api/session/login',{data:{username:'pq.dispatcher',password:'123456'},headers:{'X-CSRF-TOKEN':session.csrfToken}})
    expect(response.ok()).toBeTruthy();cookies=await page.context().cookies()
  }
  await page.goto('/#plans');await expect(page.locator('.bp-resource-row').first()).toBeVisible()
}
async function choose(page:Page,days=3){
  const date=localDate(days)
  const list:BerthVisitPage=await(await page.request.get('/api/berths/visits?pageSize=100&scope=waiting')).json()
  const schedule:BerthSchedule=await(await page.request.get(`/api/berths/schedule?from=${encodeURIComponent(date+'T00:00:00+08:00')}&to=${encodeURIComponent(localDate(days+1)+'T00:00:00+08:00')}`)).json()
  for(const candidate of list.items.filter(v=>!v.berthPlanId)){
    const detail:BerthVisitDetail=await(await page.request.get(`/api/berths/visits/${candidate.appointmentId}`)).json()
    const berth=schedule.resources.find(r=>!resourceIssue(r,detail)&&!schedule.occupancies.some(o=>o.berthId===r.berthId&&!o.actualUnberthingAt))
    if(!berth)continue
    await page.getByLabel('排期日期',{exact:true}).fill(date)
    await expect(page.locator('.bp-ticks small').first()).toHaveText(date.slice(5).replace('-','/'))
    await page.getByRole('searchbox',{name:'查找泊位到访'}).fill(detail.callNo)
    await page.locator('.bp-search').getByRole('button',{name:'查询',exact:true}).click()
    await expect(page.locator('.bp-visits>button')).toHaveCount(1);await page.locator('.bp-visits>button').click()
    await expect(page.locator('.bp-detail .bp-call')).toHaveText(detail.callNo)
    return {detail,berth,date}
  }
  throw new Error('测试库没有可编排的无计划到访')
}
const dialog=(page:Page)=>page.locator('.bp-operation[open]')
async function saveDraft(page:Page,berth:string,date:string){
  await page.getByRole('button',{name:'编制计划',exact:true}).click()
  await dialog(page).getByRole('combobox',{name:'泊位',exact:true}).selectOption(berth)
  await dialog(page).getByLabel('计划靠泊（北京时间）',{exact:true}).fill(date+'T08:07')
  await dialog(page).getByLabel('计划离泊（北京时间）',{exact:true}).fill(date+'T10:07')
  await dialog(page).getByLabel('编制说明',{exact:true}).fill('浏览器验收：按船方资料编排')
  await dialog(page).getByRole('button',{name:'保存草稿',exact:true}).click()
  await expect(dialog(page)).toHaveCount(0);await expect(page.locator('.bp-state')).toHaveText('草稿')
}
async function dragBody(page:Page,revisionId:string,pixels=24,handle=false){
  const bar=page.locator(`.bp-plan-bar[data-revision-id="${revisionId}"]`)
  await bar.scrollIntoViewIfNeeded();const box=await bar.boundingBox();expect(box).toBeTruthy()
  const grip=handle?await bar.locator('.bp-drag-handle').boundingBox():null
  const x=grip?grip.x+grip.width/2:box!.x+Math.min(35,box!.width/2),y=grip?grip.y+grip.height/2:box!.y+30
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+pixels,y,{steps:8})
  await expect(page.locator('.bp-drop-preview')).toBeVisible();await page.mouse.up()
  await expect(dialog(page)).toBeVisible()
}
test('草稿分钟输入、条身拖动取消、确认、调整候选、取消与关联刷新',async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message))
  await login(page);const {detail,berth,date}=await choose(page)
  // 关联写入后通过侧栏返回，仍须重读同一次到访的完整详情。
  await page.getByRole('button',{name:'查看进港预约',exact:true}).filter({visible:true}).click()
  await expect(page.locator('#appointment-detail summary').filter({hasText:'到访计划'})).toContainText(detail.callNo)
  await page.getByRole('button',{name:'查看泊位安排',exact:true}).filter({visible:true}).click()
  await saveDraft(page,berth.berthId,date)
  await page.getByRole('navigation',{name:'业务导航',exact:true}).getByRole('button',{name:'进港预约',exact:true}).click()
  await expect(page.locator('#appointment-detail summary').filter({hasText:'到访计划'})).toContainText(detail.callNo)
  await page.getByRole('button',{name:'查看泊位安排',exact:true}).filter({visible:true}).click()
  let record:BerthVisitDetail=await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()
  expect(record.versions).toHaveLength(1);expect(record.versions[0]!.plannedBerthingAt).toContain('00:07:00')
  const first=record.versions[0]!
  // 单击不触发吸附；条身拖动与把手使用同一业务，取消不落库。
  await page.locator(`.bp-plan-bar[data-revision-id="${first.revisionId}"]`).click()
  await expect(dialog(page)).toHaveCount(0)
  await dragBody(page,first.revisionId)
  await dialog(page).getByRole('button',{name:'返回',exact:true}).click()
  record=await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json();expect(record.versions).toHaveLength(1)
  await page.getByRole('button',{name:'确认安排',exact:true}).click()
  await dialog(page).getByRole('button',{name:'确认生效',exact:true}).click()
  await expect(dialog(page)).toHaveCount(0);await expect(page.locator('.bp-state')).toHaveText('已确认')
  await expect(page.locator('.bp-visits>button')).toHaveCount(0)
  await dragBody(page,first.revisionId,24,true)
  await dialog(page).getByLabel('原因',{exact:true}).fill('浏览器验收：调整装卸窗口')
  await mkdir(evidence,{recursive:true});await page.screenshot({path:`${evidence}/adjustment-preview.png`,fullPage:true})
  await dialog(page).getByRole('button',{name:'保存调整',exact:true}).click()
  await expect(dialog(page)).toHaveCount(0);await expect(page.locator('.bp-candidate-note')).toContainText('调整待确认')
  record=await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()
  expect(record.versions.find(v=>v.isCurrent)?.revisionId).toBe(first.revisionId)
  expect(record.versions).toHaveLength(2)
  await page.getByRole('button',{name:'确认安排',exact:true}).click()
  await dialog(page).getByRole('button',{name:'确认生效',exact:true}).click()
  await expect(dialog(page)).toHaveCount(0);await expect(page.locator('.bp-candidate-note')).toHaveCount(0)
  await page.screenshot({path:`${evidence}/confirmed-desktop.png`,fullPage:true})
  await page.getByRole('button',{name:'取消计划',exact:true}).click()
  await dialog(page).getByLabel('原因',{exact:true}).fill('浏览器验收：船方取消此次安排')
  await dialog(page).getByRole('button',{name:'确认取消',exact:true}).click()
  await expect(dialog(page)).toHaveCount(0);await expect(page.locator('.bp-state')).toHaveText('已取消')
  await page.getByRole('button',{name:/本次到访与版本记录/}).click()
  await expect(page.locator('.bp-journey')).toContainText('取消泊位计划')
  await expect(page.locator('.bp-journey')).toContainText('船方取消此次安排')
  expect(errors).toEqual([])
})
test('请求未到达的断网可以核对并返回编辑，成功但读取失败不重复保存',async({page})=>{
  await login(page);const {detail,berth,date}=await choose(page,4)
  await page.getByRole('button',{name:'编制计划',exact:true}).click()
  await dialog(page).getByRole('combobox',{name:'泊位',exact:true}).selectOption(berth.berthId)
  await dialog(page).getByLabel('计划靠泊（北京时间）',{exact:true}).fill(date+'T08:00')
  await dialog(page).getByLabel('计划离泊（北京时间）',{exact:true}).fill(date+'T10:00')
  await dialog(page).getByLabel('编制说明',{exact:true}).fill('网络恢复验收')
  const path=`**/api/berths/visits/${detail.appointmentId}/draft`
  await page.route(path,route=>route.abort('connectionfailed'),{times:1})
  await dialog(page).getByRole('button',{name:'保存草稿',exact:true}).click()
  await expect(dialog(page).getByRole('alert')).toContainText('连接中断')
  await dialog(page).getByRole('button',{name:'核对最新记录',exact:true}).click()
  await expect(dialog(page)).toContainText('当前未查到提交记录')
  await dialog(page).getByRole('button',{name:'返回编辑',exact:true}).click()
  await expect(dialog(page).getByRole('button',{name:'保存草稿',exact:true})).toBeEnabled()
  await page.route('**/api/berths/schedule?**',route=>route.fulfill({status:503,body:'Unavailable'}))
  await dialog(page).getByRole('button',{name:'保存草稿',exact:true}).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.bp-inline-feedback')).toContainText('无需重复保存')
  const record=await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json();expect(record.versions).toHaveLength(1)
})
test('桌面短屏与窄屏保持操作出口，时钟线标识、长编号不侵入卡片',async({page})=>{
  await login(page);await mkdir(evidence,{recursive:true})
  await expect(page.locator('.bp-now-label')).toContainText(/当前 \d{2}:\d{2}/)
  await page.setViewportSize({width:1440,height:800})
  const bottom=await page.locator('.bp-waiting').boundingBox();expect(bottom!.y+bottom!.height).toBeLessThanOrEqual(800)
  const footer=await page.locator('.bp-detail-actions').boundingBox();expect(footer!.y+footer!.height).toBeLessThanOrEqual(800)
  await page.screenshot({path:`${evidence}/short-desktop.png`,fullPage:true})
  expect(await page.locator('.bp-visits small').evaluateAll(elements=>elements.every(el=>getComputedStyle(el).textOverflow==='ellipsis' && el.getBoundingClientRect().right<=el.closest('button')!.getBoundingClientRect().right))).toBeTruthy()
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy()
  await page.screenshot({path:`${evidence}/mobile.png`,fullPage:true})
})

test('原确认断网后产生同状态新候选，核对返回不会确认未展示版本',async({page})=>{
  await login(page);const {detail,berth,date}=await choose(page,5);await saveDraft(page,berth.berthId,date)
  await page.getByRole('button',{name:'确认安排',exact:true}).click()
  const confirmPath=`**/api/berths/visits/${detail.appointmentId}/confirm`
  await page.route(confirmPath,route=>route.abort('connectionfailed'),{times:1})
  await dialog(page).getByRole('button',{name:'确认生效',exact:true}).click()
  await expect(dialog(page).getByRole('alert')).toContainText('连接中断')
  const record:BerthVisitDetail=await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()
  const current=record.versions.find(v=>v.isCurrent)!
  const session=await(await page.request.get('/api/session')).json()
  const edit=await page.request.post(`/api/berths/visits/${detail.appointmentId}/draft`,{headers:{'X-CSRF-TOKEN':session.csrfToken},data:{requestKey:crypto.randomUUID(),expectedPlanStatusCode:record.planStatusCode,expectedCurrentRevisionId:current.revisionId,expectedLatestRevisionId:current.revisionId,berthId:berth.berthId,plannedBerthingAt:date+'T11:00:00+08:00',plannedUnberthingAt:date+'T13:00:00+08:00',reason:'另一会话更新草稿'}})
  expect(edit.ok()).toBeTruthy()
  await dialog(page).getByRole('button',{name:'核对最新记录',exact:true}).click()
  await dialog(page).getByRole('button',{name:'返回编辑',exact:true}).click()
  await expect(dialog(page)).toHaveCount(0)
  const fresh:BerthVisitDetail=await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()
  expect(fresh.planStatusCode).toBe('DRAFT');expect(fresh.versions.every(v=>!v.confirmedAt)).toBeTruthy()
})

test('跨泊位拖动、Esc与连续抓取取消均不写入，窄屏表单可独立办理',async({page})=>{
  await login(page);const {detail,berth,date}=await choose(page,6);await saveDraft(page,berth.berthId,date)
  const record:BerthVisitDetail=await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()
  const revision=record.versions[0]!
  const bar=page.locator(`.bp-plan-bar[data-revision-id="${revision.revisionId}"]`)
  await bar.scrollIntoViewIfNeeded();const box=(await bar.boundingBox())!
  await page.mouse.move(box.x+30,box.y+25);await page.mouse.down();await page.mouse.move(box.x+55,box.y+25,{steps:4})
  await expect(page.locator('.bp-drop-preview')).toBeVisible();await page.keyboard.press('Escape');await page.mouse.up()
  await expect(dialog(page)).toHaveCount(0)
  for(let n=0;n<2;n++){await dragBody(page,revision.revisionId);await dialog(page).getByRole('button',{name:'返回',exact:true}).click()}
  const schedule:BerthSchedule=await(await page.request.get(`/api/berths/schedule?from=${encodeURIComponent(date+'T00:00:00+08:00')}&to=${encodeURIComponent(localDate(7)+'T00:00:00+08:00')}`)).json()
  const other=schedule.resources.find(r=>r.berthId!==berth.berthId&&!resourceIssue(r,detail))!
  expect(other).toBeTruthy()
  await bar.scrollIntoViewIfNeeded();const origin=(await bar.boundingBox())!,destination=(await page.locator(`.bp-lane[data-berth-id="${other.berthId}"]`).boundingBox())!
  await page.mouse.move(origin.x+30,origin.y+25);await page.mouse.down();await page.mouse.move(origin.x+30,destination.y+30,{steps:12})
  await expect(page.locator('.bp-drop-preview')).toBeVisible();await page.mouse.up()
  await expect(dialog(page)).toBeVisible();await expect(dialog(page).getByRole('combobox',{name:'泊位',exact:true})).toHaveValue(other.berthId)
  await dialog(page).getByRole('button',{name:'返回',exact:true}).click()
  expect((await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()).versions).toHaveLength(1)
  await page.setViewportSize({width:390,height:844})
  await page.getByRole('button',{name:'编辑草稿',exact:true}).click()
  await dialog(page).getByLabel('编制说明',{exact:true}).fill('窄屏精确编排')
  await dialog(page).getByLabel('计划离泊（北京时间）',{exact:true}).fill(date+'T10:16')
  await page.screenshot({path:`${evidence}/mobile-form.png`,fullPage:true})
  await dialog(page).getByRole('button',{name:'保存草稿',exact:true}).click();await expect(dialog(page)).toHaveCount(0)
  expect((await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()).versions).toHaveLength(2)
})

test('事务提交后响应丢失，通过回执核对成功且不新增版本',async({page})=>{
  await login(page);const {detail,berth,date}=await choose(page,7)
  await page.getByRole('button',{name:'编制计划',exact:true}).click()
  await dialog(page).getByRole('combobox',{name:'泊位',exact:true}).selectOption(berth.berthId)
  await dialog(page).getByLabel('计划靠泊（北京时间）',{exact:true}).fill(date+'T08:00')
  await dialog(page).getByLabel('计划离泊（北京时间）',{exact:true}).fill(date+'T10:00')
  await dialog(page).getByLabel('编制说明',{exact:true}).fill('已提交但响应丢失验收')
  await page.route(`**/api/berths/visits/${detail.appointmentId}/draft`,async route=>{const result=await route.fetch();expect(result.ok()).toBeTruthy();await route.abort('connectionfailed')},{times:1})
  await dialog(page).getByRole('button',{name:'保存草稿',exact:true}).click();await expect(dialog(page).getByRole('alert')).toContainText('连接中断')
  await dialog(page).getByRole('button',{name:'核对最新记录',exact:true}).click();await expect(dialog(page)).toHaveCount(0)
  expect((await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()).versions).toHaveLength(1)
})

test('触摸条身横拖形成预览，纵向浏览不会误保存',async({page})=>{
  await login(page);const {detail,berth,date}=await choose(page,8);await saveDraft(page,berth.berthId,date)
  const record:BerthVisitDetail=await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()
  await page.setViewportSize({width:390,height:844})
  const bar=page.locator(`.bp-plan-bar[data-revision-id="${record.versions[0]!.revisionId}"]`)
  await bar.scrollIntoViewIfNeeded();const b=(await bar.boundingBox())!
  const cdp=await page.context().newCDPSession(page),axis=(await page.locator('.bp-axis-scroll').boundingBox())!,x=Math.max(b.x+28,axis.x+155),y=b.y+30
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
  for(let offset=4;offset<=24;offset+=4)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+offset,y}]})
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  await expect(dialog(page)).toBeVisible();await dialog(page).getByRole('button',{name:'返回',exact:true}).click()
  await bar.scrollIntoViewIfNeeded();const again=(await bar.boundingBox())!
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:again.x+28,y:again.y+30}]})
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:again.x+28,y:again.y+75}]})
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  await expect(dialog(page)).toHaveCount(0)
  expect((await(await page.request.get(`/api/berths/visits/${detail.appointmentId}`)).json()).versions).toHaveLength(1)
  await cdp.detach()
})
