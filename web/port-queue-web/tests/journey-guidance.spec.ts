// Task guidance uses real page components; fixed HTTP facts exercise each handoff without business writes.
import {test,expect,type Page} from '@playwright/test'
const base={appointmentId:'41',appointmentNo:'PQ-41',portCallId:'41',callNo:'PC-41',shipId:'1',shipName:'海岚启程',appointmentStatusCode:'APPROVED',requestedArrivalAt:'2026-12-14T13:00:00+08:00',estimatedOperationHours:4,shipTypeItemId:'1',shipTypeName:'集装箱船',lengthM:200,declaredDraftM:8,deadweightT:30000,planStatusCode:'CONFIRMED',berthPlanId:'1',queueEntryId:null,anchorageName:null,manualEstimatedBerthingAt:null,cancelledAt:null,cancelReason:null,submittedAt:'2026-12-13T01:00:00Z',reviewedAt:'2026-12-13T02:00:00Z',reviewerName:'林悦',enteredAt:null,leftAt:null,canRecompile:false}
const revision={revisionId:'1',berthPlanId:'1',appointmentId:'41',shipName:'海岚启程',callNo:'PC-41',berthId:'1',versionNo:1,plannedBerthingAt:'2026-12-14T14:00:00+08:00',plannedUnberthingAt:'2026-12-14T18:00:00+08:00',planStatusCode:'CONFIRMED',isCurrent:true,confirmedAt:'2026-12-13T03:00:00Z',revisedAt:'2026-12-13T03:00:00Z',revisionReason:'作业安排',revisedByName:'周航',confirmedByName:'周航'}
async function setup(page:Page,stage:string,role='DISPATCHER'){
 const events=stage==='berthed'||stage==='completed'?[{eventId:'1',eventTypeCode:'PORT_ENTER',eventTime:'2026-12-14T05:00:00Z',queueEntryId:null,executedRevisionId:null,recordedByName:'许舟'},{eventId:'2',eventTypeCode:'BERTHING',eventTime:'2026-12-14T06:00:00Z',queueEntryId:null,executedRevisionId:'1',recordedByName:'许舟'}]:stage==='entered'?[{eventId:'1',eventTypeCode:'PORT_ENTER',eventTime:'2026-12-14T05:00:00Z',queueEntryId:null,executedRevisionId:null,recordedByName:'许舟'}]:[]
 if(stage==='completed')events.push({eventId:'3',eventTypeCode:'UNBERTHING',eventTime:'2026-12-14T10:00:00Z',queueEntryId:null,executedRevisionId:'1',recordedByName:'许舟'})
 const status=stage==='berthed'?'EXECUTING':stage==='completed'?'COMPLETED':'CONFIRMED'
 const detail={...base,planStatusCode:status,appointmentStatusCode:stage==='completed'?'COMPLETED':'APPROVED',queueEntryId:stage==='anchored'?'5':null,anchorageName:stage==='anchored'?'南锚地':null,enteredAt:stage==='anchored'?'2026-12-14T04:00:00Z':null,versions:[{...revision,planStatusCode:status}],events}
 await page.route('**/api/**',route=>{
  const url=new URL(route.request().url()),path=url.pathname
  if(!path.startsWith('/api/'))return route.fallback()
  if(path==='/api/session')return route.fulfill({json:{user:{userId:'1',username:'pq.dispatcher',displayName:'周航',roleCode:role,roleName:role},csrfToken:'csrf',permissions:{canRegisterAppointment:role==='DISPATCHER',canReviewAppointment:role==='REVIEWER'}}})
  if(path==='/api/berths/schedule')return route.fulfill({json:{observedAt:'2026-12-14T06:30:00Z',from:url.searchParams.get('from'),to:url.searchParams.get('to'),resources:[{berthId:'1',code:'B1',name:'集装箱1号泊位',terminalName:'一区',statusCode:'AVAILABLE',terminalStatusCode:'AVAILABLE',portStatusCode:'ENABLED',lengthM:350,maxDraftM:15,maxDwt:100000,shipTypes:[{itemId:'1',name:'集装箱船'}]}],revisions:[detail.versions[0]],occupancies:[]}})
  if(path==='/api/berths/visits')return route.fulfill({json:{page:1,pageSize:8,totalCount:1,items:[detail]}})
  if(path==='/api/berths/visits/41')return route.fulfill({json:detail})
  return route.fulfill({json:{items:[],totalCount:0}})
 })
 await page.goto('/#plans');await expect(page.locator('.bp-detail .bp-call')).toHaveText('PC-41')
}
for(const [stage,label] of [['anchored','登记离锚'],['confirmed','登记进港'],['entered','登记靠泊'],['berthed','登记离泊'],['completed','查看完成记录']])test(`泊位详情按事实显示下一步：${stage}`,async({page})=>{
 if(stage==='berthed')await page.setViewportSize({width:1366,height:768})
 await setup(page,stage!);const action=page.locator('.bp-next-action')
 const panel=await page.locator('.bp-detail').boundingBox(),button=await action.getByRole('button').boundingBox()
 expect(button!.y+button!.height).toBeLessThanOrEqual(panel!.y+panel!.height)
 await expect(action).toContainText(label!);await action.getByRole('button',{name:label!,exact:true}).click()
 await expect(page).toHaveURL(stage==='anchored'?/#queue$/:/#events$/)
})
test('审核员看交接记录但不能获得离泊办理按钮',async({page})=>{
 await setup(page,'berthed','REVIEWER')
 await expect(page.locator('.bp-next-action')).toContainText('查看在泊记录')
 await expect(page.getByRole('button',{name:'登记离泊',exact:true})).toHaveCount(0)
})

for(const status of ['APPROVED','CANCELLED','PENDING'])test(`仍在锚的办理方向符合预约资格：${status}`,async({page})=>{
 const visit={...base,appointmentStatusCode:status,taskCode:'ANCHORAGE_LEAVE',planStatusCode:status==='PENDING'?'DRAFT':null,
  currentRevisionId:null,executedRevisionId:null,berthId:null,berthName:null,plannedBerthingAt:null,plannedUnberthingAt:null,
  portEnteredAt:null,berthedAt:null,unberthedAt:null,queueEntryId:'5',anchorageName:'南锚地'}
 await page.route('**/api/**',route=>{
  const path=new URL(route.request().url()).pathname
  if(!path.startsWith('/api/'))return route.fallback()
  if(path==='/api/session')return route.fulfill({json:{user:{userId:'1',username:'pq.recorder',displayName:'许舟',roleCode:'RECORDER',roleName:'记录员'},csrfToken:'csrf',permissions:{canRegisterAppointment:false,canReviewAppointment:false}}})
  if(path==='/api/operations/visits')return route.fulfill({json:{page:1,pageSize:20,totalCount:1,items:[visit]}})
  if(path==='/api/operations/visits/41')return route.fulfill({json:{visit,snapshot:'snapshot',latestRevisionId:null,events:[],timeline:[],corrections:[],impactedPlans:[]}})
  if(path==='/api/operations/resources')return route.fulfill({json:[]})
  return route.fulfill({json:{items:[],totalCount:0}})
 })
 await page.goto('/#events');await expect(page.locator('.op-selected')).toContainText('PC-41')
 await expect(page.getByRole('button',{name:'前往离锚登记',exact:false})).toBeVisible()
 await expect(page.locator('.op-blocked').getByRole('button',{name:'查看泊位安排',exact:false})).toHaveCount(status==='APPROVED'?1:0)
 await expect(page.locator('.op-blocked')).toContainText(status==='APPROVED'?'可在锚地等候时先安排泊位':status==='CANCELLED'?'预约已撤销':'申请尚未获批')
})
