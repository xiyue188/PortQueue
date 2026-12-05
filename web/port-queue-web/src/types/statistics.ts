// 统计值均由SQL返回。标识保持十进制字符串，时间明确携带时区。
export interface StatisticsQuery { from:string; to:string; shipId:string; berthId:string; status:string }
export type StatisticsKind = 'stay'|'visit'|'current'|'occupancy'|'deviation'
export type StatisticsDrill = {type:'date'|'berth'|'bin'|'sample';value:string}
export interface StatisticsSample {
  sampleKey:string; appointmentId:string; portCallId:string; callNo:string; shipId:string; shipName:string
  appointmentStatusCode:string; berthId:string|null; berthName:string|null; queueEntryId:string|null; anchorageName:string|null
  startedAt:string; endedAt:string|null; minutes:number; executedRevisionId:string|null; versionNo:number|null; groupDate:string
}
export interface StatisticsDay {date:string;sampleCount:number;averageMinutes:number|null}
export interface StatisticsBerthUsage {berthId:string;berthName:string;statusCode:string;occupiedMinutes:number;occupancyPercent:number|null;observedSeconds:number;callCount:number}
export interface StatisticsReport {
  from:string;to:string;asOf:string;snapshot:string
  ships:{shipId:string;shipName:string}[];berths:{berthId:string;berthName:string;statusCode:string}[]
  summary:{averageStayMinutes:number|null;averageVisitMinutes:number|null;currentAnchorageCount:number;occupancyPercent:number|null;berthedCalls:number;onTimeCalls:number;onTimePercent:number|null;averageDeviationMinutes:number|null}
  dailyStays:StatisticsDay[];dailyVisits:StatisticsDay[]
  completedStays:StatisticsSample[];completedVisits:StatisticsSample[];currentStays:StatisticsSample[];occupancies:StatisticsSample[];deviations:StatisticsSample[]
  berthUsage:StatisticsBerthUsage[]
}
// 与后端导出分组一致；这里仅将既有偏差样本投影到图形分类，不计算业务指标。
export const statisticsBins = [
  {key:'early',label:'提前超过30分钟',color:'#174c9a',contains:(n:number)=>n< -30},
  {key:'ontime',label:'提前30分钟内或按时',color:'#0872dc',contains:(n:number)=>n>=-30&&n<=0},
  {key:'slight',label:'延后30分钟内',color:'#38a8ee',contains:(n:number)=>n>0&&n<=30},
  {key:'late',label:'延后30–60分钟',color:'#4386c3',contains:(n:number)=>n>30&&n<=60},
  {key:'long',label:'延后超过60分钟',color:'#6dabe2',contains:(n:number)=>n>60},
]
