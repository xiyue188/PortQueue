// 桌面时间轴验收：标签可读但时长不放大；经过计划时刻不伪造实际状态。
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { loginAnchorage } from './anchorage-support'
import { planTimingNotice } from '../src/utils/berthPresentation'
import type { BerthRevision } from '../src/types/berth'

test('计划时刻提示与数据库业务状态分开',()=>{
  const revision={isCurrent:true,planStatusCode:'CONFIRMED',plannedBerthingAt:'2026-11-29T08:00:00Z',plannedUnberthingAt:'2026-11-29T10:00:00Z'} as BerthRevision
  expect(planTimingNotice(revision,Date.parse('2026-11-29T09:00:00Z'))).toContain('尚无靠泊记录')
  expect(planTimingNotice(revision,Date.parse('2026-11-29T11:00:00Z'))).toContain('窗口已过')
  expect(revision.planStatusCode).toBe('CONFIRMED')
  expect(planTimingNotice({...revision,planStatusCode:'EXECUTING'},Date.parse('2026-11-29T11:00:00Z'))).toContain('尚无离泊记录')
  expect(planTimingNotice({...revision,planStatusCode:'COMPLETED'},Date.parse('2026-11-29T11:00:00Z'))).toBe('')
  expect(planTimingNotice({...revision,isCurrent:false},Date.parse('2026-11-29T11:00:00Z'))).toBe('')
})

test('桌面短时间条完整标签、准确比例、选择与滚动',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
  await loginAnchorage(page,'pq.dispatcher');await page.goto('/#plans')
  await expect(page.locator('.bp-plan-bar.compact').first()).toBeVisible()
  await mkdir('../../artifacts/stage5-time',{recursive:true})
  for(const [width,height] of [[1366,768],[1440,900],[1920,1080]]){
    await page.setViewportSize({width:width!,height:height!})
    const short=page.locator('.bp-plan-bar.compact').first()
    await short.scrollIntoViewIfNeeded()
    const label=short.locator('.bp-plan-caption')
    expect(await label.evaluate(el=>Array.from(el.children).every(c=>c.scrollWidth<=c.clientWidth+1))).toBeTruthy()
    const strip=await short.boundingBox(),text=await label.boundingBox()
    expect(text!.width).toBeGreaterThan(strip!.width)
    await label.click()
    const name=await label.locator('strong').innerText()
    await expect(page.locator('.bp-identity h2')).toContainText(name.replace('⠿','').trim())
    await page.screenshot({path:`../../artifacts/stage5-time/short-label-${width}.png`})
  }
  const short=page.locator('.bp-plan-bar.compact').first()
  const before=await short.evaluate(el=>({left:parseFloat((el as HTMLElement).style.left),width:el.getBoundingClientRect().width}))
  await page.locator('.bp-axis-scroll').evaluate((el,left)=>{el.scrollLeft=left},before.left+before.width/2)
  await expect.poll(async()=>{
    const label=await short.locator('.bp-plan-caption').boundingBox(),host=await page.locator('.bp-axis-scroll').boundingBox()
    return label!.x>=host!.x+140
  }).toBeTruthy()
  expect(errors).toEqual([])
})

test('时钟经过窗口仅显示待登记，轮询在办理时暂停',async({page})=>{
  await page.clock.install()
  await loginAnchorage(page,'pq.dispatcher');await page.goto('/#plans')
  const confirmed=page.locator('.bp-plan-bar[data-status="CONFIRMED"]:not(.candidate)').first()
  await expect(confirmed).toBeVisible();await confirmed.scrollIntoViewIfNeeded();await confirmed.locator('.bp-plan-caption').click()
  await expect(page.locator('.bp-state')).toHaveText('已确认')
  let reads=0
  page.on('request',r=>{if(new URL(r.url()).pathname==='/api/berths/schedule')reads++})
  await page.clock.fastForward(30_000)
  await expect.poll(()=>reads).toBe(1)
  await expect(page.locator('.bp-chart-host')).toHaveAttribute('aria-busy','false')
  await page.getByRole('button',{name:'调整安排',exact:true}).click()
  await expect(page.locator('.bp-operation[open]')).toBeVisible()
  const before=reads
  await page.clock.fastForward(60_000)
  expect(reads).toBe(before)
  await page.locator('.bp-operation[open]').getByRole('button',{name:'返回',exact:true}).click()
  await page.clock.fastForward(48*3600_000)
  await expect(page.locator('.bp-timing-note')).toContainText('计划窗口已过，尚无靠泊记录')
  await expect(page.locator('.bp-state')).toHaveText('已确认')
  await page.screenshot({path:'../../artifacts/stage5-time/elapsed-plan.png'})
})
