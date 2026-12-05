// 验收原型任务与状态保护，不冒充SQL权限/事务验证。正式接入后另走真实库链路。
import {test,expect,type Page} from '@playwright/test'
import {fileURLToPath} from 'node:url'
const url=new URL('../../../docs/design/reference-data-prototype/index.html',import.meta.url).href
async function open(page:Page){
 const errors:string[]=[],network:string[]=[]
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url()))network.push(r.url())})
 await page.goto(url);await expect(page.locator('.profile-head h2')).toHaveText('海岚晨晖')
 await expect(page.locator('.vessel-image img')).toHaveJSProperty('complete',true)
 expect(await page.locator('.vessel-image img').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBeGreaterThan(0)
 return {errors,network}
}
async function search(page:Page,word:string){await page.locator('#keyword').fill(word);await page.getByRole('button',{name:'查询',exact:true}).click()}
async function choose(page:Page,name:string){await search(page,name);await page.locator('#table-body').getByRole('button',{name,exact:true}).click()}
async function save(page:Page){await page.locator('#edit-form').getByRole('button',{name:'核对资料'}).click();await expect(page.locator('#preview')).toBeVisible();await page.locator('#save').click();await expect(page.locator('#editor')).not.toBeVisible()}

test('目录完整分页，输入草稿与选中档案不暗中过滤',async({page})=>{
 const log=await open(page);const total=await page.evaluate(()=>(window as any).PQ_REFERENCE_APP.read().data.ships.length)
 let count=0;do{count+=await page.locator('#table-body tr').count();if(await page.locator('#next').isDisabled())break;await page.locator('#next').click()}while(true)
 expect(count).toBe(total);await expect(page.locator('.profile-head h2')).toHaveText('海岚晨晖')
 await page.locator('#keyword').fill('海越');await expect(page.locator('#result-count')).toHaveText(`${total} 艘`)
 await page.getByRole('button',{name:'查询',exact:true}).click();await expect(page.locator('#table-body tr')).toHaveCount(2);await expect(page.locator('#active-query')).toContainText('海越')
 await page.locator('#table-body button').first().click();await expect(page.locator('#table-body tr')).toHaveCount(2)
 await page.locator('#active-query').click();await expect(page.locator('#result-count')).toHaveText(`${total} 艘`)
 expect(log.errors).toEqual([]);expect(log.network).toEqual([])
})

test('新增公司→新增船舶→预约可选，同一内存状态联动',async({page})=>{
 const log=await open(page);await page.getByRole('button',{name:'船公司',exact:true}).click();await page.locator('#create').click()
 await page.locator('#field-name').fill('海风航运有限公司');await page.locator('#field-code').fill('HAIFENG');await page.locator('#field-contact').fill('叶舟');await save(page)
 await expect(page.locator('.profile-head h2')).toHaveText('海风航运有限公司');await expect(page.locator('.company-ships')).toContainText('尚无所属船舶')
 await page.getByRole('button',{name:'船舶',exact:true}).click();await page.locator('#create').click()
 for(const [field,value]of Object.entries({name:'海风新程',imo:'9411999',mmsi:'413909999',length:'225.50',breadth:'31.20',draft:'11.80',gross:'37500',deadweight:'46000'}))await page.locator(`#field-${field}`).fill(value)
 await page.locator('#field-type').selectOption('container');await page.locator('#field-company').selectOption({label:'海风航运有限公司'})
 await page.locator('#edit-form').getByRole('button',{name:'核对资料'}).click();await expect(page.locator('#preview')).toContainText('海风新程')
 await page.locator('#back-edit').click();await expect(page.locator('#field-length')).toHaveValue('225.50');await save(page)
 await expect(page.locator('.profile-head h2')).toHaveText('海风新程');await page.locator('#booking-options').click();await page.locator('#option-keyword').fill('9411999')
 await expect(page.locator('#option-list button')).toHaveCount(1);await page.locator('#option-list button').click();await expect(page.locator('#option-selected')).toHaveText('已选择：海风新程')
 await page.keyboard.press('Escape');await page.locator('[data-audit]').click();await expect(page.locator('#record-content')).toContainText('新增资料');await expect(page.locator('#record-content')).toContainText('海风航运有限公司');await expect(page.locator('#record-content')).toContainText('集装箱船')
 await page.keyboard.press('Escape');await page.locator('[data-edit]').click();await page.locator('#field-company').selectOption('c2');await page.locator('#field-type').selectOption('bulk');await save(page);await page.locator('[data-audit]').click()
 const editRecord=page.locator('#record-content section').first();await expect(editRecord).toContainText('海风航运有限公司');await expect(editRecord).toContainText('远川海运有限公司');await expect(editRecord).toContainText('集装箱船');await expect(editRecord).toContainText('散货船')
 expect(log.errors).toEqual([]);expect(log.network).toEqual([])
})

test('重复标识和非法数值反馈到字段，不接受任意引用',async({page})=>{
 await open(page);await page.locator('#create').click();await page.locator('#field-name').fill('测试船');await page.locator('#field-imo').fill('9411001');await page.locator('#field-mmsi').fill('123')
 await page.locator('#field-type').selectOption('container');await page.locator('#field-company').selectOption('c1');await page.locator('#field-length').fill('-1');await page.locator('#field-breadth').fill('32.123');await page.locator('#field-draft').fill('0')
 await page.locator('#edit-form').getByRole('button',{name:'核对资料'}).click()
 await expect(page.locator('#error-imo')).toContainText('已存在');await expect(page.locator('#error-mmsi')).toContainText('9位数字');await expect(page.locator('#field-length')).toHaveAttribute('aria-invalid','true');await expect(page.locator('#field-breadth')).toHaveAttribute('aria-invalid','true');await expect(page.locator('#field-draft')).toHaveAttribute('aria-invalid','true')
 await expect(page.locator('#field-type option[value=retired]')).toHaveCount(0);await expect(page.locator('#field-company option[value=c6]')).toHaveCount(0)
 await page.keyboard.press('Escape');await expect(page.locator('#discard')).toBeVisible();await page.locator('#discard-edit').click();await expect(page.locator('#editor')).not.toBeVisible()
 expect(await page.evaluate(()=>(window as any).PQ_REFERENCE_APP.read().data.ships.length)).toBe(13)
})

test('在用船舶可更正名称，能力变更受阻；预览取消保留原资料',async({page})=>{
 await open(page);await page.locator('[data-edit]').click();await expect(page.locator('#field-imo')).toHaveAttribute('readonly','');await expect(page.locator('#field-mmsi')).toHaveAttribute('readonly','')
 await page.locator('#field-length').fill('250');await page.locator('#edit-form').getByRole('button',{name:'核对资料'}).click();await expect(page.locator('#error-length')).toContainText('存在未结束到访')
 await page.locator('#field-length').fill('238.00');await page.locator('#field-name').fill('海岚晨晖号');await page.locator('#edit-form').getByRole('button',{name:'核对资料'}).click()
 await expect(page.locator('#change-rows tr')).toHaveCount(1);await expect(page.locator('#change-rows')).toContainText('海岚晨晖号');await page.keyboard.press('Escape');await page.locator('#keep-editing').click();await expect(page.locator('#preview')).toBeVisible()
 await page.locator('#save').click();await expect(page.locator('.profile-head h2')).toHaveText('海岚晨晖号');await expect(page.locator('.reference-row')).toHaveCount(2)
})

test('有有效引用不能停用；历史引用保留，停用与启用更新预约候选',async({page})=>{
 await open(page);await page.locator('[data-status]').click();await expect(page.locator('#status-impact')).toContainText('PC20261205-0082');await expect(page.locator('#confirm-status')).not.toBeVisible();await page.keyboard.press('Escape')
 await choose(page,'远川星河');await page.locator('[data-status]').click();await page.locator('#confirm-status').click();await expect(page.locator('#status-error')).toContainText('办理原因')
 await page.locator('#status-reason').fill('退出后续安排，保留历史资料');await page.locator('#confirm-status').click();await expect(page.locator('.profile-head .status')).toHaveText('停用');await expect(page.locator('.reference-row')).toHaveCount(1)
 await page.locator('#booking-options').click();await page.locator('#option-keyword').fill('远川星河');await expect(page.locator('#option-list button')).toHaveCount(0);await page.keyboard.press('Escape')
 await page.locator('[data-status]').click();await page.locator('#status-reason').fill('重新投入使用');await page.locator('#confirm-status').click();await expect(page.locator('.profile-head .status')).toHaveText('启用')
 await page.locator('#booking-options').click();await page.locator('#option-keyword').fill('远川星河');await expect(page.locator('#option-list button')).toHaveCount(1)
})

test('公司不级联停船，停用船型与公司不能恢复为有效候选',async({page})=>{
 await open(page);await page.getByRole('button',{name:'船公司',exact:true}).click();await page.locator('[data-status]').click();await expect(page.locator('#status-impact')).toContainText('海岚晨晖');await expect(page.locator('#confirm-status')).not.toBeVisible();await page.keyboard.press('Escape')
 await page.locator('.company-ships').getByRole('button',{name:'海岚星河',exact:true}).click();await expect(page.locator('.profile-head h2')).toHaveText('海岚星河');await expect(page.locator('#result-count')).toHaveText('13 艘')
 await choose(page,'长海启航');await page.locator('[data-status]').click();await expect(page.locator('#status-impact')).toContainText('所属公司已停用');await expect(page.locator('#status-impact')).toContainText('船型已停用');await expect(page.locator('#confirm-status')).not.toBeVisible()
})

test('只读操作预览无写入口，原型说明明确数据边界',async({page})=>{
 const log=await open(page);await page.locator('#about').click();await expect(page.locator('#about-dialog')).toContainText('不读取或写入正式数据库');await page.locator('#preview-role').selectOption('readonly');await page.getByRole('button',{name:'返回资料',exact:true}).last().click()
 await expect(page.locator('#create')).not.toBeVisible();await expect(page.locator('[data-edit]')).toHaveCount(0);await expect(page.locator('[data-status]')).toHaveCount(0);await page.locator('#booking-options').click();await expect(page.locator('#option-list button')).not.toHaveCount(0)
 expect(log.errors).toEqual([]);expect(log.network).toEqual([])
})

test('最长公司与船舶名称换行，状态和操作保持可见',async({page})=>{
 await page.setViewportSize({width:1366,height:768});const log=await open(page)
 await page.getByRole('button',{name:'船公司',exact:true}).click();await page.locator('#create').click();await page.locator('#field-name').fill('A'.repeat(150));await page.locator('#field-code').fill('COMPANY'.padEnd(30,'Z'));await save(page)
 const companyBox=await page.evaluate(()=>{const el=document.querySelector('.company-identity strong')!;return {scroll:el.scrollWidth,width:el.clientWidth,status:document.querySelector('.profile-head .status')!.getBoundingClientRect().right,edge:document.querySelector('#detail')!.getBoundingClientRect().right}})
 expect(companyBox.status).toBeLessThan(companyBox.edge);expect(companyBox.scroll-companyBox.width).toBeLessThanOrEqual(1)
 await page.getByRole('button',{name:'船舶',exact:true}).click();await page.locator('#create').click()
 for(const [field,value]of Object.entries({name:'B'.repeat(100),imo:'9411888',mmsi:'413908888',length:'180',breadth:'28',draft:'10'}))await page.locator(`#field-${field}`).fill(value)
 await page.locator('#field-type').selectOption('bulk');await page.locator('#field-company').selectOption({label:'A'.repeat(150)});await save(page)
 const boxes=await page.evaluate(()=>({status:document.querySelector('.profile-head .status')!.getBoundingClientRect().right,edge:document.querySelector('#detail')!.getBoundingClientRect().right,overflow:document.documentElement.scrollWidth-innerWidth}))
 expect(boxes.status).toBeLessThan(boxes.edge);expect(boxes.overflow).toBeLessThanOrEqual(1);await expect(page.locator('[data-edit]')).toBeInViewport()
 await page.screenshot({path:fileURLToPath(new URL('../../../artifacts/stage7d-prototype/long-name-1366.png',import.meta.url)),animations:'disabled'})
 await page.locator('[data-status]').click();await expect(page.locator('#confirm-status')).toBeInViewport();expect(await page.locator('#status-dialog').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
 await page.screenshot({path:fileURLToPath(new URL('../../../artifacts/stage7d-prototype/long-name-status-1366.png',import.meta.url)),animations:'disabled'})
 expect(log.errors).toEqual([]);expect(log.network).toEqual([])
})

for(const size of [{width:1366,height:768},{width:1440,height:900},{width:1920,height:1080}])test(`桌面${size.width}×${size.height}资料与表单布局`,async({page})=>{
 await page.setViewportSize(size);const log=await open(page)
 const layout=await page.evaluate(()=>({overflow:document.documentElement.scrollHeight-innerHeight,right:document.documentElement.scrollWidth-innerWidth,detail:document.querySelector('#detail')!.getBoundingClientRect().width,font:getComputedStyle(document.querySelector('td')!).fontSize,footer:document.querySelector('.detail-footer')!.getBoundingClientRect().bottom,shell:document.querySelector('.shell')!.getBoundingClientRect().bottom}))
 expect(layout.overflow).toBeLessThanOrEqual(1);expect(layout.right).toBeLessThanOrEqual(1);expect(layout.detail).toBeGreaterThanOrEqual(390);expect(parseFloat(layout.font)).toBeGreaterThanOrEqual(14);expect(layout.footer).toBeLessThan(layout.shell)
 await expect(page.locator('[data-edit]')).toBeInViewport();await expect(page.locator('#page-range')).toBeInViewport()
 await page.screenshot({path:fileURLToPath(new URL(`../../../artifacts/stage7d-prototype/ships-${size.width}.png`,import.meta.url)),animations:'disabled'})
 await page.getByRole('button',{name:'船公司',exact:true}).click();await page.screenshot({path:fileURLToPath(new URL(`../../../artifacts/stage7d-prototype/companies-${size.width}.png`,import.meta.url)),animations:'disabled'})
 await page.locator('[data-edit]').click();await expect(page.locator('#field-code')).toHaveAttribute('readonly','');await page.screenshot({path:fileURLToPath(new URL(`../../../artifacts/stage7d-prototype/editor-${size.width}.png`,import.meta.url)),animations:'disabled'})
 expect(log.errors).toEqual([]);expect(log.network).toEqual([])
})
