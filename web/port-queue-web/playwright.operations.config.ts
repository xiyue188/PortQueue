// 隔离现场登记的浏览器用例，避免与其他页面共用错误的服务目标。
import {defineConfig} from '@playwright/test'
export default defineConfig({testDir:'./tests',testMatch:'operations-ui.spec.ts',workers:1,timeout:30000,outputDir:'../../artifacts/stage6/frontend-tests',reporter:[['list']],use:{baseURL:'http://127.0.0.1:5373',channel:'msedge',headless:true,viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',screenshot:'only-on-failure'},webServer:{command:'npm run dev -- --port 5373',url:'http://127.0.0.1:5373',reuseExistingServer:false}})
