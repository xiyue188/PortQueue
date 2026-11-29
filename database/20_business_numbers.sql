/* 已有库先部署14的新登记过程，再执行本文件。只整理旧登记过程生成的 PQ/PC+32位请求键编号。
   原始 INSERT 审计证明请求、预约与到访的关联；人工编号、主外键、业务时间和状态不改变。
   日期取首次登记审计的上海日期，完整 bigint 主键最少六位；只追加整理审计，重跑无写入。 */
USE [PortQueue];
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET ARITHABORT ON;
SET NUMERIC_ROUNDABORT OFF;
BEGIN TRY
    BEGIN TRANSACTION;
    DECLARE @lock int,@actor bigint,
        @batch varchar(40)='business-number-v1',
        @reason nvarchar(200)=N'将旧登记请求标识与业务展示编号分离；主外键、业务事实、时间及原始审计保持不变。';
    EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
    IF @lock<0 THROW 53920,'Business number migration is busy.',1;

    DECLARE @source TABLE(appointment_id bigint PRIMARY KEY,port_call_id bigint,old_appointment_no varchar(40),old_call_no varchar(40),registered_at datetime2(0));
    INSERT @source
    SELECT a.appointment_id,c.port_call_id,original.appointment_no,'PC'+SUBSTRING(original.appointment_no,3,32),al.operated_at
    FROM dbo.arrival_appointment a WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.port_call c WITH(UPDLOCK,HOLDLOCK) ON c.port_call_id=a.port_call_id
    JOIN dbo.audit_log al ON al.table_name='arrival_appointment' AND al.record_id=CONVERT(varchar(100),a.appointment_id) AND al.operation_type='INSERT'
    CROSS APPLY(VALUES(JSON_VALUE(al.new_data_json,'$.appointment_no'))) original(appointment_no)
    WHERE LEN(original.appointment_no)=34 AND LEFT(original.appointment_no,2) COLLATE Latin1_General_100_BIN2='PQ'
        AND SUBSTRING(original.appointment_no,3,32) COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^0-9a-fA-F]%'
        AND LEN(JSON_VALUE(al.new_data_json,'$.request_hash'))=64
        AND TRY_CONVERT(bigint,JSON_VALUE(al.new_data_json,'$.appointment_id'))=a.appointment_id
        AND TRY_CONVERT(bigint,JSON_VALUE(al.new_data_json,'$.port_call_id'))=c.port_call_id
        AND (JSON_VALUE(al.new_data_json,'$.request_key') IS NULL
            OR REPLACE(JSON_VALUE(al.new_data_json,'$.request_key'),'-','')=SUBSTRING(original.appointment_no,3,32))
        AND EXISTS(SELECT 1 FROM dbo.audit_log cl WHERE cl.table_name='port_call'
            AND cl.record_id=CONVERT(varchar(100),c.port_call_id) AND cl.operation_type='INSERT'
            AND cl.operator_id=al.operator_id
            AND JSON_VALUE(cl.new_data_json,'$.call_no')='PC'+SUBSTRING(original.appointment_no,3,32)
            AND TRY_CONVERT(bigint,JSON_VALUE(cl.new_data_json,'$.port_call_id'))=c.port_call_id)
        AND (a.appointment_no=original.appointment_no OR c.call_no='PC'+SUBSTRING(original.appointment_no,3,32));

    IF EXISTS(SELECT 1 FROM @source)
    BEGIN
        -- 部署整理记在本库管理账号名下；不冒充原登记人重新办理业务。
        SELECT TOP(1) @actor=u.user_id FROM dbo.user_account u JOIN dbo.role r ON r.role_code=u.role_code
        WHERE u.role_code='ADMIN' AND u.status_code='ENABLED' AND r.status_code='ENABLED'
        ORDER BY CASE WHEN u.username='demo.admin' THEN 0 ELSE 1 END,u.user_id;
        IF @actor IS NULL THROW 53921,'An enabled administrator is required for the migration audit.',1;

        DECLARE @appointments TABLE(id bigint PRIMARY KEY,old_json nvarchar(max),new_no varchar(40));
        DECLARE @calls TABLE(id bigint PRIMARY KEY,old_json nvarchar(max),new_no varchar(40));
        INSERT @appointments
        SELECT a.appointment_id,(SELECT a.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),
            CONCAT('PQ-',CONVERT(char(8),DATEADD(hour,8,s.registered_at),112),'-',
                REPLICATE('0',CASE WHEN LEN(d.digits)<6 THEN 6-LEN(d.digits) ELSE 0 END),d.digits)
        FROM @source s JOIN dbo.arrival_appointment a ON a.appointment_id=s.appointment_id AND a.appointment_no=s.old_appointment_no
        CROSS APPLY(VALUES(CONVERT(varchar(20),a.appointment_id))) d(digits);
        INSERT @calls
        SELECT c.port_call_id,(SELECT c.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),
            CONCAT('PC-',CONVERT(char(8),DATEADD(hour,8,s.registered_at),112),'-',
                REPLICATE('0',CASE WHEN LEN(d.digits)<6 THEN 6-LEN(d.digits) ELSE 0 END),d.digits)
        FROM @source s JOIN dbo.port_call c ON c.port_call_id=s.port_call_id AND c.call_no=s.old_call_no
        CROSS APPLY(VALUES(CONVERT(varchar(20),c.port_call_id))) d(digits);

        UPDATE a SET appointment_no=n.new_no FROM dbo.arrival_appointment a JOIN @appointments n ON n.id=a.appointment_id;
        UPDATE c SET call_no=n.new_no FROM dbo.port_call c JOIN @calls n ON n.id=c.port_call_id;
        INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
        SELECT 'arrival_appointment',CONVERT(varchar(100),a.appointment_id),'UPDATE',n.old_json,
            (SELECT a.*,@batch number_revision,@reason operation_reason FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@actor
        FROM @appointments n JOIN dbo.arrival_appointment a ON a.appointment_id=n.id;
        INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
        SELECT 'port_call',CONVERT(varchar(100),c.port_call_id),'UPDATE',n.old_json,
            (SELECT c.*,@batch number_revision,@reason operation_reason FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@actor
        FROM @calls n JOIN dbo.port_call c ON c.port_call_id=n.id;
    END;
    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
GO
