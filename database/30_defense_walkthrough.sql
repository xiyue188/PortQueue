/* 答辩只读核对：在数据库工具中先选择本次 PortQueueDefense_* 展示库，再执行。
   不创建对象、不更改事实；从来源清单定位同一次到访，避免同船不同航次混淆。 */
SET NOCOUNT ON;
IF DB_NAME() NOT LIKE 'PortQueueDefense[_]%'
BEGIN
    DECLARE @message nvarchar(2048)=CONCAT(N'当前连接的是 ',DB_NAME(),N'。请在项目根目录运行 powershell -NoProfile -ExecutionPolicy Bypass -File .\show-visit.ps1，再打开 artifacts/defense-data/SHOW.sql 执行全文。');
    THROW 53990,@message,1;
END;
-- 当前场次海岚新舟。核对其他到访时可将 NULL 改为页面上的 'PC-...'。
DECLARE @story varchar(40)='REGISTRATION', @call_no varchar(50)=NULL, @id bigint;
IF @call_no IS NULL SELECT @call_no=c.call_no FROM dbo.audit_log l
JOIN dbo.port_call c ON c.port_call_id=TRY_CONVERT(bigint,l.record_id)
WHERE l.table_name='port_call' AND l.operation_type='INSERT' AND JSON_VALUE(l.new_data_json,'$.story_key')=@story;
SELECT @id=a.appointment_id FROM dbo.arrival_appointment a JOIN dbo.port_call c ON a.port_call_id=c.port_call_id WHERE c.call_no=@call_no;
IF @id IS NULL THROW 53991,N'所选库没有这次到访，请核对页面到访号。',1;
SELECT s.ship_name AS 船舶,c.call_no AS 到访号,a.appointment_no AS 预约号,
    DATEADD(hour,8,a.requested_arrival_at) AS 申请到港,DATEADD(hour,8,a.requested_departure_at) AS 申请离港,
    a.appointment_status_code AS 预约状态,c.call_status_code AS 到访状态,u.display_name AS 审核人,DATEADD(hour,8,a.reviewed_at) AS 审核时间
FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id JOIN dbo.ship s ON s.ship_id=c.ship_id
LEFT JOIN dbo.user_account u ON u.user_id=a.reviewed_by WHERE a.appointment_id=@id;

-- 所有显示时间均为北京时间。调序记录保留离锚前的顺位，离锚后不再占队列位置。
SELECT q.anchorage_name AS 锚地,q.queue_status_code AS 队列状态,q.queue_position AS 当前顺位,
    DATEADD(hour,8,q.entered_anchorage_at) AS 入锚,DATEADD(hour,8,q.left_anchorage_at) AS 离锚,
    CONVERT(decimal(18,4),DATEDIFF_BIG(second,q.entered_anchorage_at,q.left_anchorage_at)/60.0) AS 等泊分钟,
    r.old_position AS 调前,r.new_position AS 调后,r.adjustment_reason AS 原因,u.display_name AS 调序人,DATEADD(hour,8,r.adjusted_at) AS 调序时间
FROM dbo.v_anchorage_queue q LEFT JOIN dbo.queue_adjustment_record r ON r.queue_entry_id=q.queue_entry_id
LEFT JOIN dbo.user_account u ON u.user_id=r.adjusted_by
WHERE q.appointment_id=@id ORDER BY q.queue_entry_id,r.adjustment_id;
SELECT p.plan_status_code AS 整单状态,b.berth_name AS 泊位,r.version_no AS 版本,r.is_current AS 当前版本,
    CASE WHEN r.confirmed_at IS NULL THEN N'未确认' ELSE N'已确认' END AS 版本确认,
    DATEADD(hour,8,r.planned_berthing_at) AS 计划靠泊,DATEADD(hour,8,r.planned_unberthing_at) AS 计划离泊,
    DATEADD(hour,8,r.confirmed_at) AS 确认时刻,r.revision_reason AS 编制说明
FROM dbo.v_current_berth_plan p JOIN dbo.berth_plan_revision r ON r.berth_plan_id=p.berth_plan_id
JOIN dbo.berth b ON b.berth_id=r.berth_id WHERE p.appointment_id=@id ORDER BY r.version_no;
SELECT e.event_type_code AS 现场事件,DATEADD(hour,8,e.event_time) AS 发生时间,u.display_name AS 登记人,r.version_no AS 执行版本,
    CASE WHEN e.event_type_code='BERTHING' THEN CONVERT(decimal(18,4),DATEDIFF_BIG(second,r.planned_berthing_at,e.event_time)/60.0) END AS 靠泊偏差分钟
FROM dbo.v_port_event e LEFT JOIN dbo.berth_plan_revision r ON r.revision_id=e.executed_revision_id
LEFT JOIN dbo.user_account u ON u.user_id=e.recorded_by WHERE e.appointment_id=@id ORDER BY e.event_time,e.event_id;
;WITH related(kind,id) AS (
    SELECT 'arrival_appointment',@id UNION ALL SELECT 'port_call',port_call_id FROM dbo.arrival_appointment WHERE appointment_id=@id
    UNION ALL SELECT 'anchorage_queue_entry',queue_entry_id FROM dbo.v_anchorage_queue WHERE appointment_id=@id
    UNION ALL SELECT 'queue_adjustment_record',r.adjustment_id FROM dbo.queue_adjustment_record r
        JOIN dbo.v_anchorage_queue q ON q.queue_entry_id=r.queue_entry_id WHERE q.appointment_id=@id
    UNION ALL SELECT 'berth_plan',berth_plan_id FROM dbo.berth_plan WHERE appointment_id=@id
    UNION ALL SELECT 'berth_plan_revision',r.revision_id FROM dbo.berth_plan_revision r JOIN dbo.berth_plan p ON p.berth_plan_id=r.berth_plan_id WHERE p.appointment_id=@id
    UNION ALL SELECT 'port_event',event_id FROM dbo.v_port_event WHERE appointment_id=@id)
SELECT l.audit_id,l.table_name,l.record_id,l.operation_type,u.display_name AS 操作人,DATEADD(hour,8,l.operated_at) AS 写入时间
FROM dbo.audit_log l JOIN related x ON x.kind=l.table_name AND CONVERT(varchar(100),x.id)=l.record_id
LEFT JOIN dbo.user_account u ON u.user_id=l.operator_id ORDER BY l.audit_id;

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

-- 关键事务与触发器的原始定义可在工具中打开；应用角色不能直接改表。
SELECT o.type_desc,o.name FROM sys.objects o WHERE o.is_ms_shipped=0 AND o.type IN ('P','TR') ORDER BY o.type,o.name;
