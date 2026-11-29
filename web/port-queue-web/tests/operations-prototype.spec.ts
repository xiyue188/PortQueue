// 只打开独立文件、操作内存场景；不会向真实数据库发送业务写请求。
import { test, expect } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
const url=pathToFileURL(resolve('../../docs/design/operations-prototype/index.html')).href
test.beforeEach(async({page})=>{await page.goto(url)})

test('桌面一屏、素材加载及实际事实可读',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
  await mkdir('../../artifacts/stage6a',{recursive:true})
  for(const [width,height] of [[1366,768],[1440,900],[1920,1080]]){
    await page.setViewportSize({width:width!,height:height!})
    await expect(page.locator('#ship')).toHaveText('海岚晨星')
    expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(1)
    const last=await page.locator('.facts footer').boundingBox()
    expect(last!.y+last!.height).toBeLessThan(height!-24)
    expect(await page.locator('#timeline').evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1)
    await page.screenshot({path:`../../artifacts/stage6a/operations-${width}.png`})
  }
  const loaded=await page.locator('.hero-photo').evaluate(async el=>{const url=getComputedStyle(el).backgroundImage.match(/url\("?([^"\)]+)/)?.[1];const image=new Image();image.src=url!;await image.decode();return image.naturalWidth>0})
  expect(loaded).toBeTruthy();expect(errors).toEqual([])
})

test('登记预览取消、倒置与未来时间拒绝，确认后进入下一动作',async({page})=>{
  const requests:string[]=[];page.on('request',r=>{if(r.url().startsWith('http'))requests.push(r.url())})
  await page.locator('[data-filter="berth"]').click()
  await page.locator('#record').click()
  await page.locator('#event-time').fill('2026-11-29T14:00')
  await page.locator('#submit-record').click();await expect(page.locator('#record-error')).toContainText('不能早于')
  await page.locator('#event-time').fill('2026-11-29T17:00')
  await page.locator('#submit-record').click();await expect(page.locator('#record-error')).toContainText('不能晚于')
  await page.locator('#event-time').fill('2026-11-29T15:40')
  await page.locator('#submit-record').click();await expect(page.locator('#record-preview')).toContainText('开始实际占用')
  await page.keyboard.press('Escape');await expect(page.locator('#stage')).toHaveText('待靠泊')
  await page.locator('#record').click();await page.locator('#event-time').fill('2026-11-29T15:40')
  await page.locator('#submit-record').click();await page.locator('#submit-record').click()
  await expect(page.locator('#stage')).toHaveText('在泊作业');await expect(page.locator('#record')).toContainText('登记实际离泊')
  await expect(page.locator('#ship')).toHaveText('海岚晨星')
  await page.locator('#record').click();await page.locator('#submit-record').click();await page.locator('#submit-record').click()
  await expect(page.locator('#stage')).toHaveText('已完成');await expect(page.locator('#record')).toBeHidden()
  await page.locator('#plan-tab').click();await expect(page.locator('#comparison')).toContainText('15:40')
  expect(requests).toEqual([])
})

test('直接进港、先离锚、超时仍在泊、角色与历史回查',async({page})=>{
  await page.getByRole('button',{name:/江澜远航/}).click()
  await expect(page.locator('#anchor-link')).toBeHidden()
  await page.locator('#record').click();await page.locator('#submit-record').click();await page.locator('#submit-record').click()
  await expect(page.locator('#stage')).toHaveText('待靠泊')
  await page.getByRole('button',{name:/临港晓风/}).click()
  await expect(page.locator('#next-title')).toHaveText('先登记实际离锚')
  await page.locator('#record').click();await expect(page.locator('#detail-dialog')).toContainText('实际离锚在锚地工作区办理')
  await page.keyboard.press('Escape');await expect(page.locator('#ship')).toHaveText('临港晓风')
  await page.getByRole('button',{name:/海晏远行/}).click()
  await expect(page.locator('#stage')).toHaveText('在泊作业');await expect(page.locator('#restriction')).toContainText('尚无实际离泊')
  await page.locator('#history').click();await expect(page.locator('#detail-content details')).toHaveCount(5)
  await page.keyboard.press('Escape');await page.locator('#about').click();await page.locator('#role').selectOption('REVIEWER');await page.keyboard.press('Escape')
  await expect(page.locator('#record')).toBeDisabled()
  await page.locator('#next').click();await expect(page.getByRole('button',{name:/东泽嘉禾/})).toBeVisible()
  await page.getByRole('button',{name:/星洲明珠/}).click()
  await expect(page.locator('#next-title')).toHaveText('先确认泊位安排')
  await page.locator('#plan-tab').click();await expect(page.locator('#comparison')).toContainText('未安排')
  await page.locator('#search').fill('不存在');await expect(page.locator('#empty')).toBeVisible()
  await page.locator('#clear-search').click();await expect(page.locator('#total')).toHaveText('6 艘次')
})
