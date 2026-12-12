// 正式Vue状态机与桌面证据；全部HTTP固定拦截，绝不向开发库写入。
import {test,expect,type Page} from '@playwright/test'
import {fileURLToPath} from 'node:url'
import type {StatisticsQuery,StatisticsReport,StatisticsSample} from '../src/types/statistics'
const asOf='2026-12-05T09:00:00Z',from='2026-11-29',to='2026-12-05'
const stamp=(day:string,hour=8)=>`${day}T${String(hour).padStart(2,'0')}:00:00+08:00`
function sample(n:number):StatisticsSample{return {sampleKey:`stay-${n}`,appointmentId:String(n),portCallId:String(n+100),callNo:`YS-CALL-${n}`,shipId:String(n),shipName:n===1?'海岚晨星':`远洋${n}号`,appointmentStatusCode:'COMPLETED',berthId:String(n%3+1),berthName:`集装箱${n%3+1}号泊位`,queueEntryId:String(n+200),anchorageName:'内锚地',startedAt:stamp('2026-12-04',8),endedAt:stamp('2026-12-04',10),minutes:(n-1)*30,executedRevisionId:String(n+300),versionNo:1,groupDate:'2026-12-04'}}
function report(q:URLSearchParams):StatisticsReport{
 const a=q.get('from')??from,b=q.get('to')??to,all=Array.from({length:23},(_,i)=>sample(i+1)),ship=q.get('shipId'),berth=q.get('berthId')
 const rows=all.filter(s=>(!ship||s.shipId===ship)&&(!berth||s.berthId===berth)),daily=[]
 for(let n=Date.parse(a);n<=Date.parse(b);n+=86400000){const date=new Date(n).toISOString().slice(0,10);daily.push({date,sampleCount:date==='2026-12-04'?rows.length:date===a?1:0,averageMinutes:date==='2026-12-04'?330:date===a?0:null})}
 return {from:a,to:b,asOf,snapshot:'a'.repeat(64),ships:all.map(s=>({shipId:s.shipId,shipName:s.shipName})),berths:[1,2,3,4].map(n=>({berthId:String(n),berthName:`集装箱${n}号泊位`,statusCode:n===4?'DISABLED':'AVAILABLE'})),summary:{averageStayMinutes:330,averageVisitMinutes:300,currentAnchorageCount:8,occupancyPercent:42.5,berthedCalls:rows.length,onTimeCalls:3,onTimePercent:13,averageDeviationMinutes:40},dailyStays:daily,dailyVisits:daily.map(d=>({...d,averageMinutes:d.averageMinutes===null?null:d.averageMinutes/2})),completedStays:rows,completedVisits:rows.map(s=>({...s,sampleKey:s.sampleKey.replace('stay','visit')})),currentStays:Array.from({length:8},(_,i)=>({...sample(i+24),sampleKey:`current-${i}`,endedAt:null,minutes:120+i*30})),occupancies:rows.slice(0,12).map(s=>({...s,sampleKey:s.sampleKey.replace('stay','occupancy'),endedAt:null})),deviations:rows.map((s,i)=>({...s,sampleKey:s.sampleKey.replace('stay','deviation'),minutes:[-60,-30,0,15,30,60,90][i%7]!})),berthUsage:[1,2,3,4].map(n=>({berthId:String(n),berthName:`集装箱${n}号泊位`,statusCode:n===4?'DISABLED':'AVAILABLE',occupiedMinutes:n*60,occupancyPercent:n*10,observedSeconds:604800,callCount:n}))}
}
function operationDetail(id:string){const s=sample(Number(id));return {visit:{appointmentId:id,appointmentNo:`AP-${id}`,portCallId:s.portCallId,callNo:s.callNo,shipId:id,shipName:s.shipName,appointmentStatusCode:'COMPLETED',taskCode:'COMPLETED',requestedArrivalAt:stamp('2026-12-03'),planStatusCode:'COMPLETED',berthPlanId:id,currentRevisionId:'999',executedRevisionId:s.executedRevisionId,berthId:s.berthId,berthName:s.berthName,plannedBerthingAt:s.startedAt,plannedUnberthingAt:s.endedAt,portEnteredAt:s.startedAt,berthedAt:s.startedAt,unberthedAt:s.endedAt,queueEntryId:s.queueEntryId,anchorageName:s.anchorageName},snapshot:'facts',latestRevisionId:'999',events:[{eventId:'9',eventTypeCode:'BERTHING',eventTime:s.startedAt,queueEntryId:null,executedRevisionId:s.executedRevisionId,recordedByName:'记录员',remark:'现场日志'}],timeline:[{key:'submitted',kind:'SUBMITTED',time:stamp('2026-12-03'),label:'预约提交',eventId:null,queueEntryId:null,revisionId:null,actorName:'调度员'},{key:'berthed',kind:'BERTHING',time:s.startedAt,label:'实际靠泊',eventId:'9',queueEntryId:null,revisionId:s.executedRevisionId,actorName:'记录员'}],corrections:[{auditId:'80',eventId:'9',eventTypeCode:'BERTHING',beforeTime:stamp('2026-12-04',7),afterTime:s.startedAt,reason:'核对现场日志',actorName:'记录员',correctedAt:asOf}],impactedPlans:[]}}
function berthDetail(id:string){const d=operationDetail(id),s=sample(Number(id));return {...d.visit,shipTypeItemId:'1',shipTypeName:'集装箱船',estimatedOperationHours:8,lengthM:200,declaredDraftM:10,deadweightT:50000,manualEstimatedBerthingAt:null,cancelledAt:null,cancelReason:null,submittedAt:stamp('2026-12-03'),reviewedAt:stamp('2026-12-03'),reviewerName:'审核员',enteredAt:null,leftAt:null,events:d.events,versions:[{revisionId:s.executedRevisionId,berthPlanId:id,appointmentId:id,shipName:s.shipName,callNo:s.callNo,berthId:s.berthId,versionNo:1,plannedBerthingAt:s.startedAt,plannedUnberthingAt:s.endedAt,planStatusCode:'COMPLETED',isCurrent:false,confirmedAt:stamp('2026-12-03'),revisedAt:stamp('2026-12-03'),revisionReason:'首次安排',revisedByName:'调度员',confirmedByName:'管理员'}]}}
async function setup(page:Page,role:string|null='REVIEWER'){
 const state={role,fail:false,empty:false,zero:false,exportConflict:false,queries:[] as string[],exports:[] as string[],writes:[] as string[],errors:[] as string[]}
 page.on('pageerror',e=>state.errors.push(e.message));await page.clock.install({time:new Date(asOf)})
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;if(!path.startsWith('/api/'))return route.fallback()
  const fulfill=(json:unknown,status=200)=>route.fulfill({status,json})
  if(route.request().method()!=='GET')state.writes.push(path)
  if(path==='/api/session/logout'){state.role=null;return fulfill({user:null,csrfToken:'csrf',permissions:{canRegisterAppointment:false,canReviewAppointment:false}})}
  if(path==='/api/session')return fulfill({user:state.role?{userId:'101',username:`pq.${state.role.toLowerCase()}`,displayName:'测试账号',roleCode:state.role,roleName:state.role}:null,csrfToken:'csrf',permissions:{canRegisterAppointment:state.role==='ADMIN'||state.role==='DISPATCHER',canReviewAppointment:state.role==='ADMIN'||state.role==='REVIEWER'}})
  if(path==='/api/statistics/export'){state.exports.push(url.search);if(state.exportConflict)return fulfill({code:'STATISTICS_CHANGED',title:'快照变化'},409);return route.fulfill({contentType:'text/csv; charset=utf-8',headers:{'Content-Disposition':"attachment; filename*=UTF-8''%E7%BB%9F%E8%AE%A1.csv"},body:'\uFEFF船舶,偏差\r\n海岚晨星,-60\r\n'})}
  if(path==='/api/statistics'){
   state.queries.push(url.search);if(state.fail)return fulfill({title:'统计连接故障'},503)
   const r=report(url.searchParams)
   if(state.empty){r.completedStays=[];r.completedVisits=[];r.currentStays=[];r.occupancies=[];r.deviations=[];r.summary={averageStayMinutes:null,averageVisitMinutes:null,currentAnchorageCount:0,occupancyPercent:null,berthedCalls:0,onTimeCalls:0,onTimePercent:null,averageDeviationMinutes:null};r.dailyStays.forEach(d=>{d.sampleCount=0;d.averageMinutes=null})}
   if(state.zero){r.summary.averageStayMinutes=0;r.summary.averageVisitMinutes=0;r.summary.averageDeviationMinutes=0}
   return fulfill(r)
  }
  if(path.startsWith('/api/operations/visits/'))return fulfill(operationDetail(path.split('/').at(-1)!))
  if(path.startsWith('/api/berths/visits/'))return fulfill(berthDetail(path.split('/').at(-1)!))
  return fulfill({title:'隔离模块'},503)
 })
 await page.goto('/#statistics');await expect(page.locator('.statistics-workspace')).toBeVisible()
 if(role)await expect(page.locator('.stats-summary')).toContainText('5.5');return state
}
const query=(page:Page)=>page.locator('.stats-query').getByRole('button',{name:'查询',exact:true})
const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'业务导航'}).getByRole('button',{name,exact:true})

test('按船名或到访号直查跨页样本，不改变当前下钻、分页和导出范围',async({page})=>{
 const state=await setup(page)
 await page.getByRole('button',{name:'靠泊准点分析',exact:true}).click()
 await page.getByLabel('选择图形明细').selectOption('deviation-1')
 const input=page.getByRole('combobox',{name:'查找统计到访'})
 await input.fill('远洋23')
 const options=page.getByRole('listbox',{name:'匹配的到访'})
 await expect(options.getByRole('option',{name:/远洋23号.*YS-CALL-23/})).toHaveCount(1)
 await input.press('Enter')
 await expect(page.locator('.stats-visit-dialog')).toContainText('YS-CALL-23')
 await page.getByRole('button',{name:'返回统计'}).click()
 await expect(page.locator('.stats-samples tbody')).toContainText('海岚晨星')
 await input.fill('ys-call-22');await options.getByRole('option',{name:/远洋22号.*YS-CALL-22/}).click()
 await expect(page.locator('.stats-visit-dialog')).toContainText('YS-CALL-22')
 await page.getByRole('button',{name:'返回统计'}).click()
 await input.fill('无此船');await expect(page.getByText('当前查询范围没有匹配的到访')).toBeVisible()
 await input.press('Escape');await expect(input).toHaveValue('')
 expect(state.queries).toHaveLength(1);expect(state.writes).toEqual([])
})

test('近7日含结束日、完整候选、10条分页和明细导出范围完整',async({page})=>{
 const s=await setup(page);expect(new URLSearchParams(s.queries[0]).get('from')).toBe(from);expect(new URLSearchParams(s.queries[0]).get('to')).toBe(to)
 await expect(page.getByRole('combobox',{name:'筛选统计船舶'}).locator('option')).toHaveCount(24);await expect(page.getByRole('combobox',{name:'筛选统计泊位'})).toContainText('已停用')
 await expect(page.locator('.stats-samples tbody tr')).toHaveCount(10);await page.getByRole('button',{name:'下一页统计明细'}).click();await page.getByRole('button',{name:'下一页统计明细'}).click();await expect(page.locator('.stats-pager')).toContainText('21–23 / 23')
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出明细',exact:true}).click();expect((await download).suggestedFilename()).toBe('统计.csv');expect(new URLSearchParams(s.exports[0]).get('snapshot')).toBe('a'.repeat(64));expect(new URLSearchParams(s.exports[0]).get('asOf')).toBe(asOf);await expect(page.locator('.stats-feedback')).toContainText('23 条明细');expect(s.errors).toEqual([])
})
test('图形和键盘下钻只改明细，可见条件可清除，泊位替换日期条件',async({page})=>{
 await setup(page);await expect(page.locator('.stats-chart-canvas canvas')).toBeVisible();const choose=page.getByRole('combobox',{name:'选择图形明细'});await choose.selectOption('2026-12-04');await expect(page.locator('.stats-selection')).toContainText('2026-12-04');await expect(page.locator('.stats-samples>header')).toContainText('23 条样本');await expect(page.locator('.stats-metric-value').first()).toContainText('5.5')
 await page.locator('.stats-resource').first().click();await expect(page.locator('.stats-selection')).toContainText('集装箱1号泊位');await expect(page.locator('.stats-samples th').last()).toHaveText('区间占用（小时）');await expect(page.locator('.stats-selection')).not.toContainText('2026-12-04')
 await page.getByRole('button',{name:'清除图形筛选'}).click();await expect(page.locator('.stats-selection')).toHaveCount(0);await expect(page.locator('.stats-samples th').last()).toHaveText('等待（小时）')
 const canvas=page.locator('.stats-chart-canvas canvas'),box=(await canvas.boundingBox())!;await canvas.click({position:{x:47+(box.width-83)/14,y:box.height-37}});await expect(page.locator('.stats-selection')).toContainText(from)
})
test('当前在锚不套日期，完整8条可浏览，观察时刻清楚',async({page})=>{
 await setup(page);await page.getByRole('button',{name:'当前在锚',exact:true}).click();await expect(page.locator('.stats-samples>header')).toContainText('8 条样本');await expect(page.locator('.stats-context').first()).toContainText('2026-12-05 17:00');await expect(page.locator('.stats-samples tbody tr')).toHaveCount(8);await expect(page.locator('.stats-samples')).toContainText('不计入已离锚平均值')
 const option=page.getByRole('combobox',{name:'选择图形明细'});await expect(option.locator('option')).toHaveCount(9);await option.selectOption('current-7');await expect(page.locator('.stats-samples>header')).toContainText('1 条样本')
})
test('偏差分布与散点配色一致，负零正区间和导出下钻明确',async({page})=>{
 const s=await setup(page);await page.getByRole('button',{name:'靠泊准点分析',exact:true}).click();await expect(page.locator('.stats-main-chart h2')).toHaveText('靠泊计划偏差')
 for(const bin of await page.locator('.stats-distribution').all()){const colors=await bin.evaluate(e=>[getComputedStyle(e.querySelector('span>i')!).backgroundColor,getComputedStyle(e.querySelector('.stats-track>i')!).backgroundColor]);expect(colors[0]).toBe(colors[1])}
 await page.getByRole('button',{name:/延后超过60分钟/}).click();await expect(page.locator('.stats-selection')).toHaveText('延后超过60分钟');await expect(page.locator('.stats-samples td').last()).toHaveText('+90')
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出明细',exact:true}).click();await download;const q=new URLSearchParams(s.exports[0]);expect(q.get('kind')).toBe('deviation');expect(q.get('drill')).toBe('bin');expect(q.get('value')).toBe('long')
})
test('到访事实只读、执行版本按需加载、关联导航返回保留范围和选择',async({page})=>{
 const s=await setup(page);await page.getByRole('combobox',{name:'选择图形明细'}).selectOption('2026-12-04');await page.locator('.stats-samples tbody button').first().click();await expect(page.getByRole('dialog',{name:'海岚晨星'})).toBeVisible();await expect(page.locator('.stats-timeline')).toContainText('实际靠泊');await page.getByRole('button',{name:'执行计划',exact:true}).click();await expect(page.locator('.stats-record-facts')).toContainText('V1');await page.getByRole('button',{name:'实际记录',exact:true}).first().click();await expect(page.locator('.stats-visit-content')).toContainText('现场日志');await expect(page.locator('.stats-visit-content')).toContainText('时间更正记录')
 await page.getByRole('button',{name:'预约资料',exact:true}).last().click();await expect(page).toHaveURL(/#appointments$/);await nav(page,'查询统计').click();await expect(page.locator('.stats-selection')).toContainText('2026-12-04');await expect(page.locator('.stats-samples tbody tr').first()).toHaveClass(/is-selected/);expect(s.writes).toEqual([])
})
test('查询失败清除失效值并恢复，无样本与真实零分开',async({page})=>{
 const s=await setup(page);s.fail=true;await page.getByRole('button',{name:'刷新',exact:true}).click();await expect(page.locator('.stats-feedback')).toContainText('统计连接故障');await expect(page.locator('.stats-metric-value').first()).toContainText('—');await expect(page.locator('.stats-samples tbody tr')).toHaveCount(0);await expect(page.getByRole('button',{name:'导出明细',exact:true})).toBeDisabled()
 s.fail=false;s.empty=true;await page.getByRole('button',{name:'重新读取统计',exact:true}).click();await expect(page.locator('.stats-plot')).toContainText('没有已离锚样本');await expect(page.locator('.stats-metric-value').first()).toContainText('—');s.empty=false;s.zero=true;await page.getByRole('button',{name:'刷新',exact:true}).click();await expect(page.locator('.stats-metric-value').first()).toHaveText('0小时')
})
test('导出409阻止旧快照继续下载，刷新后可恢复',async({page})=>{
 const s=await setup(page);s.exportConflict=true;await page.getByRole('button',{name:'导出明细',exact:true}).click();await expect(page.locator('.stats-feedback')).toContainText('请刷新统计后重新导出');await expect(page.getByRole('button',{name:'导出明细',exact:true})).toBeDisabled();await page.getByRole('button',{name:'刷新统计',exact:true}).click();await expect(page.getByRole('button',{name:'导出明细',exact:true})).toBeEnabled();expect(s.exports).toHaveLength(1)
})
test('迟到旧条件与离页取消不冒充新条件，成功缓存恢复原位',async({page})=>{
 const s=await setup(page);let release:()=>void=()=>{},received=false;const gate=new Promise<void>(r=>release=r)
 await page.route('**/api/statistics?*',async route=>{const url=new URL(route.request().url());if(url.searchParams.get('shipId')==='2'){received=true;await gate;await route.fulfill({json:report(url.searchParams)}).catch(()=>{});return}await route.fallback()})
 await page.getByRole('combobox',{name:'筛选统计船舶'}).selectOption('2');await query(page).click();await expect.poll(()=>received).toBe(true);await nav(page,'总览').click();await nav(page,'查询统计').click();release();await expect(page.locator('.stats-summary')).toContainText('5.5');await expect(page.locator('.stats-samples tbody tr')).toHaveCount(1);await expect(page.locator('.stats-samples tbody')).toContainText('远洋2号')
 const count=s.queries.length;await nav(page,'总览').click();await nav(page,'查询统计').click();expect(s.queries).toHaveLength(count)
})
test('日期快捷和中文条件完整提交，切主题不重读，非法区间保留成功条件',async({page})=>{
 const s=await setup(page);await page.getByRole('button',{name:'近30日',exact:true}).click();await expect.poll(()=>new URLSearchParams(s.queries.at(-1)).get('from')).toBe('2026-11-06');await page.getByRole('combobox',{name:'筛选统计船舶'}).selectOption('1');await query(page).click();await expect(page.locator('.stats-samples tbody')).toContainText('海岚晨星');const count=s.queries.length;await page.getByRole('button',{name:'靠泊准点分析',exact:true}).click();expect(s.queries).toHaveLength(count)
 await page.getByLabel('开始日期',{exact:true}).fill('2026-12-06');await query(page).click();await expect(page.locator('.stats-feedback')).toContainText('开始日期不能晚于');expect(s.queries).toHaveLength(count);await expect(page.locator('.stats-context').first()).toContainText('2026-11-06')
})
test('轮询仅活动空闲页，弹层/离页暂停，退出清除已读历史',async({page})=>{
 const s=await setup(page);await page.clock.fastForward(31000);await expect.poll(()=>s.queries.length).toBeGreaterThan(1);await page.locator('.stats-samples tbody button').first().click();const paused=s.queries.length;await page.clock.fastForward(61000);expect(s.queries).toHaveLength(paused);await page.keyboard.press('Escape');await nav(page,'总览').click();await page.clock.fastForward(61000);expect(s.queries).toHaveLength(paused);await nav(page,'查询统计').click();await expect.poll(()=>s.queries.length).toBeGreaterThan(paused)
 await page.getByRole('button',{name:'退出',exact:true}).click();await expect(page.locator('.stats-login')).toContainText('请在账号区登录后继续');await expect(page.locator('.stats-visit-content')).not.toContainText('现场日志');await expect(page.locator('.stats-samples')).toHaveCount(0)
})
for(const role of ['ADMIN','DISPATCHER','REVIEWER','RECORDER'])test(`${role}可读统计且无登记写操作`,async({page})=>{const s=await setup(page,role);await expect(page.getByRole('button',{name:'导出明细',exact:true})).toBeEnabled();await page.locator('.stats-samples tbody button').first().click();await expect(page.getByRole('button',{name:'更正时间',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'确认靠泊',exact:true})).toHaveCount(0);expect(s.writes).toEqual([])})
test('匿名需要真实登录，统计API不会提前读取',async({page})=>{const s=await setup(page,null);await expect(page.locator('.stats-login')).toContainText('请在账号区登录');expect(s.queries).toEqual([])})
for(const size of [{width:1366,height:768},{width:1440,height:900},{width:1920,height:1080}])test(`桌面${size.width}×${size.height}三层布局与底部可达`,async({page})=>{
 await page.setViewportSize(size);const s=await setup(page);await expect(page.locator('.stats-chart-canvas canvas')).toBeVisible();const geo=await page.evaluate(()=>{const e=(s:string)=>document.querySelector(s)!.getBoundingClientRect();return {height:document.documentElement.scrollHeight,shell:e('.port-workspace'),samples:e('.stats-samples'),footer:e('.stats-samples>footer'),comparison:e('.stats-comparison'),note:e('.stats-comparison-foot'),font:getComputedStyle(document.querySelector('.stats-samples td')!).fontSize}})
 expect(geo.height).toBeLessThanOrEqual(size.height);expect(geo.footer.bottom).toBeLessThanOrEqual(geo.samples.bottom-3);expect(geo.note.bottom).toBeLessThanOrEqual(geo.comparison.bottom-5);expect(geo.samples.bottom).toBeLessThan(size.height);expect(Number.parseFloat(geo.font)).toBeGreaterThanOrEqual(13)
 await page.locator('.stats-samples tbody tr').last().scrollIntoViewIfNeeded();await expect(page.locator('.stats-samples tbody tr').last()).toBeInViewport();await page.locator('.stats-table-scroll').evaluate(el=>el.scrollTop=0)
 await page.screenshot({path:fileURLToPath(new URL(`../../../artifacts/stage7/statistics-mock-waiting-${size.width}.png`,import.meta.url))});await page.getByRole('button',{name:'靠泊准点分析',exact:true}).click();await expect(page.locator('.stats-chart-canvas canvas')).toBeVisible();await page.screenshot({path:fileURLToPath(new URL(`../../../artifacts/stage7/statistics-mock-execution-${size.width}.png`,import.meta.url))});expect(s.errors).toEqual([])
})

test('新查询废弃旧响应，未提交草稿不能导出旧条件',async({page})=>{
 await setup(page);let release:()=>void=()=>{},received=false;const gate=new Promise<void>(r=>release=r)
 await page.route('**/api/statistics?*',async route=>{const url=new URL(route.request().url());if(url.searchParams.get('shipId')==='2'){received=true;await gate;await route.fulfill({json:report(url.searchParams)}).catch(()=>{});return}return route.fallback()})
 await page.getByRole('combobox',{name:'筛选统计船舶'}).selectOption('2');await expect(page.getByRole('button',{name:'查询后导出'})).toBeDisabled();await query(page).click();await expect.poll(()=>received).toBe(true)
 await page.getByRole('combobox',{name:'筛选统计船舶'}).selectOption('1');await query(page).click();await expect(page.locator('.stats-samples tbody')).toContainText('海岚晨星');release();await expect(page.locator('.stats-samples tbody')).not.toContainText('远洋2号');await expect(page.locator('.stats-context').first()).toContainText('海岚晨星')
})
test('后台暂停统计轮询，回到前台按过期范围重读',async({page})=>{
 const s=await setup(page);const count=s.queries.length
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))});await page.clock.fastForward(61000);expect(s.queries).toHaveLength(count)
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'))});await expect.poll(()=>s.queries.length).toBeGreaterThan(count)
})
test('图表模块加载失败有恢复入口，统计明细仍可读取',async({page})=>{
 let failed=false
 await page.route('**/*echarts_core.js*',async route=>{if(!failed){failed=true;return route.abort('failed')}return route.fallback()})
 await setup(page);await expect(page.getByRole('button',{name:'重新加载图表',exact:true})).toBeVisible();await expect(page.locator('.stats-samples tbody tr')).toHaveCount(10)
 await page.getByRole('button',{name:'重新加载图表',exact:true}).click();await expect(page.locator('.stats-chart-canvas canvas')).toBeVisible()
})

test('不足一分钟仍显示实际非零等待，不能舍入成零',async({page})=>{
 await setup(page)
 await page.route('**/api/statistics?*',route=>{const r=report(new URL(route.request().url()).searchParams);r.summary.averageStayMinutes=.5;r.completedStays=[{...sample(1),minutes:.5}];r.dailyStays.forEach(d=>{d.sampleCount=d.date==='2026-12-04'?1:0;d.averageMinutes=d.date==='2026-12-04'?.5:null});return route.fulfill({json:r})})
 await page.getByRole('button',{name:'刷新',exact:true}).click();await expect(page.locator('.stats-metric-value').first()).toHaveText('0.00833小时');await expect(page.locator('.stats-samples td').last()).toHaveText('0.00833')
})

test('网络中断提供中文恢复反馈，错误不泄漏浏览器实现文字',async({page})=>{
 await setup(page);await page.route('**/api/statistics?*',route=>route.abort('connectionreset'))
 await page.getByRole('button',{name:'刷新',exact:true}).click();await expect(page.locator('.stats-feedback')).toContainText('无法连接统计服务，请检查连接后重试');await expect(page.locator('.stats-metric-value').first()).toContainText('—');await expect(page.getByRole('button',{name:'重新读取统计'})).toBeVisible()
})

for(const action of ['主题','泊位','查询'] as const)test(`延迟导出后切换${action}废弃旧文件，只允许新范围下载`,async({page})=>{
 const s=await setup(page);let release:()=>void=()=>{},received=false,settled=false,hold=true;const gate=new Promise<void>(r=>release=r),downloads:string[]=[];page.on('download',d=>downloads.push(d.suggestedFilename()))
 await page.route('**/api/statistics/export?*',async route=>{if(!hold)return route.fallback();hold=false;received=true;await gate;await route.fulfill({contentType:'text/csv',body:'old scope'}).catch(()=>{});settled=true})
 await page.getByRole('button',{name:'导出明细',exact:true}).click();await expect.poll(()=>received).toBe(true)
 if(action==='主题')await page.getByRole('button',{name:'靠泊准点分析',exact:true}).click()
 else if(action==='泊位')await page.locator('.stats-resource').first().click()
 else{await page.getByRole('combobox',{name:'筛选统计船舶'}).selectOption('1');await query(page).click()}
 await expect(page.getByRole('button',{name:'导出明细',exact:true})).toBeEnabled();release();await expect.poll(()=>settled).toBe(true);await page.waitForTimeout(100);expect(downloads).toEqual([]);await expect(page.locator('.stats-feedback')).toHaveCount(0)
 const next=page.waitForEvent('download');await page.getByRole('button',{name:'导出明细',exact:true}).click();await next;expect(downloads).toHaveLength(1)
 const q=new URLSearchParams(s.exports.at(-1));expect(q.get('kind')).toBe(action==='主题'?'deviation':action==='泊位'?'occupancy':'stay');if(action==='泊位')expect(q.get('value')).toBe('1');if(action==='查询')expect(q.get('shipId')).toBe('1')
})
test('同范围导出允许调整窗口和查看到访，反馈保留发起时数量',async({page})=>{
 await setup(page);let release:()=>void=()=>{},received=false;const gate=new Promise<void>(r=>release=r)
 await page.route('**/api/statistics/export?*',async route=>{received=true;await gate;return route.fulfill({contentType:'text/csv',body:'same scope'})})
 await page.getByRole('button',{name:'导出明细',exact:true}).click();await expect.poll(()=>received).toBe(true);await page.setViewportSize({width:1366,height:768});await page.locator('.stats-samples tbody button').first().click();await expect(page.locator('.stats-visit-dialog')).toBeVisible();const download=page.waitForEvent('download');release();await download;await expect(page.locator('.stats-feedback')).toContainText('已导出 23 条明细')
})

for(const endpoint of ['报告','导出','到访','执行计划'] as const)test(`${endpoint}401按Cookie过期恢复登录并清除已读统计历史`,async({page})=>{
 const s=await setup(page);await page.locator('.stats-samples tbody button').first().click();await page.getByRole('button',{name:'执行计划',exact:true}).click();await expect(page.locator('.stats-record-facts')).toContainText('V1');await page.getByRole('button',{name:'关闭统计到访详情'}).click()
 const pattern=endpoint==='报告'?'**/api/statistics?*':endpoint==='导出'?'**/api/statistics/export?*':endpoint==='到访'?'**/api/operations/visits/*':'**/api/berths/visits/*'
 await page.route(pattern,route=>{s.role=null;return route.fulfill({status:401,json:{title:'会话已过期'}})})
 if(endpoint==='报告')await page.getByRole('button',{name:'刷新',exact:true}).click()
 else if(endpoint==='导出')await page.getByRole('button',{name:'导出明细',exact:true}).click()
 else{await page.locator('.stats-samples tbody button').first().click();if(endpoint==='执行计划')await page.getByRole('button',{name:'执行计划',exact:true}).click()}
 await expect(page.locator('.workspace-account').getByRole('button',{name:'登录',exact:true})).toBeVisible();await expect(page.locator('.workspace-account').getByRole('button',{name:'退出',exact:true})).toHaveCount(0);await expect(page.locator('.stats-login')).toContainText('请在账号区登录');await expect(page.locator('.stats-samples')).toHaveCount(0);await expect(page.locator('.stats-visit-content')).not.toContainText('现场日志');await expect(page.locator('.stats-record-facts')).toHaveCount(0);expect(s.writes).toEqual([])
})
test('详情401会中止同会话的迟到导出，不恢复旧文件或成功反馈',async({page})=>{
 const s=await setup(page);let release:()=>void=()=>{},received=false,settled=false;const gate=new Promise<void>(r=>release=r),downloads:string[]=[];page.on('download',d=>downloads.push(d.suggestedFilename()))
 await page.route('**/api/statistics/export?*',async route=>{received=true;await gate;await route.fulfill({contentType:'text/csv',body:'expired session'}).catch(()=>{});settled=true})
 await page.route('**/api/operations/visits/*',route=>{s.role=null;return route.fulfill({status:401,json:{title:'会话已过期'}})})
 await page.getByRole('button',{name:'导出明细',exact:true}).click();await expect.poll(()=>received).toBe(true);await page.locator('.stats-samples tbody button').first().click();await expect(page.locator('.stats-login')).toBeVisible();release();await expect.poll(()=>settled).toBe(true);await page.waitForTimeout(100);expect(downloads).toEqual([]);await expect(page.locator('.stats-feedback')).toHaveCount(0)
})
test('导出成功不改变图表或明细位置，长等待条显示单位和值',async({page})=>{
 await setup(page);await page.getByRole('button',{name:'当前在锚',exact:true}).click();await expect(page.locator('.stats-chart-canvas canvas')).toBeVisible()
 const before=await page.locator('.stats-analysis').boundingBox();const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出明细',exact:true}).click();await download;await expect(page.locator('.stats-feedback')).toHaveClass(/stats-toast/);expect(await page.locator('.stats-analysis').boundingBox()).toEqual(before)
 await page.screenshot({path:fileURLToPath(new URL('../../../artifacts/stage7/statistics-mock-current-wait.png',import.meta.url))})
})

test('关联写入失效会废弃导出并立即重读活动页，不等待下一次轮询',async({page})=>{
 const s=await setup(page);let release:()=>void=()=>{},received=false;const gate=new Promise<void>(r=>release=r),downloads:string[]=[];page.on('download',d=>downloads.push(d.suggestedFilename()))
 await page.route('**/api/statistics/export?*',async route=>{received=true;await gate;await route.fulfill({contentType:'text/csv',body:'invalidated'}).catch(()=>{})})
 await page.getByRole('button',{name:'导出明细',exact:true}).click();await expect.poll(()=>received).toBe(true);const count=s.queries.length
 // 固定API层直接触发组件对外失效契约；真实写入联动另由主线HTTP验收。
 await page.locator('.statistics-workspace').evaluate(el=>(el as any).__vueParentComponent.exposed.invalidate())
 await expect.poll(()=>s.queries.length).toBeGreaterThan(count);await expect(page.getByRole('button',{name:'导出明细',exact:true})).toBeEnabled();release();await page.waitForTimeout(100);expect(downloads).toEqual([])
})

test('新查询尚未返回先到的旧导出也必须废弃，不能借旧成功快照下载',async({page})=>{
 const s=await setup(page);let releaseExport:()=>void=()=>{},releaseQuery:()=>void=()=>{},exportReceived=false,queryReceived=false,exportSettled=false,firstExport=true;const exportGate=new Promise<void>(r=>releaseExport=r),queryGate=new Promise<void>(r=>releaseQuery=r),downloads:string[]=[];page.on('download',d=>downloads.push(d.suggestedFilename()))
 await page.route('**/api/statistics/export?*',async route=>{if(!firstExport)return route.fallback();firstExport=false;exportReceived=true;await exportGate;await route.fulfill({contentType:'text/csv',body:'old success scope'}).catch(()=>{});exportSettled=true})
 await page.route('**/api/statistics?*',async route=>{const u=new URL(route.request().url());if(u.searchParams.get('shipId')!=='1')return route.fallback();queryReceived=true;await queryGate;await route.fulfill({json:report(u.searchParams)})})
 await page.getByRole('button',{name:'导出明细',exact:true}).click();await expect.poll(()=>exportReceived).toBe(true);await page.getByRole('combobox',{name:'筛选统计船舶'}).selectOption('1');await query(page).click();await expect.poll(()=>queryReceived).toBe(true)
 releaseExport();await expect.poll(()=>exportSettled).toBe(true);await page.waitForTimeout(100);expect(downloads).toEqual([]);await expect(page.locator('.stats-summary')).toHaveAttribute('aria-busy','true');await expect(page.locator('.stats-feedback')).toHaveCount(0)
 releaseQuery();await expect(page.getByRole('button',{name:'导出明细',exact:true})).toBeEnabled();const next=page.waitForEvent('download');await page.getByRole('button',{name:'导出明细',exact:true}).click();await next;expect(downloads).toHaveLength(1);expect(new URLSearchParams(s.exports.at(-1)).get('shipId')).toBe('1')
})
test('导出进行时公共刷新能取消旧文件并立即读取，不是无反应按钮',async({page})=>{
 const s=await setup(page);let release:()=>void=()=>{},received=false;const gate=new Promise<void>(r=>release=r),downloads:string[]=[];page.on('download',d=>downloads.push(d.suggestedFilename()))
 await page.route('**/api/statistics/export?*',async route=>{received=true;await gate;await route.fulfill({contentType:'text/csv',body:'before refresh'}).catch(()=>{})})
 await page.getByRole('button',{name:'导出明细',exact:true}).click();await expect.poll(()=>received).toBe(true);const count=s.queries.length;await page.getByRole('button',{name:'刷新',exact:true}).click();await expect.poll(()=>s.queries.length).toBeGreaterThan(count);release();await page.waitForTimeout(100);expect(downloads).toEqual([]);await expect(page.locator('.stats-feedback')).toHaveCount(0)
})
