// 查询和导出共用完整条件；错误响应必须先检查，不能让浏览器静默下载错误页。
import type {StatisticsQuery,StatisticsReport,StatisticsKind,StatisticsDrill} from '../types/statistics'
type Json = Record<string,unknown>
const object=(v:unknown):v is Json=>!!v&&typeof v==='object'&&!Array.isArray(v)
const text=(v:unknown)=>typeof v==='string'
const id=(v:unknown)=>typeof v==='string'&&/^[1-9]\d*$/.test(v)
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))
const time=(v:unknown)=>typeof v==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v))
const number=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)
const count=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0
const nullable=(check:(v:unknown)=>boolean,v:unknown)=>v===null||check(v)
const fields=(v:Json,keys:string[],check:(v:unknown)=>boolean)=>keys.every(k=>check(v[k]))
const array=(v:unknown,check:(v:unknown)=>boolean)=>Array.isArray(v)&&v.every(check)
function sample(v:unknown){return object(v)&&fields(v,['sampleKey','callNo','shipName','appointmentStatusCode'],text)&&fields(v,['appointmentId','portCallId','shipId'],id)&&fields(v,['berthId','queueEntryId','executedRevisionId'],x=>nullable(id,x))&&fields(v,['berthName','anchorageName'],x=>nullable(text,x))&&time(v.startedAt)&&nullable(time,v.endedAt)&&number(v.minutes)&&nullable(count,v.versionNo)&&date(v.groupDate)}
function valid(v:unknown):v is StatisticsReport {
  return object(v)&&date(v.from)&&date(v.to)&&time(v.asOf)&&text(v.snapshot)&&!!v.snapshot&&object(v.summary)
    &&fields(v.summary,['averageStayMinutes','averageVisitMinutes','occupancyPercent','onTimePercent','averageDeviationMinutes'],x=>nullable(number,x))
    &&fields(v.summary,['currentAnchorageCount','berthedCalls','onTimeCalls'],count)
    &&array(v.ships,x=>object(x)&&id(x.shipId)&&text(x.shipName))&&array(v.berths,x=>object(x)&&id(x.berthId)&&fields(x,['berthName','statusCode'],text))
    &&fields(v,['completedStays','completedVisits','currentStays','occupancies','deviations'],x=>array(x,sample))
    &&fields(v,['dailyStays','dailyVisits'],x=>array(x,d=>object(d)&&date(d.date)&&count(d.sampleCount)&&nullable(number,d.averageMinutes)))
    &&array(v.berthUsage,x=>object(x)&&id(x.berthId)&&fields(x,['berthName','statusCode'],text)&&number(x.occupiedMinutes)&&nullable(number,x.occupancyPercent)&&fields(x,['observedSeconds','callCount'],count))
}
export class StatisticsError extends Error {constructor(message:string,readonly status=0){super(message)}}
async function fail(response:Response):Promise<never>{
  const data:unknown=await response.json().catch(()=>null),p=object(data)?data:{}
  const message=response.status===401?'登录已失效，请在账号区重新登录。':response.status===403?'当前账号没有查看统计的权限。':response.status===409?'统计事实或观察时刻已变化，请刷新统计后重新导出。':object(p.errors)?Object.values(p.errors).flat().join(' '):typeof p.title==='string'?p.title:'统计暂时无法读取，请重试。'
  throw new StatisticsError(message,response.status)
}
const parameters=(q:StatisticsQuery)=>new URLSearchParams({from:q.from,to:q.to,shipId:q.shipId,berthId:q.berthId,status:q.status})
export async function fetchStatistics(query:StatisticsQuery,signal:AbortSignal):Promise<StatisticsReport>{
  const response=await fetch(`/api/statistics?${parameters(query)}`,{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])})
  if(!response.ok)await fail(response)
  const value:unknown=await response.json().catch(()=>null);if(!valid(value)||value.from!==query.from||value.to!==query.to)throw new StatisticsError('统计响应格式或日期范围异常，请重新读取。')
  return value
}
export async function exportStatistics(query:StatisticsQuery,report:StatisticsReport,kind:StatisticsKind,drill:StatisticsDrill|null,signal:AbortSignal){
  const q=parameters(query);q.set('asOf',report.asOf);q.set('snapshot',report.snapshot);q.set('kind',kind)
  if(drill){q.set('drill',drill.type);q.set('value',drill.value)}
  const response=await fetch(`/api/statistics/export?${q}`,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])})
  if(!response.ok)await fail(response)
  if(!response.headers.get('content-type')?.includes('text/csv'))throw new StatisticsError('导出格式异常，请刷新后重试。')
  const blob=await response.blob(),disposition=response.headers.get('content-disposition')??''
  const encoded=/filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1],plain=/filename="?([^";]+)"?/i.exec(disposition)?.[1]
  let filename=plain??`港口统计-${kind}-${query.from}-${query.to}.csv`
  if(encoded){try{filename=decodeURIComponent(encoded)}catch{/* 无效文件名仍保留安全的默认名称。 */}}
  return {blob,filename:filename.replace(/[\\/:*?"<>|\r\n]/g,'_')}
}
