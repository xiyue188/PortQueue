// 客户端仅提供安排提示；正式确认仍由数据库在事务中重验资源、占用及并发。
import type { BerthResource, BerthSchedule, BerthVisitDetail } from '../types/berth'

export interface BerthProposal { berthId: string; plannedBerthingAt: string; plannedUnberthingAt: string }
export type BerthOperationMode = 'draft' | 'adjustments' | 'confirm' | 'cancel'
export const latestRevision = (visit: BerthVisitDetail) => visit.versions.reduce<BerthVisitDetail['versions'][number] | undefined>((a,b) => !a || b.versionNo > a.versionNo ? b : a,undefined)
export function resourceIssue(resource: BerthResource, visit: BerthVisitDetail): string {
  if (resource.statusCode !== 'AVAILABLE' || resource.terminalStatusCode !== 'AVAILABLE' || resource.portStatusCode !== 'ENABLED') return '该泊位或所属设施未开放'
  if (!resource.shipTypes.some(t => t.itemId === visit.shipTypeItemId)) return '泊位不支持该船型'
  if (visit.lengthM > resource.lengthM) return '船长超过泊位长度'
  if (visit.declaredDraftM > resource.maxDraftM) return '申报吃水超过泊位限制'
  if (resource.maxDwt !== null && (visit.deadweightT === null || visit.deadweightT > resource.maxDwt)) return '船舶载重吨不满足泊位限制'
  return ''
}
export function arrangementIssue(schedule: BerthSchedule, visit: BerthVisitDetail, proposal: BerthProposal): string {
  const resource = schedule.resources.find(r => r.berthId === proposal.berthId)
  if (!resource) return '请选择泊位'
  const issue = resourceIssue(resource,visit)
  if (issue) return issue
  const start = Date.parse(proposal.plannedBerthingAt), end = Date.parse(proposal.plannedUnberthingAt)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return '计划离泊须晚于计划靠泊'
  const overlap = (a:string,b:string|null) => Date.parse(a) < end && (!b || Date.parse(b) > start)
  const actual = schedule.occupancies.find(o => o.berthId === proposal.berthId && o.appointmentId !== visit.appointmentId && overlap(o.actualBerthingAt,o.actualUnberthingAt)
    && (o.actualUnberthingAt || start <= Math.max(Date.now(), Date.parse(schedule.observedAt))))
  if (actual) return `${actual.shipName}${actual.actualUnberthingAt ? '的实际占用与该时段重叠' : '尚未离泊，不能确认该窗口'}`
  const plan = schedule.revisions.find(r => r.berthId === proposal.berthId && r.appointmentId !== visit.appointmentId && r.isCurrent && r.confirmedAt && ['CONFIRMED','EXECUTING'].includes(r.planStatusCode) && overlap(r.plannedBerthingAt,r.plannedUnberthingAt))
  return plan ? `与${plan.shipName}的已确认安排重叠` : ''
}
export function searchStart(visit: BerthVisitDetail, preferred = 0) {
  return Math.ceil(Math.max(Date.now(),Date.parse(visit.requestedArrivalAt),preferred)/900_000)*900_000
}
/** 同刻优先无需交接的泊位；自动建议不挤走已确认排期。 */
export function findBerthWindow(schedule: BerthSchedule, visit: BerthVisitDetail, preferred = 0, duration = visit.estimatedOperationHours*3600_000): BerthProposal | undefined {
  if (!Number.isFinite(duration) || duration <= 0) return
  const earliest = searchStart(visit,Math.max(preferred,Date.parse(schedule.from)))
  const occupied = new Set(schedule.occupancies.filter(o=>!o.actualUnberthingAt && o.appointmentId!==visit.appointmentId).map(o=>o.berthId))
  const resources = [...schedule.resources].sort((a,b)=> Number(occupied.has(a.berthId))-Number(occupied.has(b.berthId)))
  // 先比时间再比泊位，避免某个泊位晚些有空就漏掉其他泊位更早的机会。
  for (let start = earliest; start+duration <= Date.parse(schedule.to); start += 900_000) {
    for (const resource of resources) {
      const proposal = {berthId:resource.berthId,plannedBerthingAt:new Date(start).toISOString(),plannedUnberthingAt:new Date(start+duration).toISOString()}
      if (!arrangementIssue(schedule,visit,proposal)) return proposal
    }
  }
}
