// 写验收先证明“SQL目标库→实际Vite代理→API”确实相同，不能只信端口和环境变量。
import {request,type FullConfig} from '@playwright/test'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

export default async function guard(config:FullConfig){
  if(!process.env.PORTQUEUE_UI_WRITES)return
  const qa=JSON.parse(readFileSync(process.env.PORTQUEUE_QA_RUNTIME!,'utf8').replace(/^\uFEFF/,''))
  const manifest=JSON.parse(readFileSync(qa.manifest,'utf8').replace(/^\uFEFF/,''))
  if(manifest.databaseName!==qa.database||manifest.asOf!==qa.asOf||manifest.targetDate!==qa.targetDate)
    throw new Error('QA清单与原始数据来源不符。')
  const id=manifest.stories.find((s:{storyKey:string})=>s.storyKey==='REGISTRATION')?.appointmentId
  if(!/^\d+$/.test(id))throw new Error('缺少QA身份探针草稿。')
  const nonce=`QA-${randomUUID()}`
  const directory=mkdtempSync(join(tmpdir(),'pq-write-guard-'))
  try{
    const script=join(directory,'guard.sql')
    // 只给QA草稿附上随机探针，保留前后快照及来源；不修改时刻、状态或旧库。
    writeFileSync(script,`\uFEFFSET NOCOUNT ON; SET XACT_ABORT ON; BEGIN TRANSACTION;
IF DB_NAME()<>N'${qa.database}' THROW 53985,'Wrong QA database.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.audit_log WHERE table_name='defense_dataset'
  AND JSON_VALUE(new_data_json,'$.dataset_as_of')=N'${qa.asOf}') THROW 53985,'Wrong QA source.',1;
DECLARE @old nvarchar(max)=(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=${id} FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
UPDATE dbo.arrival_appointment SET special_requirement=N'${nonce}' WHERE appointment_id=${id} AND appointment_status_code='DRAFT';
IF @@ROWCOUNT<>1 THROW 53985,'QA draft was already used; create a fresh snapshot.',1;
INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
SELECT 'arrival_appointment','${id}','UPDATE',@old,
 (SELECT a.*,N'final-qa-identity-probe' seed_source FROM dbo.arrival_appointment a WHERE appointment_id=${id} FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),user_id
 FROM dbo.user_account WHERE username='pq.admin';
COMMIT;`,'utf8')
    execFileSync('C:/Program Files/Microsoft SQL Server/Client SDK/ODBC/170/Tools/Binn/SQLCMD.EXE',
      ['-S',qa.server,'-d',qa.database,'-E','-C','-b','-I','-f','65001','-l','8','-t','30','-i',script],{timeout:40000})
    const api=await request.newContext({baseURL:config.projects[0]!.use.baseURL})
    try{
      const response=await api.get(`/api/appointments/${id}`)
      if(!response.ok()||(await response.json()).specialRequirement!==nonce)
        throw new Error('实际Web/API没有读取本批QA库，已阻止所有浏览器业务写入。')
      writeFileSync(resolve('../../artifacts/final-acceptance/qa-identity.json'),JSON.stringify({database:qa.database,nonce,appointmentId:id,baseURL:config.projects[0]!.use.baseURL,verifiedAt:new Date().toISOString()},null,2))
    }finally{await api.dispose()}
  }finally{rmSync(directory,{recursive:true,force:true})}
}
