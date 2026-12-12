// 为离线统计原型指定独立用例，避免将固定样本误作真实统计结果。
import {defineConfig} from '@playwright/test'
// file://原型，不启动前后端，不访问业务数据。
export default defineConfig({testDir:'./tests',testMatch:'statistics-prototype.spec.ts',workers:1,timeout:20000,outputDir:'../../artifacts/stage7-prototype/tests',reporter:[['list']],use:{channel:'msedge',headless:true,viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',screenshot:'only-on-failure'}})
