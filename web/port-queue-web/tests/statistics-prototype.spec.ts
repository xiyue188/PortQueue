// 离线样例的口径、图表下钻与桌面验收；不请求业务API。
import {test,expect,type Page} from '@playwright/test'
import {fileURLToPath} from 'node:url'
const url=new URL('../../../docs/design/statistics-prototype/index.html',import.meta.url).href
async function open(page:Page){const errors:string[]=[],network:string[]=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url()))network.push(r.url())});await page.goto(url);await expect(page.locator('#main-chart svg')).toBeVisible();return {errors,network}}
async function ready(page:Page){await expect(page.locator('#content')).not.toHaveAttribute('aria-busy','true')}

test('事实时序、分段累计、占用截断与执行基准',async({page})=>{
 await open(page)
 const c=await page.evaluate(()=>{const d=(window as any).PQ_SCENARIOS,m=(window as any).PQ_METRICS,q={from:'2026-11-05',to:'2026-12-04',ship:'',berth:'',unit:'stay'},a=m.query(d,q),b=m.query(d,{...q,unit:'visit'}),v=d.visits.find((v:any)=>v.stays.length===2),r=d.visits.find((v:any)=>v.latestPlan);return {time:d.visits.every((v:any)=>v.approved>=v.submitted&&v.stays.every((s:any)=>s.entered>=v.approved&&(!s.left||s.left>=s.entered))&&(!v.berthed||v.berthed>=v.portEntered)&&(!v.unberthed||v.unberthed>=v.berthed)),segments:a.complete.length,visits:b.cumulative.length,sum:v.stays.reduce((n:number,s:any)=>n+(s.left-s.entered)/60000,0),cumulative:b.cumulative.find((s:any)=>s.visit.id===v.id).minutes,active:a.active.length,activeIncluded:a.complete.some((s:any)=>s.end===null),observed:a.observedEnd,asOf:d.asOf,den:a.denominator,expectedDen:d.asOf-m.midnight(q.from),deviation:a.deviations.find((s:any)=>s.visit.id===r.id).minutes,expectedDeviation:(r.berthed-r.executedPlan.berthing)/60000,rate:a.occupancy.every((b:any)=>b.percent>=0&&b.percent<=100)}})
 expect(c.time).toBe(true);expect(c.segments).toBeGreaterThan(c.visits);expect(c.sum).toBe(c.cumulative);expect(c.active).toBe(6);expect(c.activeIncluded).toBe(false);expect(c.observed).toBe(c.asOf);expect(c.den).toBe(c.expectedDen);expect(c.deviation).toBe(c.expectedDeviation);expect(c.rate).toBe(true)
})

test('趋势键盘下钻、泊位切换、清除及全局筛选',async({page})=>{
 const log=await open(page);await page.locator('[data-pick=date]').last().focus();await page.keyboard.press('Enter');await expect(page.locator('#selection')).toContainText('2026-12-04');await expect(page.locator('[data-pick=date]')).toHaveCount(7)
 await page.locator('[data-pick=berth][data-value=B1]').click();await expect(page.locator('#selection')).toContainText('集装箱1号泊位');await expect(page.locator('#table-head')).toContainText('区间占用')
 await page.getByRole('button',{name:'清除图形筛选'}).click();await expect(page.locator('#selection')).toBeEmpty();await expect(page.locator('#table-head')).toContainText('等待')
 await page.locator('#ship-filter').selectOption('海岚晨星');await page.getByRole('button',{name:'查询',exact:true}).click();await ready(page)
 const shipNames=await page.locator('#table-body [data-visit]').allTextContents();expect(shipNames.every(s=>s==='海岚晨星')).toBe(true)
 expect(log.errors).toEqual([]);expect(log.network).toEqual([])
})

test('全量分页与CSV导出不局限当前页',async({page})=>{
 await open(page);await page.getByRole('button',{name:'近30日',exact:true}).click();await ready(page)
 const total=await page.evaluate(()=>(window as any).PQ_STATS_APP.read().rows.length);expect(total).toBeGreaterThan(10);await expect(page.locator('#table-body tr')).toHaveCount(10)
 let count=0;do{count+=await page.locator('#table-body tr').count();if(await page.locator('#next').isDisabled())break;await page.locator('#next').click()}while(true);expect(count).toBe(total)
 const downloading=page.waitForEvent('download');await page.locator('#export').click();const download=await downloading,stream=await download.createReadStream(),parts:Buffer[]=[];for await(const part of stream!)parts.push(part)
 const csv=Buffer.concat(parts).toString('utf8');expect(csv.startsWith('\ufeff')).toBe(true);expect(csv.split('\r\n')).toHaveLength(total+1)
})

test('当前等待快照、偏差分布和到访事实追溯',async({page})=>{
 await open(page);await page.getByRole('button',{name:'当前在锚',exact:true}).click();await expect(page.locator('#main-context')).toHaveText('截至12/04 16:00');await expect(page.locator('#sample-count')).toHaveText('6条样本');await expect(page.locator('#main-chart [data-pick=sample]')).toHaveCount(6)
 await page.getByRole('button',{name:'靠泊准点分析',exact:true}).click();await expect(page.locator('#main-title')).toHaveText('靠泊计划偏差');await page.locator('[data-pick=bin][data-value=long]').click();await expect(page.locator('#selection')).toContainText('超过60分钟')
 const rows=await page.evaluate(()=>(window as any).PQ_STATS_APP.read().rows);expect(rows.length).toBeGreaterThan(0);expect(rows.every((s:any)=>s.minutes>60)).toBe(true)
 await page.locator('#table-body [data-visit]').first().click();await expect(page.locator('#visit-dialog')).toBeVisible();await expect(page.locator('.visit-timeline')).toContainText('实际靠泊');await page.getByRole('button',{name:'执行计划',exact:true}).click();await expect(page.locator('#visit-content')).toContainText('执行版本');await page.keyboard.press('Escape');await expect(page.locator('#visit-dialog')).not.toBeVisible();await expect(page.locator('#selection')).toContainText('超过60分钟')
})

test('未来范围拒绝，无样本不补零，错误清旧结果后可恢复',async({page})=>{
 const log=await open(page);await page.locator('#to').fill('2026-12-05');await page.getByRole('button',{name:'查询',exact:true}).click();await expect(page.locator('#query-error')).toContainText('不能晚于');await expect(page.locator('#main-context')).toContainText('11-28—12-04')
 await page.locator('#from').fill('2026-11-01');await page.locator('#to').fill('2026-11-04');await page.getByRole('button',{name:'查询',exact:true}).click();await ready(page);await expect(page.locator('#main-chart')).toContainText('没有已离锚样本');await expect(page.locator('#main-chart svg')).toHaveCount(0);await expect(page.locator('.metric-value').first()).toContainText('—');await expect(page.locator('#export')).toBeDisabled()
 await page.locator('#reset').click();await ready(page);await page.locator('#about').click();await page.locator('#preview-state').selectOption('error');await page.getByRole('button',{name:'返回统计',exact:true}).click();await ready(page);await expect(page.locator('#table-body tr')).toHaveCount(0);await expect(page.locator('#main-chart')).toContainText('暂未读取成功');await expect(page.locator('#export')).toBeDisabled()
 await page.locator('#main-chart').getByRole('button',{name:'重新读取'}).click();await ready(page);await expect(page.locator('#table-body tr')).not.toHaveCount(0);expect(log.errors).toEqual([]);expect(log.network).toEqual([])
})

for(const size of [{width:1366,height:768},{width:1440,height:900},{width:1920,height:1080}])test(`桌面${size.width}×${size.height}图表主次与一屏布局`,async({page})=>{
 await page.setViewportSize(size);const log=await open(page)
 const g=await page.evaluate(()=>({overflow:document.documentElement.scrollHeight-innerHeight,main:document.querySelector('.analysis-grid')!.getBoundingClientRect().height,table:document.querySelector('.samples')!.getBoundingClientRect().height,right:document.querySelector('.querybar')!.scrollWidth-document.querySelector('.querybar')!.clientWidth,width:document.querySelector('#main-chart')!.clientWidth}))
 expect(g.overflow).toBeLessThanOrEqual(1);expect(g.right).toBeLessThanOrEqual(1);expect(g.main).toBeGreaterThan(g.table);expect(g.width).toBeGreaterThan(450);await expect(page.locator('#export')).toBeInViewport();await expect(page.locator('#page-range')).toBeInViewport()
 await page.screenshot({path:fileURLToPath(new URL(`../../../artifacts/stage7-prototype/waiting-${size.width}.png`,import.meta.url))});await page.getByRole('button',{name:'靠泊准点分析',exact:true}).click();await page.screenshot({path:fileURLToPath(new URL(`../../../artifacts/stage7-prototype/execution-${size.width}.png`,import.meta.url))});expect(log.errors).toEqual([]);expect(log.network).toEqual([])
})


test('短等待小时轴保留半小时刻度，零等待仍是有效样本',async({page})=>{
 await open(page);await page.locator('#ship-filter').selectOption('远川春晖');await page.getByRole('button',{name:'查询',exact:true}).click();await ready(page)
 const labels=await page.locator('#main-chart .axis-label').allTextContents();expect(labels).toContain('0.5');expect(labels).toContain('1.5')
 const zero=await page.evaluate(()=>{const d=structuredClone((window as any).PQ_SCENARIOS),m=(window as any).PQ_METRICS,v=d.visits.find((v:any)=>v.stays.length===1&&v.stays[0].left);v.stays[0].entered=v.stays[0].left;d.visits=[v];const date=m.dayKey(v.stays[0].left),r=m.query(d,{from:date,to:date,unit:'stay',ship:'',berth:''});return {mean:r.averageWait,count:r.waits.length,day:r.days[0].minutes}})
 expect(zero).toEqual({mean:0,count:1,day:0})
 await page.screenshot({path:fileURLToPath(new URL('../../../artifacts/stage7-prototype/filtered-half-hour.png',import.meta.url))})
})
