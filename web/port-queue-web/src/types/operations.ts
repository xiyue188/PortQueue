// 统一现场待办、事件与执行计划的数据形状，让实际时间与计划时间保持独立。
export type OperationTask = 'ANCHORAGE_LEAVE' | 'PORT_ENTER' | 'BERTHING' | 'UNBERTHING' | 'COMPLETED' | 'NEEDS_PLAN' | 'CLOSED'
export type OperationEventType = 'ANCHORAGE_ENTER' | 'ANCHORAGE_LEAVE' | 'PORT_ENTER' | 'BERTHING' | 'UNBERTHING'
export interface OperationVisit {
  appointmentId:string; appointmentNo:string; portCallId:string; callNo:string; shipId:string; shipName:string
  appointmentStatusCode:string; taskCode:OperationTask; requestedArrivalAt:string; planStatusCode:string|null
  berthPlanId:string|null; currentRevisionId:string|null; executedRevisionId:string|null; berthId:string|null; berthName:string|null
  plannedBerthingAt:string|null; plannedUnberthingAt:string|null; portEnteredAt:string|null; berthedAt:string|null; unberthedAt:string|null
  queueEntryId:string|null; anchorageName:string|null
}
export interface OperationVisitPage {page:number; pageSize:number; totalCount:number; items:OperationVisit[]}
export interface OperationEvent {eventId:string; eventTypeCode:OperationEventType; eventTime:string; queueEntryId:string|null; executedRevisionId:string|null; recordedByName:string|null; remark:string|null}
export interface OperationTimelineItem {key:string; kind:string; time:string; label:string; eventId:string|null; queueEntryId:string|null; revisionId:string|null; actorName:string|null}
export interface OperationCorrection {auditId:string; eventId:string; eventTypeCode:OperationEventType; beforeTime:string; afterTime:string; reason:string; actorName:string; correctedAt:string}
export interface OperationImpactedPlan {appointmentId:string; shipName:string; berthName:string; plannedBerthingAt:string; plannedUnberthingAt:string}
export interface OperationVisitDetail {visit:OperationVisit; snapshot:string; latestRevisionId:string|null; events:OperationEvent[]; timeline:OperationTimelineItem[]; corrections:OperationCorrection[]; impactedPlans:OperationImpactedPlan[]}
export interface OperationResource {berthId:string; berthName:string; statusCode:string; appointmentId:string|null; shipName:string|null; berthedAt:string|null; plannedUnberthingAt:string|null}
export interface OperationCommand {requestKey:string; expectedSnapshot:string; action:'PORT_ENTER'|'BERTHING'|'UNBERTHING'|'CORRECT_TIME'; eventTime:string; reason:string; eventId?:string; executedRevisionId?:string}
export interface OperationReceipt {appointmentId:string; eventId:string; eventTypeCode:OperationEventType; eventTime:string; action:string; replayed:boolean}
