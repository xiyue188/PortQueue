// 仅验证前端状态机与桌面布局；所有API拦截，不向开发库写入。
import {test,expect,type Page} from '@playwright/test'
import {fileURLToPath} from 'node:url'
import type {OperationVisit,OperationVisitDetail,OperationCommand} from '../src/types/operations'
const time='2026-11-29T08:00:00+08:00'
function visit(id:string,task:OperationVisit['taskCode']='PORT_ENTER'):OperationVisit{return {appointmentId:id,appointmentNo:`AP-${id}`,portCallId:id,callNo:`CALL-${id}`,shipId:id,shipName:`远洋${id}号`,appointmentStatusCode:task==='COMPLETED'?'COMPLETED':'APPROVED',taskCode:task,requestedArrivalAt:time,planStatusCode:'CONFIRMED',berthPlanId:id,currentRevisionId:'81',executedRevisionId:task==='UNBERTHING'||task==='COMPLETED'?'81':null,berthId:'1',berthName:'集装箱1号泊位',plannedBerthingAt:time,plannedUnberthingAt:'2026-11-29T18:00:00+08:00',portEnteredAt:task==='BERTHING'||task==='UNBERTHING'||task==='COMPLETED'?time:null,berthedAt:task==='UNBERTHING'||task==='COMPLETED'?time:null,unberthedAt:task==='COMPLETED'?time:null,queueEntryId:task==='ANCHORAGE_LEAVE'?'7':null,anchorageName:task==='ANCHORAGE_LEAVE'?'北侧锚地':null}}
function detail(v:OperationVisit):OperationVisitDetail {return {visit:v,snapshot:`snapshot-${v.appointmentId}`,latestRevisionId:'81',events:[],timeline:[{key:'submitted',kind:'SUBMITTED',time,label:'预约提交',eventId:null,queueEntryId:null,revisionId:null,actorName:'测试调度'}],corrections:[],impactedPlans:[]}}
async function setup(page:Page,role='RECORDER'){
 page.on('pageerror',error=>console.error('PAGE ERROR:',error.message))
 const items=[visit('1'),visit('2','BERTHING'),visit('3','UNBERTHING'),visit('4','ANCHORAGE_LEAVE'),visit('5','NEEDS_PLAN'),visit('6','COMPLETED'),...Array.from({length:15},(_,i)=>visit(String(i+7)))]
 const details=new Map(items.map(v=>[v.appointmentId,detail(v)]));const writes:OperationCommand[]=[];let lost=false,failReads=false,signedIn=true,receipt:unknown=null;const queries:string[]=[]
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname
  if(!path.startsWith('/api/'))return route.fallback()
  const fulfill=(data:unknown,status=200)=>route.fulfill({status,json:data})
  if(path==='/api/session/logout'){signedIn=false;return fulfill({user:null,csrfToken:'csrf',permissions:{canRegisterAppointment:false,canReviewAppointment:false}})}
  if(path==='/api/session')return fulfill({user:signedIn?{userId:'101',username:'pq.recorder',displayName:'测试记录员',roleCode:role,roleName:role==='REVIEWER'?'审核员':'记录员'}:null,csrfToken:'csrf',permissions:{canRegisterAppointment:false,canReviewAppointment:role==='REVIEWER'}})
  if(!path.startsWith('/api/operations'))return fulfill({title:'未加载该模块'},503)
  if(path==='/api/operations/resources')return fulfill([1,2,3].map(n=>({berthId:String(n),berthName:`集装箱${n}号泊位`,statusCode:'AVAILABLE',appointmentId:n===1?'3':null,shipName:n===1?'远洋3号':null,berthedAt:n===1?time:null,plannedUnberthingAt:null})))
  if(path.includes('/requests/'))return receipt?fulfill(receipt):fulfill({},404)
  if(path.endsWith('/commands')){
    const command=route.request().postDataJSON() as OperationCommand;writes.push(command)
    expect(route.request().headers()['x-csrf-token']).toBe('csrf')
    const id=path.split('/')[4]!,d=details.get(id)!
    receipt={appointmentId:id,eventId:'100',eventTypeCode:command.action==='CORRECT_TIME'?d.events.find(e=>e.eventId===command.eventId)!.eventTypeCode:command.action,eventTime:command.eventTime,action:command.action,replayed:false}
    if(command.action==='CORRECT_TIME'){const e=d.events.find(e=>e.eventId===command.eventId)!;d.corrections.push({auditId:'800',eventId:e.eventId,eventTypeCode:e.eventTypeCode,beforeTime:e.eventTime,afterTime:command.eventTime,reason:command.reason,actorName:'测试记录员',correctedAt:time});e.eventTime=command.eventTime}
    else{d.events.push({eventId:'100',eventTypeCode:command.action,eventTime:command.eventTime,queueEntryId:null,executedRevisionId:command.executedRevisionId??null,recordedByName:'测试记录员',remark:command.reason});d.visit.taskCode=command.action==='PORT_ENTER'?'BERTHING':command.action==='BERTHING'?'UNBERTHING':'COMPLETED'}
    d.snapshot+='-saved';if(lost)return route.abort('connectionreset');return fulfill(receipt)
  }
  if(failReads)return fulfill({title:'连接失败'},503)
  if(path==='/api/operations/visits'){
    queries.push(url.search);const keyword=url.searchParams.get('keyword')??'',task=url.searchParams.get('task')??'',pageNo=Number(url.searchParams.get('page')),pageSize=Number(url.searchParams.get('pageSize'))
    const matched=items.filter(v=>(!keyword||`${v.shipName} ${v.callNo}`.includes(keyword))&&(!task||task===v.taskCode))
    return fulfill({page:pageNo,pageSize,totalCount:matched.length,items:matched.slice((pageNo-1)*pageSize,pageNo*pageSize)})
  }
  const d=details.get(path.split('/').at(-1)!);return d?fulfill(d):fulfill({},404)
 })
 await page.goto('/#events');await expect(page.locator('.op-identity h2')).toHaveText('远洋1号')
 return {items,details,writes,queries,loseResponse:()=>lost=true,failReads:()=>failReads=true}
}
const form=(page:Page)=>page.locator('.op-entry')
async function preview(page:Page){await page.locator('#op-time').fill('2026-11-29T09:00:00');await form(page).getByRole('button',{name:'核对进港时间'}).click();await expect(page.getByRole('dialog',{name:'进港登记确认'})).toBeVisible()}
test('分页与筛选保留选择，提交关键词可清除，选择占用不暗中筛清单',async({page})=>{
 const state=await setup(page)
 await expect(page.locator('.op-docket>header')).toContainText('21 艘次')
 await page.getByRole('button',{name:'下一页作业到访'}).click();await expect(page.locator('.op-tasks')).toContainText('远洋21号')
 await expect(page.locator('.op-identity h2')).toHaveText('远洋1号')
 await page.getByRole('button',{name:'待靠泊',exact:true}).click();await expect(page.locator('.op-tasks')).toContainText('远洋2号');await expect(page.locator('.op-identity h2')).toHaveText('远洋1号')
 await page.getByRole('searchbox',{name:'查找作业到访'}).fill('远洋2');await page.locator('.op-search').getByRole('button',{name:'查询'}).click();await expect(page.locator('.op-applied-query')).toContainText('远洋2')
 await page.getByRole('button',{name:'清除作业关键词'}).click();await expect(page.locator('.op-applied-query')).toHaveCount(0)
 await page.locator('.op-berths').getByRole('button',{name:/远洋3号/}).click();await expect(page.locator('.op-identity h2')).toHaveText('远洋3号');await expect(page.locator('.op-tasks')).toContainText('远洋2号')
 expect(state.writes).toHaveLength(0)
})
test('预览取消不写入，确认保留秒与+08:00，成功刷新失败明确区分',async({page})=>{
 const state=await setup(page);await preview(page)
 await page.getByRole('button',{name:'返回修改',exact:true}).click();expect(state.writes).toHaveLength(0)
 await page.locator('#op-time').fill('2026-11-29T09:00:37');await form(page).getByRole('button',{name:'核对进港时间'}).click();state.failReads()
 await page.getByRole('button',{name:'确认进港',exact:true}).click();await expect(page.locator('.op-heading')).toContainText('实际进港已登记。最新页面暂未读取成功')
 expect(state.writes).toHaveLength(1);expect(state.writes[0]?.eventTime).toBe('2026-11-29T09:00:37+08:00');expect(state.writes[0]?.expectedSnapshot).toBe('snapshot-1')
})
test('未知结果可退出并只读查回执，不重复POST',async({page})=>{
 const state=await setup(page);state.loseResponse();await preview(page);await page.getByRole('button',{name:'确认进港',exact:true}).click()
 await expect(page.getByRole('button',{name:'只读核对结果'})).toBeVisible();await page.getByRole('button',{name:'稍后核对'}).click();await page.getByRole('button',{name:'核对未确认的登记'}).click();await page.getByRole('button',{name:'只读核对结果'}).click()
 await expect(page.locator('.op-heading')).toContainText('实际进港已登记');expect(state.writes).toHaveLength(1);await expect(page.locator('#op-action-title')).toHaveText('靠泊登记')
})
test('五类实际事件均可受控更正，原因和原新时间可追溯',async({page})=>{
 const state=await setup(page)
 const d=state.details.get('1')!;d.events=['ANCHORAGE_ENTER','ANCHORAGE_LEAVE','PORT_ENTER','BERTHING','UNBERTHING'].map((eventTypeCode,i)=>({eventId:String(200+i),eventTypeCode:eventTypeCode as never,eventTime:time,queueEntryId:i<2?'7':null,executedRevisionId:i>2?'81':null,recordedByName:'测试记录员',remark:null}));d.timeline.push(...d.events.map(e=>({key:e.eventId,kind:e.eventTypeCode,time:e.eventTime,label:e.eventTypeCode,eventId:e.eventId,queueEntryId:e.queueEntryId,revisionId:e.executedRevisionId,actorName:e.recordedByName})))
 await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByRole('button',{name:'完整时间线'}).click();await expect(page.locator('.op-full-timeline li[data-event]')).toHaveCount(5)
 await page.locator('.op-full-timeline li[data-event]').first().getByRole('button',{name:'更正时间'}).click();await expect(page.locator('#op-action-title')).toHaveText('更正实际入锚时间')
 await page.locator('#op-time').fill('2026-11-29T07:59:00');await page.locator('#op-reason').fill('核对现场日志');await page.getByRole('button',{name:'核对更正时间'}).click();await expect(page.locator('.op-confirm-facts')).toContainText('2026-11-29 08:00:00');await page.getByRole('button',{name:'确认更正',exact:true}).click()
 expect(state.writes[0]?.action).toBe('CORRECT_TIME');expect(state.writes[0]?.eventId).toBe('200');expect(state.writes[0]?.reason).toBe('核对现场日志')
 await page.getByRole('button',{name:'完整时间线'}).click();await expect(page.locator('.op-correction')).toContainText('核对现场日志');await expect(page.locator('.op-correction del')).toHaveText('2026-11-29 08:00:00')
})
test('审核员只读，退出清理时间线和已加载身份资料',async({page})=>{
 const state=await setup(page,'REVIEWER');await expect(page.locator('.op-entry')).toHaveCount(0);await page.getByRole('button',{name:'完整时间线'}).click();await expect(page.getByRole('button',{name:'更正时间',exact:true})).toHaveCount(0)
 await page.getByRole('button',{name:'关闭完整时间线'}).click();await page.getByRole('button',{name:'退出',exact:true}).click();await expect(page.locator('.operations-workspace')).toContainText('请在账号区登录后继续');await expect(page.locator('.op-identity')).toHaveCount(0);expect(state.writes).toHaveLength(0)
})
test('登记草稿暂停轮询，取消后恢复；离开页面不请求作业',async({page})=>{
 const state=await setup(page);await page.clock.install();await page.locator('#op-time').fill('2026-11-29T09:00:00');const count=state.queries.length
 await page.clock.fastForward(31000);expect(state.queries).toHaveLength(count)
 await page.getByRole('button',{name:'取消编辑'}).click();await page.clock.fastForward(31000);await expect.poll(()=>state.queries.length).toBeGreaterThan(count)
 await page.getByRole('navigation',{name:'业务导航'}).getByRole('button',{name:'总览',exact:true}).click();const hidden=state.queries.length;await page.clock.fastForward(61000);expect(state.queries).toHaveLength(hidden)
})
for(const size of [{width:1366,height:768},{width:1440,height:900},{width:1920,height:1080}])test(`桌面${size.width}×${size.height}主操作可见且外框无纵向滚动`,async({page})=>{
 await page.setViewportSize(size);await setup(page)
 const geometry=await page.evaluate(()=>{const shell=document.querySelector('.port-workspace')!.getBoundingClientRect(),button=document.querySelector('.op-entry button[type=submit]')!.getBoundingClientRect(),registration=document.querySelector('.op-registration')!.getBoundingClientRect(),support=document.querySelector('.op-support')!.getBoundingClientRect();return {height:innerHeight,document:document.documentElement.scrollHeight,shellBottom:shell.bottom,buttonBottom:button.bottom,registrationBottom:registration.bottom,registrationWidth:registration.width,supportWidth:support.width}})
 expect(geometry.document).toBeLessThanOrEqual(size.height);expect(geometry.shellBottom).toBeLessThan(size.height);expect(geometry.buttonBottom).toBeLessThanOrEqual(geometry.registrationBottom-12);expect(geometry.registrationWidth).toBeGreaterThan(330);expect(geometry.supportWidth).toBeGreaterThanOrEqual(230)
 for(const row of await page.locator('.op-task').all()){const bounds=await row.evaluate(el=>{const row=el.getBoundingClientRect(),small=el.querySelector('small')!.getBoundingClientRect();return {height:small.height,top:small.top-row.top,bottom:row.bottom-small.bottom}});expect(bounds.height).toBeGreaterThanOrEqual(18);expect(bounds.top).toBeGreaterThan(0);expect(bounds.bottom).toBeGreaterThan(0)}
 await page.locator('.op-task').last().scrollIntoViewIfNeeded();await expect(page.locator('.op-task').last()).toBeInViewport();await page.locator('.op-tasks').evaluate(el=>el.scrollTop=0)
 await page.screenshot({path:fileURLToPath(new URL(`../../../artifacts/ui-fix-dec1/operations-mock-${size.width}.png`,import.meta.url))})
})



test('迟到的旧搜索不覆盖新条件，失败响应清除对应清单',async({page})=>{
 await setup(page);let release:()=>void=()=>{};const gate=new Promise<void>(r=>release=r);let received=false
 await page.route('**/api/operations/visits?*',async route=>{const q=new URL(route.request().url()).searchParams.get('keyword');if(q==='旧查询'){received=true;await gate;await route.fulfill({json:{page:1,pageSize:20,totalCount:1,items:[visit('99')]}}).catch(()=>{});return}if(q==='断线')return route.fulfill({status:503,json:{title:'连接失败'}});return route.fallback()})
 const search=page.getByRole('searchbox',{name:'查找作业到访'});await search.fill('旧查询');await page.locator('.op-search').getByRole('button',{name:'查询'}).click();await expect.poll(()=>received).toBe(true)
 await search.fill('远洋2');await page.locator('.op-search').getByRole('button',{name:'查询'}).click();await expect(page.locator('.op-tasks')).toContainText('远洋2号');release();await expect(page.locator('.op-tasks')).not.toContainText('远洋99号')
 await search.fill('断线');await page.locator('.op-search').getByRole('button',{name:'查询'}).click();await expect(page.locator('.op-tasks')).toContainText('连接失败');await expect(page.locator('.op-task')).toHaveCount(0);await expect(page.locator('.op-identity h2')).toHaveText('远洋1号')
})
test('未知请求无回执且基准变化，关闭旧确认并重读，不能用旧按钮重试',async({page})=>{
 const state=await setup(page);let posts=0
 await page.route('**/api/operations/visits/1/commands',route=>{posts++;return route.abort('connectionreset')})
 await preview(page);await page.getByRole('button',{name:'确认进港',exact:true}).click();await expect(page.getByRole('button',{name:'只读核对结果'})).toBeVisible()
 state.details.get('1')!.snapshot='changed-by-another-user';state.details.get('1')!.visit.taskCode='BERTHING'
 await page.getByRole('button',{name:'只读核对结果'}).click();await expect(page.locator('.op-heading')).toContainText('办理依据已变化');await expect(page.getByRole('button',{name:'用原请求重试'})).toHaveCount(0);await expect(page.locator('#op-action-title')).toHaveText('靠泊登记');expect(posts).toBe(1)
})
test('只读事实就地展开，暂停或终止历史仍有入口且无新登记',async({page})=>{
 const state=await setup(page,'REVIEWER');const d=state.details.get('1')!;d.visit.taskCode='CLOSED';d.visit.appointmentStatusCode='CANCELLED';d.events=[{eventId:'71',eventTypeCode:'ANCHORAGE_ENTER',eventTime:time,queueEntryId:'7',executedRevisionId:null,recordedByName:'测试记录员',remark:'核对锚地记录'}];d.timeline.push({key:'event71',kind:'ANCHORAGE_ENTER',time,label:'实际入锚',eventId:'71',queueEntryId:'7',revisionId:null,actorName:'测试记录员'})
 await page.getByRole('button',{name:'刷新',exact:true}).click();await expect(page.locator('#op-action-title')).toHaveText('预约已撤销');await expect(page.locator('.op-entry')).toHaveCount(0)
 await page.getByRole('button',{name:'完整时间线',exact:true}).click();await page.getByRole('button',{name:'查看事实',exact:true}).click();await expect(page.locator('.op-fact-meta')).toContainText('核对锚地记录');await expect(page).toHaveURL(/#events$/);await expect(page.locator('.op-full-timeline li[data-event]')).toHaveCount(1)
})

for(const scenario of ['关键词与编辑','状态与历史','分页与离页'] as const)test(`取消条件查询不冒用旧结果：${scenario}`,async({page})=>{
 await setup(page);let release:()=>void=()=>{};const gate=new Promise<void>(r=>release=r);let received=false,delay=true
 await page.route('**/api/operations/visits?*',async route=>{
  const query=new URL(route.request().url()).searchParams
  const changed=scenario==='关键词与编辑'?query.get('keyword')==='远洋2':scenario==='状态与历史'?query.get('task')==='BERTHING':query.get('page')==='2'
  if(changed&&delay){received=true;await gate;await route.fulfill({json:{page:scenario==='分页与离页'?2:1,pageSize:20,totalCount:scenario==='分页与离页'?21:1,items:[visit(scenario==='分页与离页'?'21':'2','BERTHING')]}}).catch(()=>{});return}
  return route.fallback()
 })
 if(scenario==='关键词与编辑'){await page.getByRole('searchbox',{name:'查找作业到访'}).fill('远洋2');await page.locator('.op-search').getByRole('button',{name:'查询'}).click()}
 else if(scenario==='状态与历史')await page.getByRole('button',{name:'待靠泊',exact:true}).click()
 else await page.getByRole('button',{name:'下一页作业到访'}).click()
 await expect.poll(()=>received).toBe(true)
 if(scenario==='关键词与编辑')await page.locator('#op-time').fill('2026-11-29T09:00:00')
 else if(scenario==='状态与历史')await page.getByRole('button',{name:'完整时间线',exact:true}).click()
 else await page.getByRole('navigation',{name:'业务导航'}).getByRole('button',{name:'总览',exact:true}).click()
 await expect(page.locator('.op-task')).toHaveCount(0)
 await expect(page.locator('.op-docket>header')).toContainText('— 艘次')
 await expect(page.locator('.op-identity h2')).toHaveText('远洋1号')
 release();delay=false
 if(scenario==='关键词与编辑'){await expect(page.getByRole('searchbox',{name:'查找作业到访'})).toHaveValue('远洋2');await expect(page.locator('.op-applied-query')).toContainText('远洋2');await page.getByRole('button',{name:'取消编辑'}).click()}
 else if(scenario==='状态与历史'){await page.getByRole('button',{name:'关闭完整时间线'}).click();await expect(page.getByRole('button',{name:'待靠泊',exact:true})).toHaveAttribute('aria-pressed','true');await page.getByRole('button',{name:'重试清单',exact:true}).click()}
 else await page.getByRole('navigation',{name:'业务导航'}).getByRole('button',{name:'进出港记录',exact:true}).click()
 await expect(page.locator('.op-tasks')).toContainText(scenario==='分页与离页'?'远洋21号':'远洋2号')
 await expect(page.locator('.op-tasks')).not.toContainText('远洋1号')
})


test('每页容量可选择且完整浏览，不把首屏六行当作全部',async({page})=>{
 await setup(page)
 await expect(page.locator('.op-task')).toHaveCount(20)
 await expect(page.locator('.op-range')).toHaveText('1–20')
 await page.getByRole('button',{name:'下一页作业到访'}).click()
 await expect(page.locator('.op-range')).toHaveText('21–21')
 await expect(page.locator('.op-task')).toHaveCount(1)
 await page.getByRole('combobox',{name:'每页船舶数量'}).selectOption('50')
 await expect(page.locator('.op-range')).toHaveText('1–21')
 await expect(page.locator('.op-task')).toHaveCount(21)
 await expect(page.getByRole('button',{name:'下一页作业到访'})).toBeDisabled()
 await page.getByRole('combobox',{name:'每页船舶数量'}).selectOption('10')
 await expect(page.locator('.op-task')).toHaveCount(10)
 await expect(page.locator('.op-range')).toHaveText('1–10')
})

test('离锚是已完成事实，下一步明确登记进港；直进船没有锚泊节点',async({page})=>{
 const state=await setup(page)
 await expect(page.locator('.op-route>div')).toHaveCount(3)
 const d=state.details.get('1')!
 d.events=[{eventId:'101',eventTypeCode:'ANCHORAGE_LEAVE',eventTime:'2026-11-29T07:30:00+08:00',queueEntryId:'7',executedRevisionId:null,recordedByName:'测试记录员',remark:null}]
 await page.getByRole('button',{name:'刷新',exact:true}).click()
 await expect(page.locator('.op-route>div')).toHaveCount(4)
 await expect(page.locator('.op-route>div').first()).toHaveClass('done')
 await expect(page.locator('.op-route>div').first()).toContainText('11-29 07:30')
 await expect(page.locator('.op-route>.current')).toContainText('进港')
 await expect(page.locator('.op-entry label').first()).toContainText('实际进港时间')
 await preview(page)
 await expect(page.getByRole('button',{name:'确认进港',exact:true})).toBeVisible()
 await page.getByRole('button',{name:'返回修改',exact:true}).click()
 expect(state.writes).toHaveLength(0)
})
