// 检查自动找空档在不同资源和时段下的推荐，不替代数据库的最终确认。
import { expect, test } from '@playwright/test'
import { arrangementIssue, findBerthWindow } from '../src/utils/berthPlanning'
import type { BerthSchedule, BerthVisitDetail } from '../src/types/berth'

const t = (hours: number) => new Date( Date.UTC(2032, 11, 12) + hours * 3600000 ).toISOString()
const visit = { appointmentId:'141', requestedArrivalAt:t(48.2), estimatedOperationHours:2, shipTypeItemId:'1' } as BerthVisitDetail
const schedule = {
  observedAt:t(1), from:t(48), to:t(96), revisions:[],
  resources:['2','1'].map(berthId=>({berthId,statusCode:'AVAILABLE',terminalStatusCode:'AVAILABLE',portStatusCode:'ENABLED',shipTypes:[{itemId:'1'}],maxDwt:null})),
  occupancies:[{berthId:'2',appointmentId:'134',shipName:'远海天际',actualBerthingAt:t(0),actualUnberthingAt:null}],
} as unknown as BerthSchedule

test('未离泊只锁住实际区间，不禁止两天后排计划',()=>{
  const proposal={berthId:'2',plannedBerthingAt:t(49),plannedUnberthingAt:t(51)}
  expect(arrangementIssue(schedule,visit,proposal)).toBe('')
  expect(arrangementIssue(schedule,visit,{...proposal,plannedBerthingAt:t(0.5)})).toContain('远海天际')
})
test('跨日全港推荐：保留三小时作业时长，同刻优先空泊位，不能早于申请和输入',()=>{
  const found=findBerthWindow(schedule,visit,Date.parse(t(50.1)),3*3600000)
  expect(found).toEqual({berthId:'1',plannedBerthingAt:t(50.25),plannedUnberthingAt:t(53.25)})
  expect(findBerthWindow(schedule,visit)?.plannedBerthingAt).toBe(t(48.25))
  expect(findBerthWindow({...schedule,to:t(49)},visit)).toBeUndefined()
})
