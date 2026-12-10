/* 答辩只读核对：在数据库工具中先选择本次 PortQueueDefense_* 展示库，再执行。
   不创建对象、不更改事实；从来源清单定位同一次到访，避免同船不同航次混淆。 */
SET NOCOUNT ON;
IF DB_NAME() NOT LIKE 'PortQueueDefense[_]%' THROW 53990,N'请先选择本次独立展示库。',1;

SELECT DB_NAME() AS 数据库,
    (SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped=0) AS 基本表,
    (SELECT COUNT(*) FROM sys.views WHERE is_ms_shipped=0) AS 业务视图,
    (SELECT COUNT(*) FROM sys.procedures WHERE is_ms_shipped=0) AS 存储过程,
    (SELECT COUNT(*) FROM sys.triggers WHERE parent_class=1 AND is_ms_shipped=0) AS 表级触发器;

-- 真实表结构、主键、外键及索引；也可在对象树逐个展开。
SELECT t.name AS 表名,c.column_id AS 序号,c.name AS 字段,ty.name AS 类型,c.max_length AS 最大字节,
    c.is_nullable AS 可空,CONVERT(bit,CASE WHEN pk.column_id IS NULL THEN 0 ELSE 1 END) AS 主键,
    target.name AS 引用表,rc.name AS 引用字段
FROM sys.tables t JOIN sys.columns c ON c.object_id=t.object_id JOIN sys.types ty ON ty.user_type_id=c.user_type_id
LEFT JOIN (SELECT ic.object_id,ic.column_id FROM sys.index_columns ic JOIN sys.indexes i ON i.object_id=ic.object_id AND i.index_id=ic.index_id WHERE i.is_primary_key=1) pk ON pk.object_id=c.object_id AND pk.column_id=c.column_id
LEFT JOIN sys.foreign_key_columns fk ON fk.parent_object_id=c.object_id AND fk.parent_column_id=c.column_id
LEFT JOIN sys.tables target ON target.object_id=fk.referenced_object_id
LEFT JOIN sys.columns rc ON rc.object_id=fk.referenced_object_id AND rc.column_id=fk.referenced_column_id
WHERE t.name IN ('ship','arrival_appointment','berth_plan_revision','port_event') ORDER BY t.name,c.column_id;

-- 三个业务视图；事实和计划分别核对，不用计划时间代替实际完成。
SELECT TOP(12) * FROM dbo.v_anchorage_queue ORDER BY queue_entry_id DESC;
SELECT TOP(12) * FROM dbo.v_current_berth_plan ORDER BY berth_plan_id DESC;
SELECT TOP(12) * FROM dbo.v_port_event ORDER BY event_time DESC,event_id DESC;

-- 本轮主案例及历史对照的稳定定位。继续办理后仍可按原来源找到同一主键。
SELECT JSON_VALUE(log.new_data_json,'$.story_key') AS 案例,a.appointment_id,a.appointment_no,c.call_no,s.ship_name,
    a.appointment_status_code,a.submitted_at,a.reviewed_at
FROM dbo.audit_log log JOIN dbo.arrival_appointment a ON CONVERT(varchar(100),a.appointment_id)=log.record_id
JOIN dbo.port_call c ON c.port_call_id=a.port_call_id JOIN dbo.ship s ON s.ship_id=c.ship_id
WHERE log.table_name='arrival_appointment' AND log.operation_type='INSERT'
    AND JSON_VALUE(log.new_data_json,'$.story_key') IN ('REGISTRATION','MAIN_LIVE','MAIN_COMPLETE','DIRECT_READY','INCOMPATIBLE_TANKER');

-- 关键事务与触发器的原始定义可在工具中打开；应用角色不能直接改表。
SELECT o.type_desc,o.name FROM sys.objects o WHERE o.is_ms_shipped=0 AND o.type IN ('P','TR') ORDER BY o.type,o.name;
SELECT TOP(20) audit_id,table_name,record_id,operation_type,operator_id,operated_at,old_data_json,new_data_json
FROM dbo.audit_log WHERE table_name IN ('arrival_appointment','anchorage_queue_entry','berth_plan_revision','port_event') ORDER BY audit_id DESC;
