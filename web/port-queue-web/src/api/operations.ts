// 事实时间以明确的上海时区传输，ID全程保持字符串，不经过Number转换。
import type { OperationCommand, OperationReceipt, OperationResource, OperationVisit, OperationVisitDetail, OperationVisitPage } from '../types/operations'
type Json = Record<string,unknown>
const object = (v:unknown):v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const id = (v:unknown) => typeof v === 'string' && /^[1-9]\d*$/.test(v)
const text = (v:unknown) => typeof v === 'string'
const time = (v:unknown) => typeof v === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v))
const nullable = (check:(v:unknown)=>boolean,v:unknown) => v === null || check(v)
const fields = (v:Json,keys:string[],check:(v:unknown)=>boolean) => keys.every(k=>check(v[k]))
const events = ['ANCHORAGE_ENTER','ANCHORAGE_LEAVE','PORT_ENTER','BERTHING','UNBERTHING']
const taskCodes = [...events.filter(c=>c!=='ANCHORAGE_ENTER'),'COMPLETED','NEEDS_PLAN','CLOSED']
function visit(v:unknown):v is OperationVisit {
  return object(v) && fields(v,['appointmentId','portCallId','shipId'],id) && fields(v,['appointmentNo','callNo','shipName','appointmentStatusCode'],text)
    && taskCodes.includes(String(v.taskCode)) && time(v.requestedArrivalAt)
    && fields(v,['planStatusCode','berthName','anchorageName'],x=>nullable(text,x))
    && fields(v,['berthPlanId','currentRevisionId','executedRevisionId','berthId','queueEntryId'],x=>nullable(id,x))
    && fields(v,['plannedBerthingAt','plannedUnberthingAt','portEnteredAt','berthedAt','unberthedAt'],x=>nullable(time,x))
}
function array(v:unknown,check:(v:unknown)=>boolean) {return Array.isArray(v)&&v.every(check)}
function event(v:unknown) {return object(v)&&id(v.eventId)&&events.includes(String(v.eventTypeCode))&&time(v.eventTime)&&fields(v,['queueEntryId','executedRevisionId'],x=>nullable(id,x))&&fields(v,['recordedByName','remark'],x=>nullable(text,x))}
function detail(v:unknown):v is OperationVisitDetail {
  return object(v)&&visit(v.visit)&&text(v.snapshot)&&!!v.snapshot&&nullable(id,v.latestRevisionId)&&array(v.events,event)
    &&array(v.timeline,x=>object(x)&&fields(x,['key','kind','label'],text)&&time(x.time)&&fields(x,['eventId','queueEntryId','revisionId'],n=>nullable(id,n))&&nullable(text,x.actorName))
    &&array(v.corrections,x=>object(x)&&fields(x,['auditId','eventId'],id)&&events.includes(String(x.eventTypeCode))&&fields(x,['beforeTime','afterTime','correctedAt'],time)&&fields(x,['reason','actorName'],text))
    &&array(v.impactedPlans,x=>object(x)&&id(x.appointmentId)&&fields(x,['shipName','berthName'],text)&&fields(x,['plannedBerthingAt','plannedUnberthingAt'],time))
}
function receipt(v:unknown):v is OperationReceipt {return object(v)&&fields(v,['appointmentId','eventId'],id)&&events.includes(String(v.eventTypeCode))&&time(v.eventTime)&&['PORT_ENTER','BERTHING','UNBERTHING','CORRECT_TIME'].includes(String(v.action))&&typeof v.replayed==='boolean'}
export class OperationError extends Error {constructor(message:string,readonly status=0,readonly uncertain=false,readonly code=''){super(message)}}
async function responseData(response:Response,write=false):Promise<unknown> {
  const data:unknown=await response.json().catch(()=>null)
  if(!response.ok){const p=object(data)?data:{};throw new OperationError(response.status===401?'登录已失效，请重新登录。':response.status===403?'当前账号没有办理权限。':object(p.errors)?Object.values(p.errors).flat().join(' '):typeof p.title==='string'?p.title:'暂时无法读取作业记录，请重试。',response.status,write&&response.status>=500,typeof p.code==='string'?p.code:'')}
  return data
}
async function read(path:string,signal:AbortSignal) {return responseData(await fetch(`/api/operations/${path}`,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])}))}
export async function fetchOperationVisits(keyword:string,task:string,page:number,pageSize:number,signal:AbortSignal):Promise<OperationVisitPage> {
  const value=await read(`visits?${new URLSearchParams({keyword,task,page:String(page),pageSize:String(pageSize)})}`,signal)
  if(!object(value)||!Number.isInteger(value.page)||!Number.isInteger(value.pageSize)||typeof value.totalCount!=='number'||!Number.isSafeInteger(value.totalCount)||value.totalCount<0||!array(value.items,visit))throw new OperationError('到访清单格式异常，请重试。')
  return value as unknown as OperationVisitPage
}
export async function fetchOperationDetail(id:string,signal:AbortSignal):Promise<OperationVisitDetail> {
  const value=await read(`visits/${encodeURIComponent(id)}`,signal);if(!detail(value))throw new OperationError('到访详情格式异常，请重试。');return value
}
export async function fetchOperationResources(signal:AbortSignal):Promise<OperationResource[]> {
  const value=await read('resources',signal)
  if(!array(value,x=>object(x)&&id(x.berthId)&&fields(x,['berthName','statusCode'],text)&&nullable(id,x.appointmentId)&&nullable(text,x.shipName)&&fields(x,['berthedAt','plannedUnberthingAt'],v=>nullable(time,v))))throw new OperationError('泊位占用格式异常，请重试。')
  return value as OperationResource[]
}
export async function writeOperation(id:string,body:OperationCommand,csrfToken:string):Promise<OperationReceipt> {
  try{const value=await responseData(await fetch(`/api/operations/visits/${encodeURIComponent(id)}/commands`,{method:'POST',credentials:'same-origin',signal:AbortSignal.timeout(25000),headers:{'Content-Type':'application/json','X-CSRF-TOKEN':csrfToken},body:JSON.stringify(body)}),true)
    if(!receipt(value))throw new OperationError('保存结果格式异常，请核对原请求。',0,true);return value
  }catch(error){if(error instanceof OperationError)throw error;throw new OperationError('连接中断，保存结果待核对。请勿重复提交。',0,true)}
}
export async function checkOperationRequest(key:string):Promise<OperationReceipt|null> {
  const response=await fetch(`/api/operations/requests/${encodeURIComponent(key)}`,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000)})
  if(response.status===404)return null
  const value=await responseData(response);if(!receipt(value))throw new OperationError('回执格式异常，请重新核对。');return value
}
