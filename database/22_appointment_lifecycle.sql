/* 预约后续办理：同一事务处理撤销或变更重审的队列、计划和审计。
   预览版本覆盖关联业务；回执只读且与提交序列化。依赖04、14、19，部署后执行09授权。 */
USE [PortQueue];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER FUNCTION dbo.fn_appointment_lifecycle_impact(@id bigint)
RETURNS TABLE AS RETURN
SELECT CONVERT(varchar(20),a.appointment_id) AppointmentId,a.appointment_status_code AppointmentStatusCode,
    CONVERT(varchar(20),ver.audit_id) OperationVersion,
    CONVERT(bit, CASE WHEN eligible.ok=1 AND a.appointment_status_code IN ('DRAFT','PENDING','REJECTED','APPROVED') THEN 1 ELSE 0 END) CanCancel,
    CONVERT(bit, CASE WHEN eligible.ok=1 AND a.appointment_status_code='APPROVED' THEN 1 ELSE 0 END) CanRequestReapproval,
    CONVERT(bit,ev.entered) HasActualPortEntry,CONVERT(bit,CASE WHEN q.entered_anchorage_at IS NOT NULL AND q.left_anchorage_at IS NULL THEN 1 ELSE 0 END) IsAtAnchorage,
    (SELECT TOP(1) JSON_VALUE(l.new_data_json,'$.lifecycle_reason') FROM dbo.audit_log l
        WHERE l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),a.appointment_id)
            AND JSON_VALUE(l.new_data_json,'$.lifecycle_action')='CANCEL' ORDER BY l.audit_id DESC) CancellationReason,
    q.queue_position QueuePosition,p.plan_status_code PlanStatusCode,r.version_no CurrentVersionNo,b.berth_name BerthName,
    TODATETIMEOFFSET(r.planned_berthing_at,'+00:00') PlannedBerthingAt,TODATETIMEOFFSET(r.planned_unberthing_at,'+00:00') PlannedUnberthingAt
FROM dbo.arrival_appointment a JOIN dbo.port_call pc ON pc.port_call_id=a.port_call_id
LEFT JOIN dbo.berth_plan p ON p.appointment_id=a.appointment_id
LEFT JOIN dbo.berth_plan_revision r ON r.berth_plan_id=p.berth_plan_id AND r.is_current=1
LEFT JOIN dbo.berth b ON b.berth_id=r.berth_id
OUTER APPLY (SELECT TOP(1) x.* FROM dbo.v_anchorage_queue x WHERE x.appointment_id=a.appointment_id ORDER BY x.queue_entry_id DESC) q
CROSS APPLY (SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.v_port_event e WHERE e.appointment_id=a.appointment_id AND e.event_type_code IN ('PORT_ENTER','BERTHING','UNBERTHING')) THEN 1 ELSE 0 END entered) ev
CROSS APPLY (SELECT CASE WHEN ev.entered=0 AND pc.call_status_code IN ('PLANNED','IN_PROGRESS') AND ISNULL(p.plan_status_code,'') NOT IN ('EXECUTING','COMPLETED') THEN 1 ELSE 0 END ok) eligible
CROSS APPLY (SELECT COALESCE(MAX(l.audit_id),0) audit_id FROM dbo.audit_log l WHERE
    (l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),a.appointment_id))
    OR (l.table_name='port_call' AND l.record_id=CONVERT(varchar(100),pc.port_call_id))
    OR (l.table_name='anchorage_queue_entry' AND EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry x WHERE x.appointment_id=a.appointment_id AND l.record_id=CONVERT(varchar(100),x.queue_entry_id)))
    OR (l.table_name='port_event' AND EXISTS(SELECT 1 FROM dbo.v_port_event x WHERE x.appointment_id=a.appointment_id AND l.record_id=CONVERT(varchar(100),x.event_id)))
    OR (l.table_name='berth_plan' AND l.record_id=CONVERT(varchar(100),p.berth_plan_id))
    OR (l.table_name='berth_plan_revision' AND EXISTS(SELECT 1 FROM dbo.berth_plan_revision x WHERE x.berth_plan_id=p.berth_plan_id AND l.record_id=CONVERT(varchar(100),x.revision_id)))) ver
WHERE a.appointment_id=@id;
GO
CREATE OR ALTER PROCEDURE dbo.usp_get_appointment_lifecycle_receipt
    @appointment_id bigint,@operator_id bigint,@request_key uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int,@receipt bigint,@status varchar(30);
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52109,'Schedule busy.',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u WITH(HOLDLOCK) JOIN dbo.role r WITH(HOLDLOCK) ON r.role_code=u.role_code
            WHERE u.user_id=@operator_id AND u.status_code='ENABLED' AND r.status_code='ENABLED' AND u.role_code IN ('ADMIN','DISPATCHER'))
            THROW 52103,'Registration permission required.',1;
        SELECT @receipt=audit_id,@status=JSON_VALUE(new_data_json,'$.appointment_status_code')
        FROM dbo.audit_log WHERE table_name='arrival_appointment' AND record_id=CONVERT(varchar(100),@appointment_id)
            AND operator_id=@operator_id AND JSON_VALUE(new_data_json,'$.lifecycle_key')=CONVERT(varchar(36),@request_key);
        COMMIT;
        IF @receipt IS NOT NULL SELECT CONVERT(varchar(20),@appointment_id) AppointmentId,@status AppointmentStatusCode,
            CONVERT(varchar(20),@receipt) EditVersion,CONVERT(bit,1) Replayed;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0 ROLLBACK;
        THROW;
    END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.usp_operate_appointment_lifecycle
    @action varchar(12),@operator_id bigint,@appointment_id bigint,@expected_version bigint,
    @request_key uniqueidentifier,@reason nvarchar(max),@payload nvarchar(max)=NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int;
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52109,'Schedule busy.',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u WITH(UPDLOCK,HOLDLOCK) JOIN dbo.role r WITH(HOLDLOCK) ON r.role_code=u.role_code
            WHERE u.user_id=@operator_id AND u.status_code='ENABLED' AND r.status_code='ENABLED' AND u.role_code IN ('ADMIN','DISPATCHER'))
            THROW 52103,'Registration permission required.',1;
        SET @reason=LTRIM(RTRIM(@reason));
        IF @action IS NULL OR @action NOT IN ('CANCEL','REAPPROVE') OR @request_key IS NULL OR @request_key='00000000-0000-0000-0000-000000000000'
            OR @expected_version IS NULL OR @reason IS NULL OR DATALENGTH(@reason)>1000 OR LEN(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(@reason,CHAR(9),''),CHAR(10),''),CHAR(13),''))))=0
            OR (@action='CANCEL' AND @payload IS NOT NULL) OR (@action='REAPPROVE' AND (@payload IS NULL OR ISJSON(@payload)<>1))
            THROW 52100,'Invalid lifecycle request.',1;
        DECLARE @hash varchar(64)=CONVERT(varchar(64),HASHBYTES('SHA2_256',(SELECT @action action,@expected_version version,@reason reason,@payload payload FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER)),2),
            @receipt bigint,@actual_version bigint,@cancel bit,@reapprove bit,@call bigint,@now datetime2(0)=SYSUTCDATETIME(),
            @old nvarchar(max),@after nvarchar(max),@call_audit bigint,@edit bigint,@status varchar(30);
        SELECT @receipt=audit_id FROM dbo.audit_log WHERE table_name='arrival_appointment' AND JSON_VALUE(new_data_json,'$.lifecycle_key')=CONVERT(varchar(36),@request_key);
        IF @receipt IS NOT NULL
        BEGIN
            IF NOT EXISTS(SELECT 1 FROM dbo.audit_log WHERE audit_id=@receipt AND operator_id=@operator_id AND record_id=CONVERT(varchar(100),@appointment_id)
                AND JSON_VALUE(new_data_json,'$.request_hash')=@hash) THROW 52104,'Request key already used.',1;
            COMMIT;
            EXEC dbo.usp_get_appointment_lifecycle_receipt @appointment_id,@operator_id,@request_key;
            RETURN;
        END;
        SELECT @actual_version=CONVERT(bigint,OperationVersion),@cancel=CanCancel,@reapprove=CanRequestReapproval
            FROM dbo.fn_appointment_lifecycle_impact(@appointment_id);
        IF @actual_version IS NULL THROW 52101,'Appointment not found.',1;
        IF @actual_version<>@expected_version THROW 52113,'Visit or linked arrangements changed.',1;
        IF (@action='CANCEL' AND @cancel=0) OR (@action='REAPPROVE' AND @reapprove=0) THROW 52114,'Lifecycle operation no longer available.',1;
        SELECT @call=port_call_id FROM dbo.arrival_appointment WHERE appointment_id=@appointment_id;
        SET @old=(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@appointment_id FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
        IF @action='REAPPROVE'
        BEGIN
            SELECT @edit=COALESCE(MAX(audit_id),0) FROM dbo.audit_log WHERE
                (table_name='arrival_appointment' AND record_id=CONVERT(varchar(100),@appointment_id)) OR
                (table_name='port_call' AND record_id=CONVERT(varchar(100),@call));
            EXEC dbo.usp_save_appointment_core @action='REAPPROVE',@operator_id=@operator_id,@payload=@payload,@request_key=@request_key,
                @appointment_id=@appointment_id,@expected_version=@edit,@submit=0;
            SELECT @call_audit=MAX(audit_id) FROM dbo.audit_log WHERE table_name='port_call' AND record_id=CONVERT(varchar(100),@call);
        END
        ELSE
        BEGIN
            DECLARE @call_before nvarchar(max)=(SELECT * FROM dbo.port_call WHERE port_call_id=@call FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
            UPDATE dbo.port_call SET call_status_code='CANCELLED' WHERE port_call_id=@call;
            UPDATE dbo.arrival_appointment SET appointment_status_code='CANCELLED' WHERE appointment_id=@appointment_id;
            INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
            VALUES('port_call',CONVERT(varchar(100),@call),'UPDATE',@call_before,(SELECT * FROM dbo.port_call WHERE port_call_id=@call FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
        END;

        DECLARE @queue bigint,@anchorage bigint,@position int;
        SELECT @queue=queue_entry_id,@anchorage=anchorage_id,@position=queue_position FROM dbo.anchorage_queue_entry
            WHERE appointment_id=@appointment_id AND queue_status_code IN ('WAITING','ASSIGNED');
        IF @queue IS NOT NULL
        BEGIN
            DECLARE @affected TABLE(id bigint PRIMARY KEY,old_position int,before_json nvarchar(max));
            INSERT @affected SELECT q.queue_entry_id,q.queue_position,(SELECT q.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER)
                FROM dbo.anchorage_queue_entry q WHERE q.anchorage_id=@anchorage AND q.queue_position>=@position;
            UPDATE dbo.anchorage_queue_entry SET queue_position=NULL,queue_status_code='CANCELLED',position_updated_at=@now,
                manual_estimated_berthing_at=NULL,estimated_berthing_at=NULL,estimate_version=estimate_version+1 WHERE queue_entry_id=@queue;
            DECLARE @offset bigint=(SELECT MAX(CONVERT(bigint,old_position))+1 FROM @affected);
            IF @offset*2>2147483647 THROW 52115,'Queue position range exhausted.',1;
            UPDATE q SET queue_position=CONVERT(int,s.old_position+@offset) FROM dbo.anchorage_queue_entry q JOIN @affected s ON s.id=q.queue_entry_id WHERE q.queue_entry_id<>@queue;
            UPDATE q SET queue_position=s.old_position-1,position_updated_at=@now FROM dbo.anchorage_queue_entry q JOIN @affected s ON s.id=q.queue_entry_id WHERE q.queue_entry_id<>@queue;
            INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
            SELECT 'anchorage_queue_entry',CONVERT(varchar(100),q.queue_entry_id),'UPDATE',s.before_json,(SELECT q.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id
            FROM dbo.anchorage_queue_entry q JOIN @affected s ON s.id=q.queue_entry_id;
        END;

        DECLARE @plan bigint,@revision bigint,@plan_before nvarchar(max),@revision_before nvarchar(max);
        SELECT @plan=berth_plan_id FROM dbo.berth_plan WHERE appointment_id=@appointment_id AND plan_status_code IN ('DRAFT','CONFIRMED');
        IF @plan IS NOT NULL
        BEGIN
            SET @plan_before=(SELECT * FROM dbo.berth_plan WHERE berth_plan_id=@plan FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
            IF @action='CANCEL'
                UPDATE dbo.berth_plan SET plan_status_code='CANCELLED',cancel_reason=@reason,cancelled_at=@now,updated_at=@now WHERE berth_plan_id=@plan;
            ELSE
            BEGIN
                SELECT @revision=revision_id FROM dbo.berth_plan_revision WHERE berth_plan_id=@plan AND is_current=1;
                IF @revision IS NULL THROW 52115,'Missing current revision.',1;
                SET @revision_before=(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
                UPDATE dbo.berth_plan_revision SET is_current=0 WHERE revision_id=@revision;
                INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@revision),'UPDATE',@revision_before,(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
                INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,is_current)
                SELECT @plan,(SELECT MAX(version_no)+1 FROM dbo.berth_plan_revision WHERE berth_plan_id=@plan),berth_id,planned_berthing_at,planned_unberthing_at,@reason,@operator_id,1
                    FROM dbo.berth_plan_revision WHERE revision_id=@revision;
                SET @revision=SCOPE_IDENTITY();
                INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@revision),'INSERT',(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
                UPDATE dbo.berth_plan SET plan_status_code='DRAFT',updated_at=@now WHERE berth_plan_id=@plan;
            END;
            INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
            VALUES('berth_plan',CONVERT(varchar(100),@plan),'UPDATE',@plan_before,(SELECT * FROM dbo.berth_plan WHERE berth_plan_id=@plan FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@operator_id);
        END;
        SELECT @after=(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@appointment_id FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
        SET @after=JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(@after,'$.lifecycle_action',@action),'$.lifecycle_key',CONVERT(varchar(36),@request_key)),'$.request_hash',@hash);
        SET @after=JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(@after,'$.lifecycle_reason',@reason),'$.call_audit_id',@call_audit),'$.suspended_queue_entry_id',CASE WHEN @action='REAPPROVE' THEN @queue END);
        INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
        VALUES('arrival_appointment',CONVERT(varchar(100),@appointment_id),'UPDATE',@old,@after,@operator_id);
        SET @receipt=SCOPE_IDENTITY();
        SET @status=JSON_VALUE(@after,'$.appointment_status_code');
        COMMIT;
        SELECT CONVERT(varchar(20),@appointment_id) AppointmentId,@status AppointmentStatusCode,CONVERT(varchar(20),@receipt) EditVersion,CONVERT(bit,0) Replayed;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0 ROLLBACK;
        THROW;
    END CATCH;
END;
GO
