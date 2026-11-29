// 状态来自计划；候选来自版本是否确认。实际事件不按计划时钟推算。
import type { BerthRevision } from '../types/berth'
export const planLabel = (status: string | null) => ({ DRAFT:'草稿', CONFIRMED:'已确认', EXECUTING:'执行中', COMPLETED:'已完成', CANCELLED:'已取消' }[status ?? ''] ?? '待安排')
export const revisionLabel = (revision: BerthRevision) => !revision.confirmedAt && revision.planStatusCode !== 'DRAFT' ? '调整待确认' : planLabel(revision.planStatusCode)
export const berthTime = (value: string) => new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value))
export const localMinute = (value: string) => new Date(Date.parse(value) + 8 * 3600_000).toISOString().slice(0,16)
export const berthDay = (value:string) => localMinute(value).slice(5,10).replace('-','/')
export const berthRange = (from:string,to:string) => berthDay(from) === berthDay(to) ? `${berthTime(from)}—${berthTime(to)}` : `${berthDay(from)} ${berthTime(from)}—${berthDay(to)} ${berthTime(to)}`

// 时钟只产生查询提示，不改写数据库状态。候选版本没有执行资格，不据其时间判断实际延误。
export function planTimingNotice(revision: BerthRevision | undefined, now: number): string {
  if (!revision || !revision.isCurrent) return ''
  const start = Date.parse(revision.plannedBerthingAt), end = Date.parse(revision.plannedUnberthingAt)
  if (revision.planStatusCode === 'CONFIRMED') {
    if (now >= end) return '计划窗口已过，尚无靠泊记录'
    if (now >= start) return '已到计划靠泊时间，尚无靠泊记录'
  }
  if (revision.planStatusCode === 'EXECUTING' && now >= end) return '已过计划离泊时间，尚无离泊记录'
  if (revision.planStatusCode === 'DRAFT' && now >= start) return '已到计划时刻，尚未确认'
  return ''
}
