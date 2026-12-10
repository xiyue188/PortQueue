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

test('桌面内嵌时间块、横向缩放和资源一屏展示',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
  await loginAnchorage(page,'pq.dispatcher');await page.goto('/#plans');await page.getByLabel('排期日期',{exact:true}).fill(new Date(Date.now()+8*3600_000).toISOString().slice(0,10));await page.getByRole('button',{name:'48小时',exact:true}).click();await expect(page.locator('.bp-plan-bar').first()).toBeVisible()
  await expect(page.locator('.bp-resource-row')).toHaveCount(3)
  await mkdir('../../artifacts/stage6a-refine',{recursive:true})
  for(const [width,height] of [[1366,768],[1440,900],[1920,1080]]){
    await page.setViewportSize({width:width!,height:height!})
    await expect.poll(()=>page.locator('.bp-axis-scroll').evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(1)
    const bar=page.locator('.bp-plan-bar').first();await bar.scrollIntoViewIfNeeded()
    const outer=await bar.boundingBox(),caption=await bar.locator('.bp-plan-caption').boundingBox()
    expect(caption!.y).toBeGreaterThanOrEqual(outer!.y)
    expect(caption!.y+caption!.height).toBeLessThanOrEqual(outer!.y+outer!.height)
    await expect(page.locator('.bp-plan-bar.compact')).toHaveCount(0)
    await page.screenshot({path:`../../artifacts/stage6a-refine/berth-${width}.png`})
  }
  const bar=page.locator('.bp-plan-bar').first(),label=await bar.getAttribute('aria-label')
  await page.getByLabel('时间轴比例',{exact:true}).selectOption('48')
  const small=await bar.evaluate(el=>parseFloat((el as HTMLElement).style.width))
  await page.locator('.bp-axis-scroll').evaluate(el=>{el.scrollLeft=0})
  await page.getByRole('button',{name:'下一时段',exact:true}).click()
  expect(await page.locator('.bp-axis-scroll').evaluate(el=>el.scrollLeft)).toBeGreaterThan(0)
  await page.getByLabel('时间轴比例',{exact:true}).selectOption('96')
  const big=await bar.evaluate(el=>parseFloat((el as HTMLElement).style.width))
  expect(big/small).toBeCloseTo(2);expect(await bar.getAttribute('aria-label')).toBe(label)
  await page.getByLabel('时间轴比例',{exact:true}).selectOption('0')
  await expect.poll(()=>page.locator('.bp-axis-scroll').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})

test('时钟经过窗口仅显示待登记，轮询在办理时暂停',async({page})=>{
  await page.clock.install()
  await loginAnchorage(page,'pq.dispatcher');await page.goto('/#plans');await page.getByLabel('排期日期',{exact:true}).fill(new Date(Date.now()+8*3600_000).toISOString().slice(0,10));await page.getByRole('button',{name:'48小时',exact:true}).click();await expect(page.locator('.bp-plan-bar').first()).toBeVisible()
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

test('重叠安排可全部翻阅，缩放后拖动仍按15分钟吸附且可取消',async({page})=>{
  await page.setViewportSize({width:1366,height:768})
  await loginAnchorage(page,'pq.dispatcher');await page.goto('/#plans');await page.getByLabel('排期日期',{exact:true}).fill(new Date(Date.now()+8*3600_000).toISOString().slice(0,10));await page.getByRole('button',{name:'48小时',exact:true}).click();await expect(page.locator('.bp-plan-bar').first()).toBeVisible()
  await expect(page.locator('.bp-resource-row')).toHaveCount(3)
  // 每个重叠资源从完整清单逐项定位，集合必须与明细一致。
  const ids=new Set<string>()
  for(const row of await page.locator('.bp-resource-row').all()){
    const chooser=row.getByRole('button',{name:/重叠安排/})
    if(await chooser.count()){
      await chooser.click()
      const revisions=await page.locator('.bp-overlap-options>button').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-revision-id')!))
      await page.getByRole('button',{name:'关闭重叠安排'}).click()
      for(const id of revisions){
        await chooser.click();await page.locator(`.bp-overlap-options>button[data-revision-id="${id}"]`).click()
        await expect(row.locator(`.bp-plan-bar[data-revision-id="${id}"]`)).toBeVisible();ids.add(id)
      }
    }else for(const id of await row.locator('.bp-plan-bar').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-revision-id')!)))ids.add(id)
    expect(await row.evaluate(el=>{const r=el.getBoundingClientRect();return Array.from(el.querySelectorAll('.bp-plan-bar,.bp-occupancy')).every(n=>n.getBoundingClientRect().bottom<=r.bottom+1)})).toBeTruthy()
  }
  await page.getByRole('button',{name:'明细',exact:true}).click()
  const counts=await page.locator('.bp-schedule-list section>button').count()
  expect(counts).toBe(ids.size+await page.locator('.bp-occupancy').count())
  await page.getByRole('button',{name:'时间轴',exact:true}).click()
  const writes:string[]=[];page.on('request',r=>{if(r.method()==='POST')writes.push(r.url())})
  // 跨日条起点在窗口外会被裁到0；选窗口内起点验证像素与分钟换算。
  const revisionId=await page.locator('.bp-plan-bar.movable').evaluateAll(nodes=>nodes.find(n=>parseFloat((n as HTMLElement).style.left)>0)?.getAttribute('data-revision-id'))
  expect(revisionId).toBeTruthy()
  const bar=page.locator(`.bp-plan-bar[data-revision-id="${revisionId}"]`)
  for(const scale of [48,96]){
    await page.getByLabel('时间轴比例',{exact:true}).selectOption(String(scale))
    await bar.scrollIntoViewIfNeeded()
    const host=await page.locator('.bp-axis-scroll').boundingBox(),box=await bar.boundingBox()
    const x=Math.max(host!.x+200,box!.x+35),y=box!.y+23
    const before=await bar.evaluate(el=>parseFloat((el as HTMLElement).style.left))
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+scale/4,y,{steps:4})
    await expect(page.locator('.bp-drop-preview')).toBeVisible()
    const after=await page.locator('.bp-drop-preview').evaluate(el=>parseFloat((el as HTMLElement).style.left))
    // 起始分钟可能非整刻度，最近15分钟吸附的偏差不超过半个刻度。
    expect(Math.abs((after-before)/scale*60-15)).toBeLessThanOrEqual(7.5)
    await page.keyboard.press('Escape');await page.mouse.up()
    await expect(page.locator('.bp-drop-preview')).toHaveCount(0)
    await expect(page.locator('.bp-operation[open]')).toHaveCount(0)
  }
  expect(writes).toEqual([])
})
