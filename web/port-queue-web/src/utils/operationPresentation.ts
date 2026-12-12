// 把现场事件和下一项任务转换为一致的中文名称与时间显示。
import type {OperationEventType,OperationTask} from '../types/operations'
export const operationTaskLabel=(code:OperationTask)=>({ANCHORAGE_LEAVE:'待离锚',PORT_ENTER:'待进港',BERTHING:'待靠泊',UNBERTHING:'在泊',COMPLETED:'已完成',NEEDS_PLAN:'待确认计划',CLOSED:'暂停或终止'}[code])
export const operationEventLabel=(code:OperationEventType)=>({ANCHORAGE_ENTER:'实际入锚',ANCHORAGE_LEAVE:'实际离锚',PORT_ENTER:'实际进港',BERTHING:'实际靠泊',UNBERTHING:'实际离泊'}[code])
export function operationLocal(value:string|number){return new Date((typeof value==='number'?value:Date.parse(value))+8*3600000).toISOString().slice(0,19)}
export function operationInputIso(value:string){return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)?`${value.length===16?value+':00':value}+08:00`:''}
export function operationTime(value:string|null|undefined){return value?operationLocal(value).replace('T',' '):'未登记'}
