// 限定正式资料维护页的浏览器回归范围和运行环境。
import { defineConfig } from '@playwright/test'
export default defineConfig({ testDir: './tests', testMatch: 'reference-data.spec.ts', workers: 1, fullyParallel: false, timeout: 30_000,
  outputDir: '../../artifacts/stage7d/playwright', reporter: [['list'], ['json', { outputFile: '../../artifacts/stage7d/frontend-results.json' }]],
  use: { baseURL: 'http://127.0.0.1:5387', channel: 'msedge', headless: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, screenshot: 'only-on-failure' } })
