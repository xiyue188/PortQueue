// 导航权限、流程几何与累计比例的回归；固定HTTP只验证界面，不写业务库。
import {test,expect,type Page} from '@playwright/test'
import {fileURLToPath} from 'node:url'
const screenshotRoot=fileURLToPath(new URL('../../../artifacts/overview-workflow/',import.meta.url))

const counts=[['DRAFT',1],['PENDING',1],['APPROVED',32],['COMPLETED',109],['REJECTED',2],['CANCELLED',1]] as const
async function setup(page:Page,role:string|null='DISPATCHER'){
 const referenceReads:string[]=[]
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname
  if(!path.startsWith('/api/'))return route.fallback()
  if(path==='/api/session')return route.fulfill({json:{user:role?{userId:'2',username:'pq.'+role.toLowerCase(),displayName:'周航',roleCode:role,roleName:role}:null,csrfToken:'token',permissions:{canRegisterAppointment:role==='ADMIN'||role==='DISPATCHER',canReviewAppointment:role==='ADMIN'||role==='REVIEWER'}}})
  if(path==='/api/overview')return route.fulfill({json:{port:{name:'上海洋山深水港',code:'SH-YS',countryCode:'CN',timezone:'Asia/Shanghai',terminals:3,anchorages:4,berths:3},pendingAppointments:1,anchorageVessels:24,confirmedPlans:6,waitingQueue:21,assignedQueue:3,draftPlans:2,executingPlans:2,portEntries:111,berthings:111,unberthings:109,totalEvents:0,eventsPage:1,eventsPageSize:12,recentEvents:[],appointmentStates:counts.map(([code,count])=>({code,count}))}})
  if(path.startsWith('/api/reference-data/'))referenceReads.push(path)
  return route.fulfill({status:503,json:{title:'隔离的无关请求'}})
 })
 await page.goto('/#overview');await expect(page.locator('.state-distribution button')).toHaveCount(6)
 return referenceReads
}
for(const role of ['DISPATCHER','REVIEWER','RECORDER',null])test(`${role??'匿名'}导航保留基础资料但不读取管理数据`,async({page})=>{
 const reads=await setup(page,role)
 const button=page.getByRole('navigation',{name:'业务导航'}).getByRole('button',{name:'基础资料',exact:true})
 await expect(button).toBeVisible();await expect(button).toHaveAttribute('title','仅管理员可维护')
 await button.click();await expect(page.locator('.rd-access')).toContainText(role?'基础资料由管理员维护':'请通过左下角账号区登录管理员账号')
 await expect(page.locator('.rd-query')).toHaveCount(0);expect(reads).toEqual([])
})
test('累计分布保留每个非零小样本的真实比例',async({page})=>{
 await setup(page);await expect(page.getByRole('heading',{name:'累计预约分布',exact:true})).toBeVisible()
 await expect(page.locator('.distribution-chart strong')).toHaveText('146')
 const slices=await page.locator('.distribution-chart circle[stroke-dasharray]').evaluateAll(nodes=>nodes.map(n=>({arc:Number(n.getAttribute('stroke-dasharray')!.split(' ')[0]),offset:Number(n.getAttribute('stroke-dashoffset'))})))
 expect(slices).toHaveLength(6)
 let offset=0
 counts.forEach(([,count],i)=>{expect(slices[i]!.arc).toBeCloseTo(count/146*100,6);expect(slices[i]!.offset).toBeCloseTo(-offset,6);offset+=count/146*100})
 expect(offset).toBeCloseTo(100,6)
})
test('流程线端点、分支与四个节点在各桌面窗口同轴，字号不被压缩',async({page})=>{
 await setup(page)
 for(const [width,height]of [[1366,768],[1440,900],[1920,1080],[2470,1360]]){
  await page.setViewportSize({width:width!,height:height!});await page.locator('.port-process').scrollIntoViewIfNeeded()
  await expect.poll(async()=>page.evaluate(()=>{
   const svg=document.querySelector<SVGSVGElement>('.desktop-track')!,matrix=svg.getScreenCTM()!
   const nodes=[...svg.querySelectorAll('circle')].map(n=>new DOMPoint(Number(n.getAttribute('cx')),Number(n.getAttribute('cy'))).matrixTransform(matrix).x)
   const icons=[...document.querySelectorAll('.process-symbol')].map(n=>{const r=n.getBoundingClientRect();return r.x+r.width/2})
   return Math.max(...nodes.map((x,i)=>Math.abs(x-icons[i]!)))
  })).toBeLessThan(1)
  const geometry=await page.evaluate(()=>{
   const svg=document.querySelector<SVGSVGElement>('.desktop-track')!,r=svg.getBoundingClientRect(),v=svg.viewBox.baseVal
   return {scaleX:r.width/v.width,scaleY:r.height/v.height,label:Number.parseFloat(getComputedStyle(document.querySelector('.process-bypass-label')!).fontSize),height:document.documentElement.scrollHeight,viewport:innerHeight}
  })
  expect(geometry.scaleX).toBeCloseTo(1,2);expect(geometry.scaleY).toBeCloseTo(1,2);expect(geometry.label).toBeGreaterThanOrEqual(13);expect(geometry.height).toBeLessThanOrEqual(geometry.viewport)
  await page.screenshot({path:`${screenshotRoot}/overview-${width}.png`,animations:'disabled'})
 }
 await page.getByRole('button',{name:'暂停流程动画',exact:true}).click();await expect.poll(()=>page.locator('.desktop-track').evaluate((n:SVGSVGElement)=>n.animationsPaused())).toBe(true)
 await page.getByRole('button',{name:'继续流程动画',exact:true}).click();await page.emulateMedia({reducedMotion:'reduce'});await expect(page.getByRole('button',{name:'暂停流程动画',exact:true})).toBeDisabled()
})
