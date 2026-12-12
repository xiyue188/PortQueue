/* 6A—6C：同一到访的待办、事实登记及带审计的时间更正。
   不新增基本关系或业务视图。部署于04/19/22之后、09授权之前。 */
USE [PortQueue];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO
-- created_at records original entry, not the upper bound of a subsequently corrected fact.
-- All application writes are denied; the controlled registration/correction procedure enforces event_time <= now.
IF OBJECT_ID('dbo.CK_port_event_created_before_event','C') IS NOT NULL
    ALTER TABLE dbo.port_event DROP CONSTRAINT CK_port_event_created_before_event;
GO
CREATE OR ALTER FUNCTION dbo.fn_operation_visits(@home_port_code varchar(10))
RETURNS TABLE AS RETURN
SELECT a.appointment_id,a.appointment_no,c.port_call_id,c.call_no,s.ship_id,s.ship_name,
    a.appointment_status_code,a.requested_arrival_at,p.berth_plan_id,p.plan_status_code,
    r.revision_id current_revision_id,ev.executed_revision_id,COALESCE(executed.berth_id,b.berth_id) berth_id,COALESCE(executed_berth.berth_name,b.berth_name) berth_name,
    COALESCE(executed.planned_berthing_at,r.planned_berthing_at) planned_berthing_at,
    COALESCE(executed.planned_unberthing_at,r.planned_unberthing_at) planned_unberthing_at,ev.port_entered_at,ev.berthed_at,ev.unberthed_at,
    q.queue_entry_id,q.anchorage_name,
    CONVERT(varchar(30),CASE WHEN ev.unberthed_at IS NOT NULL THEN 'COMPLETED'
        WHEN ev.berthed_at IS NOT NULL THEN 'UNBERTHING'
        WHEN q.queue_entry_id IS NOT NULL THEN 'ANCHORAGE_LEAVE'
        WHEN a.appointment_status_code NOT IN ('APPROVED','COMPLETED') THEN 'CLOSED'
        WHEN ev.port_entered_at IS NULL THEN 'PORT_ENTER'
        WHEN p.plan_status_code IS NULL OR p.plan_status_code<>'CONFIRMED' OR r.confirmed_at IS NULL OR r.confirmed_at<a.reviewed_at THEN 'NEEDS_PLAN'
        ELSE 'BERTHING' END) task_code
FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
JOIN dbo.ship s ON s.ship_id=c.ship_id
LEFT JOIN dbo.berth_plan p ON p.appointment_id=a.appointment_id
LEFT JOIN dbo.berth_plan_revision r ON r.berth_plan_id=p.berth_plan_id AND r.is_current=1
LEFT JOIN dbo.berth b ON b.berth_id=r.berth_id
OUTER APPLY (SELECT MAX(CASE WHEN e.event_type_code='PORT_ENTER' THEN e.event_time END) port_entered_at,
    MAX(CASE WHEN e.event_type_code='BERTHING' THEN e.event_time END) berthed_at,
    MAX(CASE WHEN e.event_type_code='UNBERTHING' THEN e.event_time END) unberthed_at,
    MAX(CASE WHEN e.event_type_code='BERTHING' THEN e.executed_revision_id END) executed_revision_id
    FROM dbo.v_port_event e WHERE e.appointment_id=a.appointment_id) ev
LEFT JOIN dbo.berth_plan_revision executed ON executed.revision_id=ev.executed_revision_id
LEFT JOIN dbo.berth executed_berth ON executed_berth.berth_id=executed.berth_id
OUTER APPLY (SELECT TOP(1) x.queue_entry_id,x.anchorage_name FROM dbo.v_anchorage_queue x
    WHERE x.appointment_id=a.appointment_id AND x.entered_anchorage_at IS NOT NULL AND x.left_anchorage_at IS NULL ORDER BY x.queue_entry_id) q
WHERE (a.appointment_status_code IN ('APPROVED','COMPLETED') OR EXISTS(SELECT 1 FROM dbo.v_port_event history WHERE history.appointment_id=a.appointment_id))
    AND EXISTS(SELECT 1 FROM dbo.port WHERE port_code=@home_port_code)
    AND (p.berth_plan_id IS NULL OR EXISTS(SELECT 1 FROM dbo.berth bb JOIN dbo.terminal t ON t.terminal_id=bb.terminal_id
        JOIN dbo.port pp ON pp.port_id=t.port_id WHERE bb.berth_id=r.berth_id AND pp.port_code=@home_port_code))
    AND NOT EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry qq JOIN dbo.anchorage an ON an.anchorage_id=qq.anchorage_id
        JOIN dbo.port pp ON pp.port_id=an.port_id WHERE qq.appointment_id=a.appointment_id AND pp.port_code<>@home_port_code);
GO
CREATE OR ALTER PROCEDURE dbo.usp_operation_snapshot @appointment_id bigint,@snapshot varchar(64) OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    -- Hash actual values as well as audit high-water mark: unchanged revision IDs do not imply unchanged approval or facts.
    DECLARE @payload nvarchar(max)=(SELECT a.*,c.call_status_code,
        JSON_QUERY((SELECT p.*,JSON_QUERY((SELECT r.* FROM dbo.berth_plan_revision r WHERE r.berth_plan_id=p.berth_plan_id ORDER BY r.version_no FOR JSON PATH)) revisions
            FROM dbo.berth_plan p WHERE p.appointment_id=a.appointment_id FOR JSON PATH)) plans,
        JSON_QUERY((SELECT e.* FROM dbo.v_port_event e WHERE e.appointment_id=a.appointment_id ORDER BY e.event_id FOR JSON PATH)) events,
        JSON_QUERY((SELECT q.* FROM dbo.anchorage_queue_entry q WHERE q.appointment_id=a.appointment_id ORDER BY q.queue_entry_id FOR JSON PATH)) queues,
        (SELECT OperationVersion FROM dbo.fn_appointment_lifecycle_impact(a.appointment_id)) audit_version
        FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id WHERE a.appointment_id=@appointment_id FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
    SET @snapshot=CONVERT(varchar(64),HASHBYTES('SHA2_256',@payload),2);
END;
GO
CREATE OR ALTER PROCEDURE dbo.usp_validate_operation_facts @appointment_id bigint
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @port datetime2(0),@berth datetime2(0),@leave datetime2(0),@revision bigint,@plan bigint,@ship bigint,@review datetime2(0);
    SELECT @ship=c.ship_id,@review=a.reviewed_at FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id WHERE a.appointment_id=@appointment_id;
    SELECT @port=MAX(CASE WHEN event_type_code='PORT_ENTER' THEN event_time END),
        @berth=MAX(CASE WHEN event_type_code='BERTHING' THEN event_time END),
        @leave=MAX(CASE WHEN event_type_code='UNBERTHING' THEN event_time END),
        @revision=MAX(CASE WHEN event_type_code='BERTHING' THEN executed_revision_id END)
        FROM dbo.v_port_event WHERE appointment_id=@appointment_id;
    SELECT @plan=berth_plan_id FROM dbo.berth_plan WHERE appointment_id=@appointment_id;
    IF @port<@review OR (@berth IS NOT NULL AND (@port IS NULL OR @berth<@port))
        OR (@leave IS NOT NULL AND (@berth IS NULL OR @leave<=@berth))
        THROW 52507,N'实际时间与最新批准或进港、靠泊、离泊先后不一致。',1;
    IF EXISTS(SELECT 1 FROM dbo.v_anchorage_queue WHERE appointment_id=@appointment_id
        AND ((left_anchorage_at IS NOT NULL AND (entered_anchorage_at IS NULL OR left_anchorage_at<entered_anchorage_at))
            OR (@port IS NOT NULL AND (left_anchorage_at IS NULL OR left_anchorage_at>@port))))
        THROW 52507,N'进港必须在全部锚泊结束后，离锚不能早于入锚。',1;
    -- Each stay keeps the approval episode applicable to its original entry, even after later reapproval.
    -- The immutable INSERT audit anchors that episode; correcting one stay cannot borrow an earlier approval.
    DECLARE @approvals TABLE(approved_at datetime2(0) PRIMARY KEY,invalidated_at datetime2(0) NULL);
    INSERT @approvals(approved_at)
    SELECT DISTINCT approved_at FROM (
        SELECT a.reviewed_at approved_at FROM dbo.arrival_appointment a WHERE a.appointment_id=@appointment_id
            AND a.appointment_status_code IN ('APPROVED','COMPLETED')
        UNION ALL SELECT TRY_CONVERT(datetime2,JSON_VALUE(j.data,'$.reviewed_at')) FROM dbo.audit_log l
            CROSS APPLY(VALUES(l.old_data_json),(l.new_data_json)) j(data)
            WHERE l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),@appointment_id)
                AND JSON_VALUE(j.data,'$.appointment_status_code') IN ('APPROVED','COMPLETED')
    ) history WHERE approved_at IS NOT NULL;
    UPDATE approved SET invalidated_at=ended.at FROM @approvals approved
    CROSS APPLY(SELECT MIN(CASE WHEN JSON_VALUE(l.new_data_json,'$.lifecycle_action')='REAPPROVE'
        THEN COALESCE(TRY_CONVERT(datetime2,JSON_VALUE(l.new_data_json,'$.submitted_at')),l.operated_at) ELSE l.operated_at END) at
        FROM dbo.audit_log l WHERE l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),@appointment_id)
            AND JSON_VALUE(l.old_data_json,'$.appointment_status_code')='APPROVED'
            AND TRY_CONVERT(datetime2,JSON_VALUE(l.old_data_json,'$.reviewed_at'))=approved.approved_at
            AND JSON_VALUE(l.new_data_json,'$.appointment_status_code') IN ('PENDING','REJECTED','CANCELLED')) ended;
    IF EXISTS(SELECT 1 FROM dbo.v_port_event e
        OUTER APPLY(SELECT TOP(1) TRY_CONVERT(datetime2,JSON_VALUE(l.new_data_json,'$.event_time')) original_time
            FROM dbo.audit_log l WHERE l.table_name='port_event' AND l.record_id=CONVERT(varchar(100),e.event_id)
                AND l.operation_type='INSERT' ORDER BY l.audit_id) original
        OUTER APPLY(SELECT TOP(1) a.approved_at,a.invalidated_at FROM @approvals a
            WHERE a.approved_at<=COALESCE(original.original_time,e.event_time) ORDER BY a.approved_at DESC) applicable
        WHERE e.appointment_id=@appointment_id AND e.event_type_code='ANCHORAGE_ENTER'
            AND (applicable.approved_at IS NULL OR e.event_time<applicable.approved_at
                OR (applicable.invalidated_at IS NOT NULL AND e.event_time>=applicable.invalidated_at)))
        THROW 52507,N'入锚更正须保留该次停留原适用批准，不能移入重审或撤销后的时段。',1;
    IF EXISTS(SELECT 1 FROM dbo.v_anchorage_queue a JOIN dbo.v_anchorage_queue b ON b.appointment_id=a.appointment_id AND a.queue_entry_id<b.queue_entry_id
        WHERE a.appointment_id=@appointment_id AND a.entered_anchorage_at<COALESCE(b.left_anchorage_at,CONVERT(datetime2,'9999-12-31'))
            AND b.entered_anchorage_at<COALESCE(a.left_anchorage_at,CONVERT(datetime2,'9999-12-31')))
        THROW 52507,N'同一次到访的锚泊时间不能重叠。',1;
    IF @berth IS NOT NULL AND (@revision IS NULL OR @revision<>COALESCE((SELECT TOP(1) revision_id FROM dbo.berth_plan_revision
        WHERE berth_plan_id=@plan AND confirmed_at<=@berth AND confirmed_at>=@review ORDER BY confirmed_at DESC,version_no DESC),0))
        THROW 52508,N'更正后靠泊时刻不再对应原实际执行版本，请保留原执行依据。',1;
    IF EXISTS(SELECT 1 FROM dbo.v_port_event WHERE appointment_id=@appointment_id AND event_type_code='UNBERTHING' AND executed_revision_id<>@revision)
        THROW 52508,N'离泊必须沿用原靠泊执行版本。',1;
    -- Actual occupancy is [berthing, unberthing); an open interval never ends at a planned time.
    IF @berth IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.v_port_event e JOIN dbo.berth_plan_revision r ON r.revision_id=e.executed_revision_id
        OUTER APPLY(SELECT event_time FROM dbo.v_port_event x WHERE x.appointment_id=e.appointment_id AND x.event_type_code='UNBERTHING') ended
        WHERE e.event_type_code='BERTHING' AND e.appointment_id<>@appointment_id
            AND r.berth_id=(SELECT berth_id FROM dbo.berth_plan_revision WHERE revision_id=@revision)
            AND e.event_time<COALESCE(@leave,CONVERT(datetime2,'9999-12-31')) AND @berth<COALESCE(ended.event_time,CONVERT(datetime2,'9999-12-31')))
        THROW 52509,N'该实际占用区间与其他船舶靠离泊记录冲突。',1;
    -- Compare the whole visit interval with adjacent visits of the same vessel, including anchorage.
    DECLARE @first datetime2(0)=(SELECT MIN(event_time) FROM dbo.v_port_event WHERE appointment_id=@appointment_id),@visit_end datetime2(0)=@leave;
    IF @visit_end IS NULL AND @port IS NULL AND EXISTS(SELECT 1 FROM dbo.arrival_appointment WHERE appointment_id=@appointment_id AND appointment_status_code='CANCELLED')
        AND NOT EXISTS(SELECT 1 FROM dbo.v_anchorage_queue WHERE appointment_id=@appointment_id AND left_anchorage_at IS NULL)
        SELECT @visit_end=MAX(left_anchorage_at) FROM dbo.v_anchorage_queue WHERE appointment_id=@appointment_id;
    IF @first IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
        CROSS APPLY(SELECT MIN(event_time) first_time,MAX(CASE WHEN event_type_code='UNBERTHING' THEN event_time END) last_time,
            MAX(CASE WHEN event_type_code='ANCHORAGE_LEAVE' THEN event_time END) anchor_end FROM dbo.v_port_event e WHERE e.appointment_id=a.appointment_id) t
        WHERE c.ship_id=@ship AND a.appointment_id<>@appointment_id AND t.first_time<COALESCE(@visit_end,CONVERT(datetime2,'9999-12-31'))
            AND @first<COALESCE(t.last_time,CASE WHEN a.appointment_status_code='CANCELLED' AND NOT EXISTS(SELECT 1 FROM dbo.v_anchorage_queue q
                WHERE q.appointment_id=a.appointment_id AND q.left_anchorage_at IS NULL) THEN t.anchor_end END,CONVERT(datetime2,'9999-12-31')))
        THROW 52510,N'实际时间与同船相邻到访重叠，不能同时出现在两次到访中。',1;
    -- Capacity changes only at entry/exit boundaries. Check every entry inside each affected stay, not just the edited instant.
    IF EXISTS(SELECT 1 FROM dbo.v_anchorage_queue target JOIN dbo.anchorage an ON an.anchorage_id=target.anchorage_id
        CROSS APPLY(SELECT target.entered_anchorage_at instant UNION SELECT q.entered_anchorage_at FROM dbo.v_anchorage_queue q
            WHERE q.anchorage_id=target.anchorage_id AND q.entered_anchorage_at>=target.entered_anchorage_at
                AND q.entered_anchorage_at<COALESCE(target.left_anchorage_at,CONVERT(datetime2,'9999-12-31'))) boundary
        WHERE target.appointment_id=@appointment_id AND (SELECT COUNT(*) FROM dbo.v_anchorage_queue occupied
            WHERE occupied.anchorage_id=target.anchorage_id AND occupied.entered_anchorage_at<=boundary.instant
                AND (occupied.left_anchorage_at IS NULL OR occupied.left_anchorage_at>boundary.instant))>an.capacity_vessel_count)
        THROW 52511,N'更正后的锚泊区间超过锚地容量。',1;
END;
GO
CREATE OR ALTER PROCEDURE dbo.usp_operate_port_event
    @appointment_id bigint,@operator_id bigint,@request_key uniqueidentifier,@expected_snapshot varchar(64),
    @action varchar(30),@event_time datetime2(7),@reason nvarchar(max),@event_id bigint=NULL,
    @executed_revision_id bigint=NULL,@home_port_code varchar(10)='SH-YS'
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int;
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52501,N'实际作业正在办理，请稍后读取最新记录。',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u WITH(UPDLOCK,HOLDLOCK) JOIN dbo.role r WITH(HOLDLOCK) ON r.role_code=u.role_code
            WHERE u.user_id=@operator_id AND u.status_code='ENABLED' AND r.status_code='ENABLED' AND u.role_code IN ('ADMIN','DISPATCHER','RECORDER'))
            THROW 52502,N'当前账号没有实际作业登记权限。',1;
        SET @reason=LTRIM(RTRIM(COALESCE(@reason,N'')));
        IF @action IS NULL OR @action NOT IN ('PORT_ENTER','BERTHING','UNBERTHING','CORRECT_TIME') OR @request_key IS NULL
            OR @request_key='00000000-0000-0000-0000-000000000000' OR @expected_snapshot IS NULL OR LEN(@expected_snapshot)<>64
            OR @event_time IS NULL OR @event_time<>CONVERT(datetime2(0),@event_time)
            OR YEAR(@event_time) NOT BETWEEN 1900 AND 9998
            OR (@action='CORRECT_TIME' AND NULLIF(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(REPLACE(@reason,CHAR(9),''),CHAR(10),''),CHAR(13),''),N'　',''))),N'') IS NULL) OR DATALENGTH(@reason)>1000
            OR (@action='CORRECT_TIME' AND (@event_id IS NULL OR @executed_revision_id IS NOT NULL))
            OR (@action<>'CORRECT_TIME' AND @event_id IS NOT NULL)
            OR (@action='PORT_ENTER' AND @executed_revision_id IS NOT NULL)
            OR (@action IN ('BERTHING','UNBERTHING') AND @executed_revision_id IS NULL)
            THROW 52503,N'请检查请求标识、事件、时间和登记原因。',1;
        DECLARE @hash varchar(64)=CONVERT(varchar(64),HASHBYTES('SHA2_256',(SELECT @appointment_id appointment_id,@action action,
            @event_time event_time,@event_id event_id,@executed_revision_id revision_id,@reason reason,@expected_snapshot snapshot,@home_port_code port
            FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER)),2),@saved nvarchar(max),@snapshot varchar(64),@result nvarchar(max),@before nvarchar(max),@type varchar(30);
        SELECT @saved=new_data_json FROM dbo.audit_log WHERE table_name='port_event' AND operator_id=@operator_id
            AND JSON_VALUE(new_data_json,'$.operation_key')=CONVERT(varchar(36),@request_key);
        IF @saved IS NOT NULL
        BEGIN
            IF JSON_VALUE(@saved,'$.request_hash')<>@hash THROW 52504,N'此请求标识已用于其他内容，请先核对原请求。',1;
            COMMIT;
            SELECT JSON_MODIFY(JSON_QUERY(@saved,'$.result'),'$.Replayed',CAST(1 AS bit)); RETURN;
        END;
        IF NOT EXISTS(SELECT 1 FROM dbo.fn_operation_visits(@home_port_code) WHERE appointment_id=@appointment_id)
            THROW 52505,N'本港到访不存在或没有可追溯事实。',1;
        EXEC dbo.usp_operation_snapshot @appointment_id,@snapshot OUTPUT;
        IF @snapshot<>@expected_snapshot THROW 52506,N'预约、计划或事实已变化，请读取最新记录后重新预览。',1;
        IF @event_time>SYSUTCDATETIME() THROW 52507,N'实际时间不能在未来。',1;
        -- 更正只改原事件时间，随后在提交前重验整次到访和相邻占用。
        IF @action='CORRECT_TIME'
        BEGIN
            SELECT @type=e.event_type_code,@before=(SELECT pe.* FROM dbo.port_event pe WHERE pe.event_id=e.event_id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)
                FROM dbo.v_port_event e WHERE e.event_id=@event_id AND e.appointment_id=@appointment_id;
            IF @type IS NULL THROW 52505,N'该实际事件不属于所选到访。',1;
            IF EXISTS(SELECT 1 FROM dbo.port_event WHERE event_id=@event_id AND @event_time=event_time)
                THROW 52507,N'更正时间须与原时间不同。',1;
            UPDATE dbo.port_event SET event_time=@event_time WHERE event_id=@event_id;
        END
        ELSE
        BEGIN
            IF NOT EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
                JOIN dbo.ship s ON s.ship_id=c.ship_id WHERE a.appointment_id=@appointment_id AND a.appointment_status_code='APPROVED'
                    AND c.call_status_code IN ('PLANNED','IN_PROGRESS') AND (s.status_code='ACTIVE' OR @action='UNBERTHING'))
                OR NOT EXISTS(SELECT 1 FROM dbo.port WHERE port_code=@home_port_code AND (status_code='ENABLED' OR @action='UNBERTHING'))
                THROW 52512,N'预约、到访或基础资料状态已变化，请重新核对。',1;
            IF NOT EXISTS(SELECT 1 FROM dbo.fn_operation_visits(@home_port_code) WHERE appointment_id=@appointment_id AND task_code=@action)
                THROW 52512,N'前置条件已变化，请先完成离锚或确认计划，并按下一项任务登记。',1;
            IF @action='BERTHING' AND NOT EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
                JOIN dbo.ship s ON s.ship_id=c.ship_id JOIN dbo.berth_plan_revision r ON r.revision_id=@executed_revision_id
                JOIN dbo.berth b ON b.berth_id=r.berth_id JOIN dbo.terminal t ON t.terminal_id=b.terminal_id JOIN dbo.port p ON p.port_id=t.port_id
                JOIN dbo.berth_ship_type bt ON bt.berth_id=b.berth_id AND bt.ship_type_item_id=s.ship_type_item_id
                JOIN dbo.dictionary_item d ON d.dictionary_item_id=s.ship_type_item_id
                WHERE a.appointment_id=@appointment_id AND s.status_code='ACTIVE' AND b.status_code='AVAILABLE' AND t.status_code='AVAILABLE'
                    AND p.port_code=@home_port_code AND p.status_code='ENABLED' AND bt.relation_status='ENABLED' AND d.dictionary_type='SHIP_TYPE' AND d.is_enabled=1
                    AND b.length_m>=s.length_m AND b.max_draft_m>=a.declared_draft_m AND s.max_draft_m>=a.declared_draft_m
                    AND (b.max_dwt IS NULL OR b.max_dwt>=s.deadweight_t))
                THROW 52512,N'泊位设施已停用或船型、尺度、吃水、载重条件已变化，请重新核对。',1;
            IF @action='PORT_ENTER'
                EXEC dbo.usp_record_port_entry @appointment_id,@event_time,@operator_id,@reason,@return_result=0;
            ELSE
                EXEC dbo.usp_record_berth_event @appointment_id,@action,@event_time,@executed_revision_id,@operator_id,@reason,@return_result=0;
            SELECT @event_id=event_id FROM dbo.v_port_event WHERE appointment_id=@appointment_id AND event_type_code=@action;
            SET @type=@action;
        END;
        EXEC dbo.usp_validate_operation_facts @appointment_id;
        SET @result=(SELECT CONVERT(varchar(20),@appointment_id) AppointmentId,CONVERT(varchar(20),@event_id) EventId,
            @type EventTypeCode,TODATETIMEOFFSET(CONVERT(datetime2(0),@event_time),'+00:00') EventTime,@action Action,CAST(0 AS bit) Replayed FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
        INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
        VALUES('port_event',CONVERT(varchar(100),@event_id),'UPDATE',@before,
            (SELECT @request_key operation_key,@hash request_hash,@action operation_action,@reason reason,@appointment_id appointment_id,
                @type event_type_code,@event_time event_time,JSON_QUERY(@result) result FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),@operator_id);
        COMMIT;
        SELECT @result Payload;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0 ROLLBACK;
        THROW;
    END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.usp_get_operation_receipt @request_key uniqueidentifier,@operator_id bigint,@home_port_code varchar(10)='SH-YS'
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int,@result nvarchar(max);
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52501,N'正在办理，请稍后核对。',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u JOIN dbo.role r ON r.role_code=u.role_code WHERE u.user_id=@operator_id
            AND u.status_code='ENABLED' AND r.status_code='ENABLED' AND u.role_code IN ('ADMIN','DISPATCHER','RECORDER')) THROW 52502,N'当前账号没有核对权限。',1;
        SELECT @result=JSON_QUERY(l.new_data_json,'$.result') FROM dbo.audit_log l
        WHERE l.table_name='port_event' AND l.operator_id=@operator_id AND JSON_VALUE(l.new_data_json,'$.operation_key')=CONVERT(varchar(36),@request_key)
            AND EXISTS(SELECT 1 FROM dbo.fn_operation_visits(@home_port_code) v WHERE v.appointment_id=TRY_CONVERT(bigint,JSON_VALUE(l.new_data_json,'$.appointment_id')));
        COMMIT;
        IF @result IS NOT NULL SELECT JSON_MODIFY(@result,'$.Replayed',CAST(1 AS bit));
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0 ROLLBACK;
        THROW;
    END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.usp_query_operations
    @mode varchar(10),@home_port_code varchar(10)='SH-YS',@appointment_id bigint=NULL,
    @keyword nvarchar(100)=N'',@task varchar(30)='',@page int=1,@page_size int=20
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int,@payload nvarchar(max),@snapshot varchar(64);
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52501,N'正在办理，请稍后读取。',1;
        IF @mode='resources'
        BEGIN
            SET @payload=(SELECT CONVERT(varchar(20),b.berth_id) BerthId,b.berth_name BerthName,b.status_code StatusCode,
                CONVERT(varchar(20),e.appointment_id) AppointmentId,s.ship_name ShipName,TODATETIMEOFFSET(e.event_time,'+00:00') BerthedAt,
                TODATETIMEOFFSET(current_plan.planned_unberthing_at,'+00:00') PlannedUnberthingAt
                FROM dbo.berth b JOIN dbo.terminal t ON t.terminal_id=b.terminal_id JOIN dbo.port p ON p.port_id=t.port_id
                OUTER APPLY(SELECT x.appointment_id,x.event_time FROM dbo.v_port_event x JOIN dbo.berth_plan_revision r ON r.revision_id=x.executed_revision_id
                    WHERE r.berth_id=b.berth_id AND x.event_type_code='BERTHING' AND NOT EXISTS(SELECT 1 FROM dbo.v_port_event ended
                        WHERE ended.appointment_id=x.appointment_id AND ended.event_type_code='UNBERTHING')) e
                LEFT JOIN dbo.arrival_appointment a ON a.appointment_id=e.appointment_id LEFT JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
                LEFT JOIN dbo.ship s ON s.ship_id=c.ship_id LEFT JOIN dbo.v_current_berth_plan current_plan ON current_plan.appointment_id=a.appointment_id
                WHERE p.port_code=@home_port_code ORDER BY b.berth_code FOR JSON PATH,INCLUDE_NULL_VALUES);
        END
        ELSE
        BEGIN
            IF @page<1 OR @page_size<1 OR @page_size>100 OR @task NOT IN ('','ANCHORAGE_LEAVE','PORT_ENTER','BERTHING','UNBERTHING','COMPLETED','NEEDS_PLAN','CLOSED')
                THROW 52503,N'查询条件无效。',1;
            SELECT CONVERT(varchar(20),appointment_id) AppointmentId,appointment_no AppointmentNo,CONVERT(varchar(20),port_call_id) PortCallId,
                call_no CallNo,CONVERT(varchar(20),ship_id) ShipId,ship_name ShipName,appointment_status_code AppointmentStatusCode,task_code TaskCode,
                TODATETIMEOFFSET(requested_arrival_at,'+00:00') RequestedArrivalAt,plan_status_code PlanStatusCode,
                CONVERT(varchar(20),berth_plan_id) BerthPlanId,CONVERT(varchar(20),current_revision_id) CurrentRevisionId,
                CONVERT(varchar(20),executed_revision_id) ExecutedRevisionId,CONVERT(varchar(20),berth_id) BerthId,berth_name BerthName,
                TODATETIMEOFFSET(planned_berthing_at,'+00:00') PlannedBerthingAt,TODATETIMEOFFSET(planned_unberthing_at,'+00:00') PlannedUnberthingAt,
                TODATETIMEOFFSET(port_entered_at,'+00:00') PortEnteredAt,TODATETIMEOFFSET(berthed_at,'+00:00') BerthedAt,
                TODATETIMEOFFSET(unberthed_at,'+00:00') UnberthedAt,CONVERT(varchar(20),queue_entry_id) QueueEntryId,anchorage_name AnchorageName
                INTO #visits FROM dbo.fn_operation_visits(@home_port_code)
                WHERE (@mode<>'detail' OR appointment_id=@appointment_id)
                    AND (@mode='detail' OR ((@task='' OR task_code=@task) AND (@keyword=N'' OR CHARINDEX(@keyword,ship_name)>0
                        OR CHARINDEX(@keyword,appointment_no)>0 OR CHARINDEX(@keyword,call_no)>0)));
            IF @mode='list'
                -- 先显示可直接登记的任务，再显示待安排/离锚及历史；同类按申请时间与主键稳定分页。
                SET @payload=(SELECT @page Page,@page_size PageSize,(SELECT COUNT_BIG(*) FROM #visits) TotalCount,
                    JSON_QUERY(COALESCE((SELECT * FROM #visits ORDER BY CASE TaskCode
                        WHEN 'UNBERTHING' THEN 0 WHEN 'BERTHING' THEN 1 WHEN 'PORT_ENTER' THEN 2
                        WHEN 'NEEDS_PLAN' THEN 3 WHEN 'ANCHORAGE_LEAVE' THEN 4 WHEN 'CLOSED' THEN 5 ELSE 6 END,
                        RequestedArrivalAt,CONVERT(bigint,AppointmentId)
                        OFFSET CONVERT(bigint,(@page-1))*@page_size ROWS FETCH NEXT @page_size ROWS ONLY FOR JSON PATH,INCLUDE_NULL_VALUES),N'[]')) Items FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
            ELSE IF @mode='detail' AND EXISTS(SELECT 1 FROM #visits)
            BEGIN
                EXEC dbo.usp_operation_snapshot @appointment_id,@snapshot OUTPUT;
                SET @payload=(SELECT JSON_QUERY((SELECT * FROM #visits FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER)) Visit,@snapshot Snapshot,
                    (SELECT CONVERT(varchar(20),MAX(r.revision_id)) FROM dbo.berth_plan p JOIN dbo.berth_plan_revision r ON r.berth_plan_id=p.berth_plan_id WHERE p.appointment_id=@appointment_id) LatestRevisionId,
                    JSON_QUERY((SELECT CONVERT(varchar(20),e.event_id) EventId,e.event_type_code EventTypeCode,TODATETIMEOFFSET(e.event_time,'+00:00') EventTime,
                        CONVERT(varchar(20),e.queue_entry_id) QueueEntryId,CONVERT(varchar(20),e.executed_revision_id) ExecutedRevisionId,u.display_name RecordedByName,raw.remark Remark
                        FROM dbo.v_port_event e JOIN dbo.port_event raw ON raw.event_id=e.event_id LEFT JOIN dbo.user_account u ON u.user_id=e.recorded_by
                        WHERE e.appointment_id=@appointment_id ORDER BY e.event_time,e.event_id FOR JSON PATH,INCLUDE_NULL_VALUES)) Events,
                    JSON_QUERY((SELECT x.[Key],x.Kind,TODATETIMEOFFSET(x.[Time],'+00:00') [Time],x.Label,x.EventId,x.QueueEntryId,x.RevisionId,x.ActorName FROM (
                        SELECT CONCAT('event-',e.event_id) [Key],e.event_type_code Kind,e.event_time [Time],
                            CONVERT(nvarchar(200),CASE e.event_type_code WHEN 'ANCHORAGE_ENTER' THEN N'入锚' WHEN 'ANCHORAGE_LEAVE' THEN N'离锚' WHEN 'PORT_ENTER' THEN N'进港' WHEN 'BERTHING' THEN N'靠泊' ELSE N'离泊' END) Label,
                            CONVERT(varchar(20),e.event_id) EventId,CONVERT(varchar(20),e.queue_entry_id) QueueEntryId,CONVERT(varchar(20),e.executed_revision_id) RevisionId,u.display_name ActorName
                        FROM dbo.v_port_event e LEFT JOIN dbo.user_account u ON u.user_id=e.recorded_by WHERE e.appointment_id=@appointment_id
                        UNION ALL SELECT CONCAT('confirmation-',r.revision_id),'PLAN_CONFIRMED',r.confirmed_at,CONCAT(N'确认泊位计划 · 第',r.version_no,N'版'),NULL,NULL,CONVERT(varchar(20),r.revision_id),u.display_name
                        FROM dbo.berth_plan p JOIN dbo.berth_plan_revision r ON r.berth_plan_id=p.berth_plan_id LEFT JOIN dbo.user_account u ON u.user_id=r.confirmed_by
                        WHERE p.appointment_id=@appointment_id AND r.confirmed_at IS NOT NULL
                        UNION ALL SELECT CONCAT('submitted-',a.appointment_id),'SUBMITTED',a.submitted_at,N'申请提交',NULL,NULL,NULL,submitter.display_name
                        FROM dbo.arrival_appointment a
                        -- 后续审核快照也保留submitted_at，只有定义本次提交的审计才能确定提交人。
                        OUTER APPLY(SELECT TOP(1) l.operator_id FROM dbo.audit_log l
                            WHERE l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),a.appointment_id)
                                AND TRY_CONVERT(datetime2(0),JSON_VALUE(l.new_data_json,'$.submitted_at'))=a.submitted_at
                                AND (l.operation_type='INSERT' OR JSON_VALUE(l.old_data_json,'$.submitted_at') IS NULL
                                    OR TRY_CONVERT(datetime2(0),JSON_VALUE(l.old_data_json,'$.submitted_at'))<>a.submitted_at
                                    OR (JSON_VALUE(l.new_data_json,'$.appointment_status_code')='PENDING'
                                        AND COALESCE(JSON_VALUE(l.old_data_json,'$.appointment_status_code'),'')<>'PENDING'))
                            ORDER BY l.audit_id DESC) submission
                        LEFT JOIN dbo.user_account submitter ON submitter.user_id=submission.operator_id
                        WHERE a.appointment_id=@appointment_id AND a.submitted_at IS NOT NULL
                        UNION ALL SELECT CONCAT('reviewed-',a.appointment_id),'REVIEWED',a.reviewed_at,
                            CASE WHEN a.appointment_status_code='REJECTED' THEN N'审核驳回'
                                WHEN a.appointment_status_code IN ('APPROVED','COMPLETED') THEN N'审核批准' ELSE N'审核完成' END,NULL,NULL,NULL,u.display_name
                        FROM dbo.arrival_appointment a LEFT JOIN dbo.user_account u ON u.user_id=a.reviewed_by WHERE a.appointment_id=@appointment_id AND a.reviewed_at IS NOT NULL
                        UNION ALL SELECT CONCAT('history-review-',l.audit_id),'REVIEWED',TRY_CONVERT(datetime2,JSON_VALUE(l.old_data_json,'$.reviewed_at')),
                            CONCAT(N'历史审核 · ',CASE JSON_VALUE(l.old_data_json,'$.appointment_status_code') WHEN 'REJECTED' THEN N'驳回' ELSE N'批准' END),NULL,NULL,NULL,u.display_name
                        FROM dbo.audit_log l LEFT JOIN dbo.user_account u ON u.user_id=TRY_CONVERT(bigint,JSON_VALUE(l.old_data_json,'$.reviewed_by'))
                        WHERE l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),@appointment_id)
                            AND (JSON_VALUE(l.new_data_json,'$.resubmission_key') IS NOT NULL OR JSON_VALUE(l.new_data_json,'$.lifecycle_action')='REAPPROVE')
                            AND TRY_CONVERT(datetime2,JSON_VALUE(l.old_data_json,'$.reviewed_at')) IS NOT NULL
                        UNION ALL SELECT CONCAT('history-submit-',l.audit_id),'SUBMITTED',TRY_CONVERT(datetime2,JSON_VALUE(l.old_data_json,'$.submitted_at')),N'历史申请提交',NULL,NULL,NULL,NULL
                        FROM dbo.audit_log l WHERE l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),@appointment_id)
                            AND (JSON_VALUE(l.new_data_json,'$.resubmission_key') IS NOT NULL OR JSON_VALUE(l.new_data_json,'$.lifecycle_action')='REAPPROVE')
                            AND TRY_CONVERT(datetime2,JSON_VALUE(l.old_data_json,'$.submitted_at')) IS NOT NULL
                    -- 事实时间精确到秒；同秒先提交、审核、确认，再按实际事件ID保留事实登记顺序。
                    ) x ORDER BY x.[Time],CASE x.Kind WHEN 'SUBMITTED' THEN 0 WHEN 'REVIEWED' THEN 1 WHEN 'PLAN_CONFIRMED' THEN 2 ELSE 3 END,
                        TRY_CONVERT(bigint,x.EventId),TRY_CONVERT(bigint,x.RevisionId),x.[Key] FOR JSON PATH,INCLUDE_NULL_VALUES)) Timeline,
                    JSON_QUERY((SELECT CONVERT(varchar(20),l.audit_id) AuditId,l.record_id EventId,JSON_VALUE(l.new_data_json,'$.event_type_code') EventTypeCode,
                        TODATETIMEOFFSET(TRY_CONVERT(datetime2,JSON_VALUE(l.old_data_json,'$.event_time')),'+00:00') BeforeTime,
                        TODATETIMEOFFSET(TRY_CONVERT(datetime2,JSON_VALUE(l.new_data_json,'$.event_time')),'+00:00') AfterTime,
                        JSON_VALUE(l.new_data_json,'$.reason') Reason,u.display_name ActorName,TODATETIMEOFFSET(l.operated_at,'+00:00') CorrectedAt
                        FROM dbo.audit_log l JOIN dbo.user_account u ON u.user_id=l.operator_id WHERE l.table_name='port_event'
                            AND JSON_VALUE(l.new_data_json,'$.operation_action')='CORRECT_TIME'
                            AND JSON_VALUE(l.new_data_json,'$.appointment_id')=CONVERT(varchar(20),@appointment_id)
                        ORDER BY l.audit_id DESC FOR JSON PATH,INCLUDE_NULL_VALUES)) Corrections,
                    JSON_QUERY((SELECT CONVERT(varchar(20),other.appointment_id) AppointmentId,s.ship_name ShipName,b.berth_name BerthName,
                        TODATETIMEOFFSET(r.planned_berthing_at,'+00:00') PlannedBerthingAt,TODATETIMEOFFSET(r.planned_unberthing_at,'+00:00') PlannedUnberthingAt
                        FROM dbo.v_port_event e JOIN dbo.berth_plan_revision executed ON executed.revision_id=e.executed_revision_id
                        JOIN dbo.berth_plan_revision r ON r.berth_id=executed.berth_id AND r.is_current=1 AND r.confirmed_at IS NOT NULL
                        JOIN dbo.berth_plan other ON other.berth_plan_id=r.berth_plan_id JOIN dbo.arrival_appointment a ON a.appointment_id=other.appointment_id
                        JOIN dbo.port_call c ON c.port_call_id=a.port_call_id JOIN dbo.ship s ON s.ship_id=c.ship_id JOIN dbo.berth b ON b.berth_id=r.berth_id
                        OUTER APPLY(SELECT event_time FROM dbo.v_port_event ended WHERE ended.appointment_id=@appointment_id AND ended.event_type_code='UNBERTHING') ended
                        WHERE e.appointment_id=@appointment_id AND e.event_type_code='BERTHING' AND other.appointment_id<>@appointment_id
                            AND other.plan_status_code='CONFIRMED' AND r.planned_berthing_at<COALESCE(ended.event_time,SYSUTCDATETIME()) AND r.planned_unberthing_at>e.event_time
                        ORDER BY r.planned_berthing_at,other.appointment_id FOR JSON PATH,INCLUDE_NULL_VALUES)) ImpactedPlans
                    FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
            END;
        END;
        -- SQL Server can fold an empty correlated FOR JSON subquery to NULL. Collections are always arrays in the HTTP contract.
        IF @mode='resources' SET @payload=COALESCE(@payload,N'[]');
        IF @mode='detail' AND @payload IS NOT NULL
        BEGIN
            SET @payload=JSON_MODIFY(@payload,'$.Events',JSON_QUERY(COALESCE(JSON_QUERY(@payload,'$.Events'),N'[]')));
            SET @payload=JSON_MODIFY(@payload,'$.Timeline',JSON_QUERY(COALESCE(JSON_QUERY(@payload,'$.Timeline'),N'[]')));
            SET @payload=JSON_MODIFY(@payload,'$.Corrections',JSON_QUERY(COALESCE(JSON_QUERY(@payload,'$.Corrections'),N'[]')));
            SET @payload=JSON_MODIFY(@payload,'$.ImpactedPlans',JSON_QUERY(COALESCE(JSON_QUERY(@payload,'$.ImpactedPlans'),N'[]')));
        END;
        COMMIT;
        IF @payload IS NOT NULL SELECT @payload Payload;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0 ROLLBACK;
        THROW;
    END CATCH;
END;
GO
