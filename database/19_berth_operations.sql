/* 5B—5D：受控泊位办理入口。请求回执保存在既有追加审计，不增加关系。
   新库及升级均在04之后、09之前部署。旧过程只保留数据库所有者的历史种子兼容。 */
USE [PortQueue];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER FUNCTION dbo.fn_berth_recompilation(@appointment_id bigint)
RETURNS TABLE AS RETURN
SELECT CONVERT(bit,CASE WHEN aa.appointment_status_code='APPROVED' AND bp.plan_status_code='CANCELLED'
    AND pc.call_status_code IN ('PLANNED','IN_PROGRESS')
    AND EXISTS(SELECT 1 FROM dbo.audit_log a WHERE a.table_name='arrival_appointment'
        AND a.record_id=CONVERT(varchar(100),aa.appointment_id) AND JSON_VALUE(a.new_data_json,'$.lifecycle_action')='REAPPROVE'
        AND a.audit_id>COALESCE((SELECT MAX(l.audit_id) FROM dbo.audit_log l WHERE l.table_name='berth_plan'
            AND l.record_id=CONVERT(varchar(100),bp.berth_plan_id) AND JSON_VALUE(l.new_data_json,'$.operation_action')='CANCEL'),0))
    THEN 1 ELSE 0 END) CanRecompile
FROM dbo.arrival_appointment aa JOIN dbo.port_call pc ON pc.port_call_id=aa.port_call_id
LEFT JOIN dbo.berth_plan bp ON bp.appointment_id=aa.appointment_id
WHERE aa.appointment_id=@appointment_id;
GO
CREATE OR ALTER PROCEDURE dbo.usp_operate_berth_plan
    @action varchar(30), @appointment_id bigint, @request_key uniqueidentifier,
    @expected_current_revision_id bigint, @expected_latest_revision_id bigint, @operator_id bigint,
    @berth_id bigint=NULL, @planned_berthing_at datetime2(7)=NULL, @planned_unberthing_at datetime2(7)=NULL,
    @reason nvarchar(max)=NULL, @revision_id bigint=NULL, @home_port_code varchar(10)='SH-YS',
    @expected_plan_status_code varchar(30)=NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int;
        -- 确认和现场登记共用事务锁，避免两次检查都看到同一空档。
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52401,'Schedule is busy.',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u WITH(UPDLOCK,HOLDLOCK) JOIN dbo.role r WITH(HOLDLOCK) ON r.role_code=u.role_code
            WHERE u.user_id=@operator_id AND u.status_code='ENABLED' AND r.status_code='ENABLED' AND u.role_code IN ('ADMIN','DISPATCHER'))
            THROW 52402,'Berth operation requires an enabled administrator or dispatcher.',1;
        IF @action IS NULL OR @action NOT IN ('SAVE_DRAFT','SAVE_ADJUSTMENT','CONFIRM','CANCEL') OR @request_key IS NULL
            OR @request_key='00000000-0000-0000-0000-000000000000' OR @appointment_id IS NULL OR @appointment_id<=0
            OR @expected_current_revision_id<=0 OR @expected_latest_revision_id<=0
            THROW 52403,'Invalid berth request.',1;
        SET @reason=LTRIM(RTRIM(@reason));
        IF @action<>'CONFIRM' AND (NULLIF(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(REPLACE(@reason,CHAR(9),N''),CHAR(10),N''),CHAR(13),N''),N'　',N''))),N'') IS NULL OR DATALENGTH(@reason)>1000)
            THROW 52404,'A reason of at most 500 characters is required.',1;
        DECLARE @payload nvarchar(max)=(SELECT @action AS action,@appointment_id AS appointment_id,
            @expected_current_revision_id AS expected_current_revision_id,@expected_latest_revision_id AS expected_latest_revision_id,
            @berth_id AS berth_id,@planned_berthing_at AS planned_berthing_at,@planned_unberthing_at AS planned_unberthing_at,
            @reason AS reason,@revision_id AS revision_id,@home_port_code AS home_port_code FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
        -- 无计划的初建请求与历史回放沿用原摘要。已有计划的新操作须绑定预览时的状态。
        IF @expected_plan_status_code IS NOT NULL
            SET @payload=JSON_MODIFY(@payload,'$.expected_plan_status_code',@expected_plan_status_code);
        DECLARE @hash varchar(64)=CONVERT(varchar(64),HASHBYTES('SHA2_256',@payload),2),@saved nvarchar(max),@saved_actor bigint;
        SELECT @saved=new_data_json,@saved_actor=operator_id FROM dbo.audit_log
        WHERE table_name='berth_plan' AND JSON_VALUE(new_data_json,'$.request_key')=CONVERT(varchar(36),@request_key);
        IF @saved IS NOT NULL
        BEGIN
            IF @saved_actor<>@operator_id OR JSON_VALUE(@saved,'$.request_hash')<>@hash
                THROW 52405,'Request key belongs to different content or operator.',1;
            COMMIT TRANSACTION;
            SELECT JSON_MODIFY(JSON_QUERY(@saved,'$.result'),'$.Replayed',CAST(1 AS bit)) AS Payload;
            RETURN;
        END;
        DECLARE @plan bigint,@status varchar(30),@current bigint,@latest bigint,@version int,@now datetime2(0)=SYSUTCDATETIME(),
            @before nvarchar(max),@unchanged bit=0,@result nvarchar(max);
        IF NOT EXISTS(SELECT 1 FROM dbo.port WITH(HOLDLOCK) WHERE port_code=@home_port_code AND status_code='ENABLED')
            THROW 52406,'Home port is unavailable.',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.arrival_appointment a WITH(UPDLOCK,HOLDLOCK) JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
            WHERE a.appointment_id=@appointment_id AND a.appointment_status_code='APPROVED' AND c.call_status_code IN ('PLANNED','IN_PROGRESS'))
            THROW 52407,'An approved active visit is required.',1;
        SELECT @plan=berth_plan_id,@status=plan_status_code FROM dbo.berth_plan WITH(UPDLOCK,HOLDLOCK) WHERE appointment_id=@appointment_id;
        SELECT @current=revision_id FROM dbo.berth_plan_revision WHERE berth_plan_id=@plan AND is_current=1;
        SELECT TOP(1) @latest=revision_id,@version=version_no FROM dbo.berth_plan_revision WHERE berth_plan_id=@plan ORDER BY version_no DESC;
        IF @plan IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.berth_plan_revision r JOIN dbo.berth b ON b.berth_id=r.berth_id
            JOIN dbo.terminal t ON t.terminal_id=b.terminal_id JOIN dbo.port p ON p.port_id=t.port_id
            WHERE r.revision_id=@current AND p.port_code=@home_port_code)
            THROW 52408,'Plan does not belong to the home port.',1;
        IF (@status IS NULL AND @expected_plan_status_code IS NOT NULL)
            OR (@status IS NOT NULL AND (@expected_plan_status_code IS NULL OR @expected_plan_status_code<>@status))
            OR ISNULL(@current,0)<>ISNULL(@expected_current_revision_id,0) OR ISNULL(@latest,0)<>ISNULL(@expected_latest_revision_id,0)
            THROW 52409,'Plan status, current or latest version has changed.',1;
        DECLARE @recompile bit=0;
        IF @action='SAVE_DRAFT' AND @status='CANCELLED' AND EXISTS(
            SELECT 1 FROM dbo.fn_berth_recompilation(@appointment_id) WHERE CanRecompile=1)
            SET @recompile=1;
        IF @action='SAVE_DRAFT' AND @status IS NOT NULL AND @status<>'DRAFT' AND @recompile=0
            THROW 52410,'Only new or draft plans can save a draft.',1;
        IF @action='SAVE_ADJUSTMENT' AND (@status IS NULL OR @status NOT IN ('CONFIRMED','EXECUTING'))
            THROW 52410,'Only confirmed or executing plans can save an adjustment.',1;
        IF @action='CONFIRM'
        BEGIN
            IF @plan IS NULL OR @status NOT IN ('DRAFT','CONFIRMED','EXECUTING') OR @revision_id IS NULL OR @revision_id<>@latest
                THROW 52410,'Only the latest active candidate can be confirmed.',1;
            IF EXISTS(SELECT 1 FROM dbo.berth_plan_revision WHERE revision_id=@revision_id AND confirmed_at IS NOT NULL)
                SET @unchanged=1;
            SELECT @berth_id=berth_id,@planned_berthing_at=planned_berthing_at,@planned_unberthing_at=planned_unberthing_at
            FROM dbo.berth_plan_revision WHERE revision_id=@revision_id;
        END;
        IF @action IN ('SAVE_DRAFT','SAVE_ADJUSTMENT') AND @recompile=0 AND EXISTS(SELECT 1 FROM dbo.berth_plan_revision WHERE revision_id=@latest
            AND berth_id=@berth_id AND planned_berthing_at=@planned_berthing_at AND planned_unberthing_at=@planned_unberthing_at AND revision_reason=@reason)
            SET @unchanged=1;
        IF @action IN ('SAVE_DRAFT','SAVE_ADJUSTMENT','CONFIRM') AND @unchanged=0
        BEGIN
            IF @planned_berthing_at IS NULL OR @planned_unberthing_at IS NULL OR @planned_unberthing_at<=@planned_berthing_at
                OR YEAR(@planned_berthing_at) NOT BETWEEN 1900 AND 9998 OR YEAR(@planned_unberthing_at) NOT BETWEEN 1900 AND 9998
                OR DATEPART(nanosecond,@planned_berthing_at)<>0 OR DATEPART(nanosecond,@planned_unberthing_at)<>0
                THROW 52411,'Plan times must be whole seconds and end after start.',1;
            IF NOT EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
                JOIN dbo.ship s ON s.ship_id=c.ship_id JOIN dbo.berth b ON b.berth_id=@berth_id
                JOIN dbo.terminal t ON t.terminal_id=b.terminal_id JOIN dbo.port p ON p.port_id=t.port_id
                JOIN dbo.berth_ship_type bt ON bt.berth_id=b.berth_id AND bt.ship_type_item_id=s.ship_type_item_id
                JOIN dbo.dictionary_item d ON d.dictionary_item_id=s.ship_type_item_id
                WHERE a.appointment_id=@appointment_id AND s.status_code='ACTIVE' AND b.status_code='AVAILABLE' AND t.status_code='AVAILABLE'
                  AND p.port_code=@home_port_code AND p.status_code='ENABLED' AND b.length_m>=s.length_m
                  AND b.max_draft_m>=a.declared_draft_m AND s.max_draft_m>=a.declared_draft_m
                  AND (b.max_dwt IS NULL OR (s.deadweight_t IS NOT NULL AND b.max_dwt>=s.deadweight_t))
                  AND bt.relation_status='ENABLED' AND d.dictionary_type='SHIP_TYPE' AND d.is_enabled=1)
                THROW 52412,'Berth resource or ship compatibility check failed.',1;
            IF @status='EXECUTING' AND (NOT EXISTS(SELECT 1 FROM dbo.berth_plan_revision r WHERE r.revision_id=@current
                    AND r.berth_id=@berth_id AND r.planned_berthing_at=@planned_berthing_at AND @planned_unberthing_at>r.planned_unberthing_at)
                    OR @planned_unberthing_at<=@now)
                THROW 52413,'Executing plans can only extend future departure without changing berth or start.',1;
        END;
        IF @action IN ('SAVE_DRAFT','SAVE_ADJUSTMENT')
        BEGIN
            IF @recompile=0 AND EXISTS(SELECT 1 FROM dbo.berth_plan_revision WHERE revision_id=@latest AND berth_id=@berth_id
                AND planned_berthing_at=@planned_berthing_at AND planned_unberthing_at=@planned_unberthing_at AND revision_reason=@reason)
            BEGIN
                SET @revision_id=@latest; SET @unchanged=1;
            END
            ELSE
            BEGIN
                IF @version=2147483647 THROW 52410,'Plan version is exhausted.',1;
                IF @plan IS NULL
                BEGIN
                    INSERT dbo.berth_plan(appointment_id,plan_status_code) VALUES(@appointment_id,'DRAFT');
                    SET @plan=SCOPE_IDENTITY(); SET @status='DRAFT';
                    INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
                    VALUES('berth_plan',CONVERT(varchar(100),@plan),'INSERT',(SELECT * FROM dbo.berth_plan WHERE berth_plan_id=@plan FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
                END;
                IF @recompile=1 SET @status='DRAFT';
                IF @status='DRAFT' AND @current IS NOT NULL
                BEGIN
                    SET @before=(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@current FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
                    UPDATE dbo.berth_plan_revision SET is_current=0 WHERE revision_id=@current;
                    INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
                    VALUES('berth_plan_revision',CONVERT(varchar(100),@current),'UPDATE',@before,
                        (SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@current FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
                END;
                SET @version=ISNULL(@version,0)+1;
                INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,is_current)
                VALUES(@plan,@version,@berth_id,@planned_berthing_at,@planned_unberthing_at,@reason,@operator_id,CASE WHEN @status='DRAFT' THEN 1 ELSE 0 END);
                SET @revision_id=SCOPE_IDENTITY();
                IF @status='DRAFT' SET @current=@revision_id;
                INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@revision_id),'INSERT',
                    (SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision_id FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
            END;
        END;
        -- 草稿只保存意图；确认才检查其他正式窗口。首尾相接允许交接，所以用严格不等号。
        IF @action='CONFIRM' AND @unchanged=0
        BEGIN
            DECLARE @conflict nvarchar(2048);
            SELECT TOP(1) @conflict=CONCAT(N'泊位与预约 ',a.appointment_no,N' 的正式窗口重叠。')
            FROM dbo.berth_plan_revision r JOIN dbo.berth_plan p ON p.berth_plan_id=r.berth_plan_id
            JOIN dbo.arrival_appointment a ON a.appointment_id=p.appointment_id
            WHERE r.berth_id=@berth_id AND r.is_current=1 AND p.plan_status_code IN ('CONFIRMED','EXECUTING')
                AND p.berth_plan_id<>@plan AND r.planned_berthing_at<@planned_unberthing_at AND r.planned_unberthing_at>@planned_berthing_at;
            IF @conflict IS NOT NULL THROW 52414,@conflict,1;
            -- 确认排期只核对已发生的占用；未来计划不释放前船，靠泊登记仍按完整实际区间互斥。
            SELECT TOP(1) @conflict=CONCAT(N'预约 ',a.appointment_no,N' 的实际靠泊占用与此时段冲突，请核对实际离泊。')
            FROM dbo.v_port_event e JOIN dbo.berth_plan_revision r ON r.revision_id=e.executed_revision_id
            JOIN dbo.arrival_appointment a ON a.appointment_id=e.appointment_id
            OUTER APPLY(SELECT TOP(1) event_time FROM dbo.v_port_event u WHERE u.event_type_code='UNBERTHING'
                AND u.executed_revision_id=e.executed_revision_id AND u.appointment_id=e.appointment_id ORDER BY event_time) finish
            WHERE e.event_type_code='BERTHING' AND e.appointment_id<>@appointment_id AND r.berth_id=@berth_id
                AND e.event_time<@planned_unberthing_at AND (finish.event_time>@planned_berthing_at
                    OR (finish.event_time IS NULL AND @planned_berthing_at<=SYSUTCDATETIME()));
            IF @conflict IS NOT NULL THROW 52415,@conflict,1;
            IF @current<>@revision_id
            BEGIN
                SET @before=(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@current FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
                UPDATE dbo.berth_plan_revision SET is_current=0 WHERE revision_id=@current;
                INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@current),'UPDATE',@before,
                    (SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@current FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
            END;
            SET @before=(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision_id FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
            UPDATE dbo.berth_plan_revision SET is_current=1,confirmed_by=@operator_id,confirmed_at=@now WHERE revision_id=@revision_id;
            INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
            VALUES('berth_plan_revision',CONVERT(varchar(100),@revision_id),'UPDATE',@before,
                (SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision_id FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
            SET @current=@revision_id;
            SET @status=CASE WHEN @status='EXECUTING' THEN 'EXECUTING' ELSE 'CONFIRMED' END;
        END;
        IF @action='CANCEL'
        BEGIN
            IF @plan IS NULL OR @status NOT IN ('DRAFT','CONFIRMED') OR EXISTS(SELECT 1 FROM dbo.v_port_event WHERE appointment_id=@appointment_id AND event_type_code='BERTHING')
                THROW 52416,'Only unexecuted draft or confirmed plans can be cancelled.',1;
            SET @status='CANCELLED'; SET @revision_id=@current;
            SELECT @version=version_no FROM dbo.berth_plan_revision WHERE revision_id=@current;
        END;
        SET @before=(SELECT * FROM dbo.berth_plan WHERE berth_plan_id=@plan FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
        IF @unchanged=0
            UPDATE dbo.berth_plan SET plan_status_code=@status,updated_at=@now,
                cancelled_at=CASE WHEN @action='CANCEL' THEN @now WHEN @recompile=1 THEN NULL ELSE cancelled_at END,
                cancel_reason=CASE WHEN @action='CANCEL' THEN @reason WHEN @recompile=1 THEN NULL ELSE cancel_reason END WHERE berth_plan_id=@plan;
        IF @action IN ('CONFIRM','CANCEL') AND @unchanged=0
        BEGIN
            DECLARE @queue bigint,@target varchar(30)=CASE WHEN @action='CONFIRM' THEN 'ASSIGNED' ELSE 'WAITING' END;
            SELECT @queue=queue_entry_id FROM dbo.v_anchorage_queue WHERE appointment_id=@appointment_id
                AND queue_status_code IN ('WAITING','ASSIGNED') AND entered_anchorage_at IS NOT NULL AND left_anchorage_at IS NULL;
            IF @queue IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry WHERE queue_entry_id=@queue AND queue_status_code<>@target)
            BEGIN
                DECLARE @queue_before nvarchar(max)=(SELECT * FROM dbo.anchorage_queue_entry WHERE queue_entry_id=@queue FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
                UPDATE dbo.anchorage_queue_entry SET queue_status_code=@target WHERE queue_entry_id=@queue;
                INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
                VALUES('anchorage_queue_entry',CONVERT(varchar(100),@queue),'UPDATE',@queue_before,
                    (SELECT * FROM dbo.anchorage_queue_entry WHERE queue_entry_id=@queue FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
            END;
        END;
        SET @result=(SELECT CONVERT(varchar(20),@appointment_id) AS AppointmentId,CONVERT(varchar(20),@plan) AS BerthPlanId,
            CONVERT(varchar(20),@revision_id) AS RevisionId,CONVERT(varchar(20),@current) AS CurrentRevisionId,@status AS PlanStatusCode,
            @version AS VersionNo,CAST(0 AS bit) AS Replayed,@unchanged AS Unchanged FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
        INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
        VALUES('berth_plan',CONVERT(varchar(100),@plan),'UPDATE',@before,
            (SELECT p.*,CONVERT(varchar(36),@request_key) AS request_key,@hash AS request_hash,@action AS operation_action,
                @home_port_code AS home_port_code,JSON_QUERY(@result) AS result FROM dbo.berth_plan p WHERE berth_plan_id=@plan FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
        COMMIT TRANSACTION;
        SELECT @result AS Payload;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.usp_get_berth_request
    @request_key uniqueidentifier,@operator_id bigint,@home_port_code varchar(10)='SH-YS'
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        -- 核对必须等在途写入提交/回滚后再判断不存在；共享锁允许多个只读核对并行。
        DECLARE @lock int,@result nvarchar(max);
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52401,'Schedule is busy.',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u WITH(HOLDLOCK) JOIN dbo.role r WITH(HOLDLOCK) ON r.role_code=u.role_code WHERE u.user_id=@operator_id
            AND u.status_code='ENABLED' AND r.status_code='ENABLED' AND u.role_code IN ('ADMIN','DISPATCHER'))
            THROW 52402,'Berth request lookup requires an enabled administrator or dispatcher.',1;
        SELECT @result=JSON_MODIFY(JSON_QUERY(new_data_json,'$.result'),'$.Replayed',CAST(1 AS bit))
        FROM dbo.audit_log WHERE table_name='berth_plan' AND operator_id=@operator_id
            AND JSON_VALUE(new_data_json,'$.request_key')=CONVERT(varchar(36),@request_key)
            AND JSON_VALUE(new_data_json,'$.home_port_code')=@home_port_code;
        COMMIT TRANSACTION;
        IF @result IS NOT NULL SELECT @result AS Payload;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO
