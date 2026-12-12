// 限定统计工作区的浏览器回归，检查图表与样本联动。
import {defineConfig} from '@playwright/test'
// 固定API隔离验收，不抢占用户5173/5180，也不连接开发库。
export default defineConfig({testDir:'./tests',testMatch:'statistics-ui.spec.ts',workers:1,timeout:30000,outputDir:'../../artifacts/stage7/frontend-tests',reporter:[['list']],use:{baseURL:'http://127.0.0.1:5377',channel:'msedge',headless:true,viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',screenshot:'only-on-failure'},webServer:{command:'"C:/Program Files/nodejs/node.exe" node_modules/vite/bin/vite.js --port 5377',url:'http://127.0.0.1:5377',reuseExistingServer:false}})
