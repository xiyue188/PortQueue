// 写操作不自动重试；不确定结果通过同一请求键只读核对。
import type { BerthOperationMode, BerthProposal } from '../utils/berthPlanning'
export interface BerthWriteBody extends Partial<BerthProposal> {
  expectedPlanStatusCode: string | null
  requestKey: string; expectedCurrentRevisionId: string | null; expectedLatestRevisionId: string | null
  reason?: string; revisionId?: string
}
export interface BerthWriteResult {
  appointmentId: string; berthPlanId: string; revisionId: string; currentRevisionId: string
  planStatusCode: string; versionNo: number; replayed: boolean; unchanged: boolean
}
export class BerthWriteError extends Error {
  constructor(message:string,readonly status:number,readonly uncertain:boolean,readonly code='') {super(message)}
}
async function result(response:Response):Promise<BerthWriteResult> {
  const value = await response.json().catch(() => null)
  if (!response.ok) {
    const message = response.status === 401 ? '登录已失效，请重新登录。' : response.status === 403 ? '当前账号没有办理权限。'
      : value?.errors ? Object.values(value.errors).flat().join(' ') : value?.title ?? '暂时无法保存，请核对最新记录。'
    throw new BerthWriteError(message,response.status,response.status >= 500,value?.code ?? '')
  }
  if (!value || !['appointmentId','berthPlanId','revisionId','currentRevisionId'].every(key => typeof value[key] === 'string' && /^[1-9]\d*$/.test(value[key])) || !Number.isInteger(value.versionNo) || !['DRAFT','CONFIRMED','EXECUTING','COMPLETED','CANCELLED'].includes(value.planStatusCode) || typeof value.replayed!=='boolean' || typeof value.unchanged!=='boolean') throw new BerthWriteError('保存结果格式异常，请核对原操作。',0,true)
  return value
}
export async function writeBerth(id:string,mode:BerthOperationMode,body:BerthWriteBody,csrfToken:string):Promise<BerthWriteResult> {
  try { return await result(await fetch(`/api/berths/visits/${encodeURIComponent(id)}/${mode}`,{method:'POST',credentials:'same-origin',signal:AbortSignal.timeout(25_000),headers:{'Content-Type':'application/json','X-CSRF-TOKEN':csrfToken},body:JSON.stringify(body)})) }
  catch (error) {if (error instanceof BerthWriteError) throw error;throw new BerthWriteError('连接中断，保存结果待核对。请勿重复提交。',0,true)}
}
export async function checkBerthRequest(key:string):Promise<BerthWriteResult|null> {
  const response = await fetch(`/api/berths/requests/${encodeURIComponent(key)}`,{credentials:'same-origin',signal:AbortSignal.timeout(15_000)})
  if (response.status === 404) return null
  return result(response)
}
