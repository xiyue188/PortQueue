// 仅运行离线资料维护原型，独立于正式 API 签收。
import {defineConfig} from '@playwright/test'
// 独立file://原型，不启动服务、不访问开发数据库，不抢用户5173/5180端口。
export default defineConfig({testDir:'./tests',testMatch:'reference-prototype.spec.ts',workers:1,timeout:20000,outputDir:'../../artifacts/stage7d-prototype/tests',reporter:[['list']],use:{channel:'msedge',headless:true,viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',screenshot:'only-on-failure'}})
