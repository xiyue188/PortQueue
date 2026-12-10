// 浏览器验收使用本机 Edge；先启动后端 5180。截图与 trace 写入忽略目录。
import { defineConfig } from '@playwright/test'
import {readFileSync} from 'node:fs'
const port = process.env.PORTQUEUE_UI_PORT ?? '5173'
const baseURL = `http://127.0.0.1:${port}`
// 真库写验收必须显式指向本批新建QA库及独立端口；开关本身不能证明数据隔离。
const writeSuites = ['anchorage-operations.spec.ts','anchorage-reorder.spec.ts','berth-followup.spec.ts',
  'berth-operations.spec.ts','appointment-lifecycle.spec.ts','appointment-resubmission.spec.ts','full-journey.spec.ts']
if(process.env.PORTQUEUE_UI_WRITES){
  const recordPath=process.env.PORTQUEUE_QA_RUNTIME
  if(!recordPath)throw new Error('写验收需要PORTQUEUE_QA_RUNTIME，禁止向日常服务写测试数据。')
  const qa=JSON.parse(readFileSync(recordPath,'utf8').replace(/^\uFEFF/,''))
  if(qa.purpose!=='final-system-qa'||!/^PortQueueDefense_\d{8}_\d{6}_[a-f0-9]{8}$/.test(qa.database)
    ||String(qa.webPort)!==port||[5173,5180].includes(Number(port))
    ||process.env.PORTQUEUE_API_TARGET!==`http://127.0.0.1:${qa.apiPort}`||[5173,5180].includes(Number(qa.apiPort)))
    throw new Error('写验收配置与独立QA运行记录不符，已阻止执行。')
}

export default defineConfig({
  globalSetup: './tests/qa-write-guard.ts',
  testDir: './tests',
  testIgnore: process.env.PORTQUEUE_UI_WRITES ? [] : writeSuites.map(name=>`**/${name}`),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  outputDir: '../../artifacts/ui-browser-tests',
  reporter: [['list'], ['json', { outputFile: '../../artifacts/ui-browser-results.json' }]],
  use: {
    baseURL,
    channel: 'msedge',
    headless: true,
    viewport: { width: 1440, height: 1024 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `pnpm run dev --port ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
})
