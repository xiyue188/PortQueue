/* 7D1：固定资料目录、完整快照、审计回执及船舶/公司事务。
   所有分支均为静态 SQL；私有 helper 不授予应用角色。没有新增业务关系或视图。 */
USE [PortQueue];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

-- 可信认证存储专用；凭据不进入资料JSON。追加审计版本确保角色往返、启停往返不会复活旧Cookie。
CREATE OR ALTER PROCEDURE dbo.usp_read_account @Username varchar(50)=NULL,@UserId bigint=NULL
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int;
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52701,N'账号正在维护，请稍后重试。',1;
        DECLARE @accounts TABLE(UserId bigint,Username varchar(50),DisplayName nvarchar(50),RoleCode varchar(30),StatusCode varchar(30),RoleStatus varchar(30),PasswordHash varbinary(256),SecurityVersion bigint);
        INSERT @accounts SELECT u.user_id,u.username,u.display_name,u.role_code,u.status_code,r.status_code,u.password_hash,
            (SELECT COALESCE(MAX(audit_id),0) FROM dbo.audit_log a WHERE a.table_name='user_account' AND a.record_id=CONVERT(varchar(100),u.user_id))
            FROM dbo.user_account u JOIN dbo.role r ON r.role_code=u.role_code WHERE (@UserId IS NOT NULL AND u.user_id=@UserId) OR (@UserId IS NULL AND u.username=@Username);
        COMMIT TRANSACTION; SELECT * FROM @accounts;
    END TRY
    BEGIN CATCH IF XACT_STATE()<>0 ROLLBACK TRANSACTION; THROW; END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_reference_rows @kind varchar(20)
AS
BEGIN
    SET NOCOUNT ON;
    -- raw 仅供服务器计算并发基准；账号只有摘要，不把密码凭据带入公开记录。
    IF @kind='companies'
        SELECT c.company_id id,CONVERT(nvarchar(150),c.company_code) code,c.company_name name,c.status_code status,
            (SELECT c.contact_name contactName,c.contact_phone contactPhone FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) fields,
            (SELECT c.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) raw,CONVERT(bigint,NULL) parent_id FROM dbo.shipping_company c;
    ELSE IF @kind='ships'
        SELECT s.ship_id id,CONVERT(nvarchar(150),s.imo_no) code,s.ship_name name,s.status_code status,
            (SELECT s.imo_no imoNo,s.mmsi mmsi,CONVERT(varchar(20),s.ship_type_item_id) shipTypeItemId,d.item_name shipTypeName,
                CONVERT(varchar(30),s.length_m) lengthM,CONVERT(varchar(30),s.breadth_m) breadthM,CONVERT(varchar(30),s.max_draft_m) maxDraftM,
                CONVERT(varchar(30),s.gross_tonnage) grossTonnage,CONVERT(varchar(30),s.deadweight_t) deadweightT,
                CONVERT(varchar(20),s.shipping_company_id) shippingCompanyId,c.company_name shippingCompanyName
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) fields,
            (SELECT s.*,c.status_code companyStatus,d.dictionary_type,d.is_enabled shipTypeEnabled
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) raw,s.shipping_company_id parent_id
        FROM dbo.ship s JOIN dbo.shipping_company c ON c.company_id=s.shipping_company_id JOIN dbo.dictionary_item d ON d.dictionary_item_id=s.ship_type_item_id;
    ELSE IF @kind='ports'
        SELECT p.port_id id,CONVERT(nvarchar(150),p.port_code) code,p.port_name name,p.status_code status,
            (SELECT p.country_code countryCode,p.timezone timezone,CONVERT(varchar(30),p.longitude) longitude,CONVERT(varchar(30),p.latitude) latitude
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) fields,
            (SELECT p.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) raw,CONVERT(bigint,NULL) parent_id FROM dbo.port p;
    ELSE IF @kind='terminals'
        SELECT t.terminal_id id,CONVERT(nvarchar(150),t.terminal_code) code,t.terminal_name name,t.status_code status,
            (SELECT CONVERT(varchar(20),t.port_id) portId,p.port_name portName,t.terminal_type_code terminalTypeCode,t.contact_phone contactPhone
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) fields,
            (SELECT t.*,p.status_code portStatus FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) raw,t.port_id parent_id
        FROM dbo.terminal t JOIN dbo.port p ON p.port_id=t.port_id;
    ELSE IF @kind='anchorages'
        SELECT a.anchorage_id id,CONVERT(nvarchar(150),a.anchorage_code) code,a.anchorage_name name,a.status_code status,
            (SELECT CONVERT(varchar(20),a.port_id) portId,p.port_name portName,a.anchorage_type_code anchorageTypeCode,
                CONVERT(varchar(20),a.capacity_vessel_count) capacityVesselCount,CONVERT(varchar(30),a.longitude) longitude,CONVERT(varchar(30),a.latitude) latitude
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) fields,
            (SELECT a.*,p.status_code portStatus FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) raw,a.port_id parent_id
        FROM dbo.anchorage a JOIN dbo.port p ON p.port_id=a.port_id;
    ELSE IF @kind='berths'
        SELECT b.berth_id id,CONVERT(nvarchar(150),b.berth_code) code,b.berth_name name,b.status_code status,
            (SELECT CONVERT(varchar(20),b.terminal_id) terminalId,t.terminal_name terminalName,b.berth_type_code berthTypeCode,
                CONVERT(varchar(30),b.length_m) lengthM,CONVERT(varchar(30),b.max_draft_m) maxDraftM,CONVERT(varchar(30),b.max_dwt) maxDwt,b.remark remark,
                (SELECT STRING_AGG(CONVERT(varchar(max),bs.ship_type_item_id),',') WITHIN GROUP(ORDER BY bs.ship_type_item_id)
                    FROM dbo.berth_ship_type bs WHERE bs.berth_id=b.berth_id AND bs.relation_status='ENABLED') supportedShipTypeIds,
                (SELECT STRING_AGG(CONVERT(nvarchar(max),d.item_name),N'、') WITHIN GROUP(ORDER BY d.dictionary_item_id)
                    FROM dbo.berth_ship_type bs JOIN dbo.dictionary_item d ON d.dictionary_item_id=bs.ship_type_item_id WHERE bs.berth_id=b.berth_id AND bs.relation_status='ENABLED') supportedShipTypeNames
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) fields,
            (SELECT b.*,t.status_code terminalStatus,p.status_code portStatus,
                JSON_QUERY((SELECT bs.* FROM dbo.berth_ship_type bs WHERE bs.berth_id=b.berth_id ORDER BY bs.ship_type_item_id FOR JSON PATH,INCLUDE_NULL_VALUES)) shipTypes
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) raw,b.terminal_id parent_id
        FROM dbo.berth b JOIN dbo.terminal t ON t.terminal_id=b.terminal_id JOIN dbo.port p ON p.port_id=t.port_id;
    ELSE IF @kind='ship-types'
        SELECT d.dictionary_item_id id,CONVERT(nvarchar(150),d.item_code) code,d.item_name name,
            CONVERT(varchar(30),CASE d.is_enabled WHEN 1 THEN 'ENABLED' ELSE 'DISABLED' END) status,
            (SELECT CONVERT(varchar(20),d.sort_no) sortNo,d.description description FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) fields,
            (SELECT d.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) raw,CONVERT(bigint,NULL) parent_id
        FROM dbo.dictionary_item d WHERE d.dictionary_type='SHIP_TYPE';
    ELSE IF @kind='accounts'
        SELECT u.user_id id,CONVERT(nvarchar(150),u.username) code,u.display_name name,u.status_code status,
            (SELECT u.role_code roleCode,r.role_name roleName,u.phone phone FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) fields,
            (SELECT u.user_id,u.username,u.display_name,u.role_code,u.phone,u.status_code,u.created_at,r.status_code roleStatus,
                CONVERT(varchar(64),HASHBYTES('SHA2_256',u.password_hash),2) passwordDigest
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) raw,CONVERT(bigint,NULL) parent_id
        FROM dbo.user_account u JOIN dbo.role r ON r.role_code=u.role_code;
    ELSE THROW 52703,N'不支持的资料类别。',1;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_reference_context @kind varchar(20),@id bigint,
    @record nvarchar(max) OUTPUT,@snapshot varchar(64) OUTPUT,@impacts nvarchar(max) OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @rows TABLE(id bigint,code nvarchar(150),name nvarchar(150),status varchar(30),fields nvarchar(max),raw nvarchar(max),parent_id bigint);
    INSERT @rows EXEC dbo.usp_reference_rows @kind;
    DECLARE @raw nvarchar(max)=(SELECT raw FROM @rows WHERE id=@id),@table varchar(100)=CASE @kind WHEN 'companies' THEN 'shipping_company' WHEN 'ships' THEN 'ship'
        WHEN 'ports' THEN 'port' WHEN 'terminals' THEN 'terminal' WHEN 'anchorages' THEN 'anchorage' WHEN 'berths' THEN 'berth' WHEN 'ship-types' THEN 'dictionary_item' WHEN 'accounts' THEN 'user_account' END;
    SET @record=(SELECT CONVERT(varchar(20),id) id,code,name,status,JSON_QUERY(fields) fields FROM @rows WHERE id=@id FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
    DECLARE @apps TABLE(id bigint PRIMARY KEY);
    INSERT @apps SELECT DISTINCT a.appointment_id FROM dbo.arrival_appointment a JOIN dbo.port_call pc ON pc.port_call_id=a.port_call_id JOIN dbo.ship s ON s.ship_id=pc.ship_id
    WHERE (@kind='ships' AND s.ship_id=@id) OR (@kind='companies' AND s.shipping_company_id=@id)
        OR (@kind='ship-types' AND s.ship_type_item_id=@id)
        OR (@kind='ports' AND (pc.previous_port_id=@id OR pc.next_port_id=@id))
        OR EXISTS(SELECT 1 FROM dbo.berth_plan bp JOIN dbo.berth_plan_revision br ON br.berth_plan_id=bp.berth_plan_id JOIN dbo.berth b ON b.berth_id=br.berth_id JOIN dbo.terminal t ON t.terminal_id=b.terminal_id
            WHERE bp.appointment_id=a.appointment_id AND ((@kind='berths' AND b.berth_id=@id) OR (@kind='terminals' AND t.terminal_id=@id) OR (@kind='ports' AND t.port_id=@id)))
        OR EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry q JOIN dbo.anchorage an ON an.anchorage_id=q.anchorage_id WHERE q.appointment_id=a.appointment_id
            AND ((@kind='anchorages' AND an.anchorage_id=@id) OR (@kind='ports' AND an.port_id=@id)));
    DECLARE @items TABLE(id varchar(50),label nvarchar(150),detail nvarchar(max),appointmentId varchar(20));
    INSERT @items SELECT CONVERT(varchar(20),a.appointment_id),a.appointment_no,CONCAT(s.ship_name,N' · ',a.appointment_status_code,N' · ',pc.call_status_code),CONVERT(varchar(20),a.appointment_id)
        FROM @apps x JOIN dbo.arrival_appointment a ON a.appointment_id=x.id JOIN dbo.port_call pc ON pc.port_call_id=a.port_call_id JOIN dbo.ship s ON s.ship_id=pc.ship_id
        WHERE a.appointment_status_code IN ('DRAFT','PENDING','APPROVED') OR pc.call_status_code='IN_PROGRESS'
            OR EXISTS(SELECT 1 FROM dbo.v_anchorage_queue q WHERE q.appointment_id=a.appointment_id AND q.entered_anchorage_at IS NOT NULL AND q.left_anchorage_at IS NULL)
            OR EXISTS(SELECT 1 FROM dbo.v_port_event e WHERE e.appointment_id=a.appointment_id AND e.event_type_code='BERTHING' AND NOT EXISTS(SELECT 1 FROM dbo.v_port_event l WHERE l.appointment_id=a.appointment_id AND l.event_type_code='UNBERTHING'));
    IF @kind='companies' INSERT @items SELECT CONCAT('ship:',ship_id),ship_name,N'启用船舶',NULL FROM dbo.ship WHERE shipping_company_id=@id AND status_code='ACTIVE';
    IF @kind='ship-types'
    BEGIN
        INSERT @items SELECT CONCAT('ship:',ship_id),ship_name,N'启用船舶',NULL FROM dbo.ship WHERE ship_type_item_id=@id AND status_code='ACTIVE';
        INSERT @items SELECT CONCAT('berth:',b.berth_id),b.berth_name,N'有效支持船型',NULL FROM dbo.berth_ship_type bs JOIN dbo.berth b ON b.berth_id=bs.berth_id WHERE bs.ship_type_item_id=@id AND bs.relation_status='ENABLED';
    END;
    IF @kind='ports'
    BEGIN
        INSERT @items SELECT CONCAT('terminal:',terminal_id),terminal_name,N'启用码头',NULL FROM dbo.terminal WHERE port_id=@id AND status_code<>'DISABLED';
        INSERT @items SELECT CONCAT('anchorage:',anchorage_id),anchorage_name,N'启用锚地',NULL FROM dbo.anchorage WHERE port_id=@id AND status_code<>'DISABLED';
    END;
    IF @kind='terminals' INSERT @items SELECT CONCAT('berth:',berth_id),berth_name,N'启用泊位',NULL FROM dbo.berth WHERE terminal_id=@id AND status_code<>'DISABLED';
    SET @impacts=(SELECT id,label,detail,appointmentId FROM @items ORDER BY id FOR JSON PATH,INCLUDE_NULL_VALUES);
    SET @impacts=COALESCE(@impacts,N'[]');
    -- 快照覆盖原始字段、全部关联版本/队列/事实和最新审计，不能被同秒更新绕过。
    DECLARE @related nvarchar(max)=(SELECT
        JSON_QUERY((SELECT a.* FROM dbo.arrival_appointment a JOIN @apps x ON x.id=a.appointment_id ORDER BY a.appointment_id FOR JSON PATH,INCLUDE_NULL_VALUES)) appointments,
        JSON_QUERY((SELECT pc.* FROM dbo.port_call pc WHERE EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN @apps x ON x.id=a.appointment_id WHERE a.port_call_id=pc.port_call_id) ORDER BY pc.port_call_id FOR JSON PATH,INCLUDE_NULL_VALUES)) calls,
        JSON_QUERY((SELECT bp.* FROM dbo.berth_plan bp JOIN @apps x ON x.id=bp.appointment_id ORDER BY bp.berth_plan_id FOR JSON PATH,INCLUDE_NULL_VALUES)) plans,
        JSON_QUERY((SELECT br.* FROM dbo.berth_plan_revision br JOIN dbo.berth_plan bp ON bp.berth_plan_id=br.berth_plan_id JOIN @apps x ON x.id=bp.appointment_id ORDER BY br.revision_id FOR JSON PATH,INCLUDE_NULL_VALUES)) revisions,
        JSON_QUERY((SELECT q.* FROM dbo.anchorage_queue_entry q JOIN @apps x ON x.id=q.appointment_id ORDER BY q.queue_entry_id FOR JSON PATH,INCLUDE_NULL_VALUES)) queues,
        JSON_QUERY((SELECT e.* FROM dbo.v_port_event e JOIN @apps x ON x.id=e.appointment_id ORDER BY e.event_id FOR JSON PATH,INCLUDE_NULL_VALUES)) events,
        JSON_QUERY(@impacts) impacts,(SELECT COALESCE(MAX(audit_id),0) FROM dbo.audit_log WHERE table_name=@table AND record_id=CONVERT(varchar(100),@id)) auditVersion
        FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
    SET @snapshot=CASE WHEN @raw IS NOT NULL THEN CONVERT(varchar(64),HASHBYTES('SHA2_256',CONCAT(@raw,N'|',@related)),2) END;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_query_reference_data @kind varchar(20),@id bigint=NULL,@keyword nvarchar(150)=N'',
    @status varchar(30)='',@parent_id bigint=NULL,@page int=1,@page_size int=20,@operator_id bigint
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int;
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52701,N'资料正在办理，请稍后重试。',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u JOIN dbo.role r ON r.role_code=u.role_code WHERE u.user_id=@operator_id AND u.status_code='ENABLED' AND u.role_code='ADMIN' AND r.status_code='ENABLED') THROW 52702,N'仅启用的管理员可维护资料。',1;
        IF @kind IS NULL OR @kind NOT IN ('companies','ships','ports','terminals','anchorages','berths','ship-types','accounts')
            OR @page IS NULL OR @page<1 OR @page_size IS NULL OR @page_size NOT BETWEEN 1 AND 100 OR @id<=0 OR @parent_id<=0 THROW 52703,N'资料查询条件无效。',1;
        DECLARE @result nvarchar(max);
        IF @id IS NOT NULL
        BEGIN
            DECLARE @record nvarchar(max),@snapshot varchar(64),@impacts nvarchar(max),@table varchar(100)=CASE @kind WHEN 'companies' THEN 'shipping_company' WHEN 'ships' THEN 'ship'
                WHEN 'ports' THEN 'port' WHEN 'terminals' THEN 'terminal' WHEN 'anchorages' THEN 'anchorage' WHEN 'berths' THEN 'berth' WHEN 'ship-types' THEN 'dictionary_item' WHEN 'accounts' THEN 'user_account' END;
            EXEC dbo.usp_reference_context @kind,@id,@record OUTPUT,@snapshot OUTPUT,@impacts OUTPUT;
            IF @snapshot IS NULL THROW 52704,N'资料不存在。',1;
            SET @result=(SELECT JSON_QUERY(@record) record,@snapshot snapshot,JSON_QUERY(@impacts) impacts,
                JSON_QUERY(COALESCE((SELECT CONVERT(varchar(20),a.audit_id) id,JSON_VALUE(a.new_data_json,'$.action') action,u.display_name actorName,TODATETIMEOFFSET(a.operated_at,'+00:00') recordedAt,
                    JSON_VALUE(a.new_data_json,'$.reason') reason,JSON_QUERY(COALESCE(JSON_QUERY(a.new_data_json,'$.changes'),N'[]')) changes
                    FROM dbo.audit_log a JOIN dbo.user_account u ON u.user_id=a.operator_id WHERE a.table_name=@table AND a.record_id=CONVERT(varchar(100),@id)
                    AND JSON_VALUE(a.new_data_json,'$.referenceKind')=@kind ORDER BY a.audit_id DESC FOR JSON PATH,INCLUDE_NULL_VALUES),N'[]')) history
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
        END
        ELSE
        BEGIN
            DECLARE @rows TABLE(id bigint,code nvarchar(150),name nvarchar(150),status varchar(30),fields nvarchar(max),raw nvarchar(max),parent_id bigint);
            INSERT @rows EXEC dbo.usp_reference_rows @kind;
            DELETE @rows WHERE (NULLIF(@status,'') IS NOT NULL AND status<>@status) OR (@parent_id IS NOT NULL AND parent_id<>@parent_id)
                OR (NULLIF(@keyword,N'') IS NOT NULL AND CHARINDEX(@keyword,code)=0 AND CHARINDEX(@keyword,name)=0 AND CHARINDEX(@keyword,COALESCE(JSON_VALUE(fields,'$.mmsi'),N''))=0);
            SET @result=(SELECT @kind kind,@page page,@page_size pageSize,(SELECT COUNT(*) FROM @rows) totalCount,
                JSON_QUERY(COALESCE((SELECT CONVERT(varchar(20),id) id,code,name,status,JSON_QUERY(fields) fields FROM @rows ORDER BY code,id
                    OFFSET (CONVERT(bigint,@page)-1)*@page_size ROWS FETCH NEXT @page_size ROWS ONLY FOR JSON PATH,INCLUDE_NULL_VALUES),N'[]')) items FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
        END;
        COMMIT TRANSACTION; SELECT @result result;
    END TRY
    BEGIN CATCH IF XACT_STATE()<>0 ROLLBACK TRANSACTION; THROW; END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_get_reference_receipt @request_key uniqueidentifier,@operator_id bigint
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int,@result nvarchar(max);
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52701,N'资料正在办理，请稍后核对。',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u JOIN dbo.role r ON r.role_code=u.role_code WHERE u.user_id=@operator_id AND u.status_code='ENABLED' AND u.role_code='ADMIN' AND r.status_code='ENABLED') THROW 52702,N'仅启用的管理员可核对资料请求。',1;
        SELECT @result=(SELECT JSON_VALUE(new_data_json,'$.referenceKind') kind,record_id id,JSON_VALUE(new_data_json,'$.action') action,CONVERT(bit,1) replayed FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)
            FROM dbo.audit_log WHERE JSON_VALUE(new_data_json,'$.referenceRequestKey')=CONVERT(varchar(36),@request_key) AND operator_id=@operator_id;
        IF @result IS NULL THROW 52704,N'未找到该操作者的资料请求。',1;
        COMMIT TRANSACTION; SELECT @result result;
    END TRY
    BEGIN CATCH IF XACT_STATE()<>0 ROLLBACK TRANSACTION; THROW; END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_write_reference_vessel @kind varchar(20),@action varchar(20),@id bigint OUTPUT,@data nvarchar(max)
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @code nvarchar(150)=JSON_VALUE(@data,'$.code'),@name nvarchar(150)=JSON_VALUE(@data,'$.name'),@status varchar(30)=JSON_VALUE(@data,'$.status');
    IF @status COLLATE Latin1_General_100_BIN2 NOT IN ('ACTIVE','DISABLED') OR @status IS NULL THROW 52703,N'资料状态无效。',1;
    IF @kind='companies'
    BEGIN
        DECLARE @contact nvarchar(4000)=JSON_VALUE(@data,'$.fields.contactName'),@phone nvarchar(4000)=JSON_VALUE(@data,'$.fields.contactPhone');
        IF EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] NOT IN ('contactName','contactPhone'))
            OR LEN(@code)>30 OR LEN(@name)>150 OR LEN(@contact)>50 OR LEN(@phone)>30 OR @code COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%' OR @phone COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%'
            THROW 52703,N'公司字段或长度无效。',1;
        IF @action<>'CREATE' AND @code<>(SELECT company_code FROM dbo.shipping_company WHERE company_id=@id) THROW 52709,N'公司代码创建后不可改变。',1;
        IF @status='DISABLED' AND EXISTS(SELECT 1 FROM dbo.ship WHERE shipping_company_id=@id AND status_code='ACTIVE') THROW 52706,N'公司仍有启用船舶，请先处理关联船舶。',1;
        IF @action='CREATE'
        BEGIN
            INSERT dbo.shipping_company(company_code,company_name,contact_name,contact_phone,status_code) VALUES(@code,@name,@contact,@phone,@status);
            SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.shipping_company SET company_name=@name,contact_name=@contact,contact_phone=@phone,status_code=@status,updated_at=SYSUTCDATETIME() WHERE company_id=@id;
    END
    ELSE IF @kind='ships'
    BEGIN
        DECLARE @imo nvarchar(4000)=JSON_VALUE(@data,'$.fields.imoNo'),@mmsi nvarchar(4000)=JSON_VALUE(@data,'$.fields.mmsi'),
            @type bigint=TRY_CONVERT(bigint,JSON_VALUE(@data,'$.fields.shipTypeItemId')),@company bigint=TRY_CONVERT(bigint,JSON_VALUE(@data,'$.fields.shippingCompanyId')),
            @length decimal(38,10)=TRY_CONVERT(decimal(38,10),JSON_VALUE(@data,'$.fields.lengthM')),@breadth decimal(38,10)=TRY_CONVERT(decimal(38,10),JSON_VALUE(@data,'$.fields.breadthM')),
            @draft decimal(38,10)=TRY_CONVERT(decimal(38,10),JSON_VALUE(@data,'$.fields.maxDraftM')),@gross decimal(38,10)=TRY_CONVERT(decimal(38,10),JSON_VALUE(@data,'$.fields.grossTonnage')),
            @dwt decimal(38,10)=TRY_CONVERT(decimal(38,10),JSON_VALUE(@data,'$.fields.deadweightT'));
        IF EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] NOT IN ('imoNo','mmsi','shipTypeItemId','shippingCompanyId','lengthM','breadthM','maxDraftM','grossTonnage','deadweightT'))
            OR @imo IS NULL OR @mmsi IS NULL OR LEN(@imo)<>7 OR @imo COLLATE Latin1_General_100_BIN2 LIKE '%[^0-9]%' OR LEN(@mmsi)<>9 OR @mmsi COLLATE Latin1_General_100_BIN2 LIKE '%[^0-9]%' OR @code<>@imo OR LEN(@name)>100
            OR @length IS NULL OR @length<=0 OR @length>99999.99 OR @length<>ROUND(@length,2)
            OR @breadth IS NULL OR @breadth<=0 OR @breadth>99999.99 OR @breadth<>ROUND(@breadth,2)
            OR @draft IS NULL OR @draft<=0 OR @draft>9999.99 OR @draft<>ROUND(@draft,2)
            OR @gross<0 OR @gross>9999999999.99 OR @gross<>ROUND(@gross,2) OR @dwt<=0 OR @dwt>9999999999.99 OR @dwt<>ROUND(@dwt,2)
            OR (JSON_VALUE(@data,'$.fields.grossTonnage') IS NOT NULL AND @gross IS NULL) OR (JSON_VALUE(@data,'$.fields.deadweightT') IS NOT NULL AND @dwt IS NULL)
            THROW 52703,N'船舶标识、尺度、吨位或字段精度无效。',1;
        IF @action<>'CREATE' AND EXISTS(SELECT 1 FROM dbo.ship WHERE ship_id=@id AND (imo_no<>@imo OR mmsi<>@mmsi)) THROW 52709,N'IMO和MMSI创建后不可改变。',1;
        DECLARE @critical bit=CASE WHEN EXISTS(SELECT 1 FROM dbo.ship WHERE ship_id=@id AND (status_code<>@status OR ship_type_item_id<>@type OR shipping_company_id<>@company
            OR length_m<>@length OR breadth_m<>@breadth OR max_draft_m<>@draft OR ISNULL(gross_tonnage,-1)<>ISNULL(@gross,-1) OR ISNULL(deadweight_t,-1)<>ISNULL(@dwt,-1))) THEN 1 ELSE 0 END;
        IF @critical=1 AND EXISTS(SELECT 1 FROM dbo.port_call pc JOIN dbo.arrival_appointment a ON a.port_call_id=pc.port_call_id WHERE pc.ship_id=@id
            AND (a.appointment_status_code IN ('DRAFT','PENDING','APPROVED') OR pc.call_status_code='IN_PROGRESS'
                OR EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry q WHERE q.appointment_id=a.appointment_id AND q.queue_status_code IN ('WAITING','ASSIGNED'))
                OR EXISTS(SELECT 1 FROM dbo.berth_plan bp WHERE bp.appointment_id=a.appointment_id AND bp.plan_status_code IN ('DRAFT','CONFIRMED','EXECUTING'))
                OR EXISTS(SELECT 1 FROM dbo.v_anchorage_queue q WHERE q.appointment_id=a.appointment_id AND q.entered_anchorage_at IS NOT NULL AND q.left_anchorage_at IS NULL)
                OR EXISTS(SELECT 1 FROM dbo.v_port_event e WHERE e.appointment_id=a.appointment_id AND e.event_type_code='BERTHING' AND NOT EXISTS(SELECT 1 FROM dbo.v_port_event l WHERE l.appointment_id=a.appointment_id AND l.event_type_code='UNBERTHING'))))
            THROW 52706,N'船舶存在未结束预约、有效安排或实际在场，不能停用或变更能力与归属。',1;
        -- 原有停用引用允许更正名称；重新启用、新增或改变引用必须重查启用资料。
        IF @type IS NULL OR @type<=0 OR @company IS NULL OR @company<=0 THROW 52703,N'船型和公司必填且必须为有效ID。',1;
        IF @action='CREATE' OR @status='ACTIVE' OR EXISTS(SELECT 1 FROM dbo.ship WHERE ship_id=@id AND (ship_type_item_id<>@type OR shipping_company_id<>@company))
        BEGIN
            IF NOT EXISTS(SELECT 1 FROM dbo.shipping_company WHERE company_id=@company AND status_code='ACTIVE') THROW 52706,N'请选择启用公司。',1;
            IF NOT EXISTS(SELECT 1 FROM dbo.dictionary_item WHERE dictionary_item_id=@type AND dictionary_type='SHIP_TYPE' AND is_enabled=1) THROW 52706,N'请选择启用船型。',1;
        END;
        IF @type IS NULL OR @company IS NULL THROW 52703,N'船型和公司必填。',1;
        IF @action='CREATE'
        BEGIN
            INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,gross_tonnage,deadweight_t,shipping_company_id,status_code)
                VALUES(@imo,@mmsi,@name,@type,@length,@breadth,@draft,@gross,@dwt,@company,@status);
            SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.ship SET ship_name=@name,ship_type_item_id=@type,length_m=@length,breadth_m=@breadth,max_draft_m=@draft,gross_tonnage=@gross,
            deadweight_t=@dwt,shipping_company_id=@company,status_code=@status,updated_at=SYSUTCDATETIME() WHERE ship_id=@id;
    END
    ELSE THROW 52703,N'不支持的船舶资料类别。',1;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_operate_reference_data @kind varchar(20),@action varchar(20),@operator_id bigint,@request_key uniqueidentifier,
    @id bigint=NULL,@expected_snapshot varchar(64)=NULL,@data nvarchar(max)=NULL,@reason nvarchar(500),@password_hash varbinary(256)=NULL
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @lock int;
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52701,N'资料正在办理，请稍后重试。',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account u JOIN dbo.role r ON r.role_code=u.role_code WHERE u.user_id=@operator_id AND u.status_code='ENABLED' AND u.role_code='ADMIN' AND r.status_code='ENABLED') THROW 52702,N'仅启用的管理员可维护资料。',1;
        IF @kind IS NULL OR @kind NOT IN ('companies','ships','ports','terminals','anchorages','berths','ship-types','accounts') OR @action IS NULL OR @action COLLATE Latin1_General_100_BIN2 NOT IN ('CREATE','UPDATE','SET_STATUS','RESET_PASSWORD')
            OR @request_key IS NULL OR NULLIF(LTRIM(RTRIM(@reason)),N'') IS NULL OR (@action='CREATE' AND @id IS NOT NULL) OR (@action<>'CREATE' AND (@id IS NULL OR @id<=0))
            OR (@action='RESET_PASSWORD' AND @kind<>'accounts') THROW 52703,N'资料办理参数无效。',1;
        IF @action<>'RESET_PASSWORD' AND (ISJSON(@data)<>1 OR @data IS NULL) THROW 52703,N'资料内容必须是JSON对象。',1;
        IF @data IS NOT NULL AND ISJSON(@data)<>1 THROW 52703,N'资料内容必须是JSON对象。',1;
        IF @data IS NOT NULL AND (ISJSON(@data)<>1 OR LEFT(LTRIM(@data),1)<>'{' OR EXISTS(SELECT 1 FROM OPENJSON(@data) WHERE [key] NOT IN ('code','name','status','fields'))
            OR EXISTS(SELECT [key] FROM OPENJSON(@data) GROUP BY [key] HAVING COUNT(*)>1)
            OR EXISTS(SELECT [key] FROM OPENJSON(@data,'$.fields') GROUP BY [key] HAVING COUNT(*)>1)
            OR EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE type NOT IN (0,1) OR DATALENGTH(value)>8000)) THROW 52703,N'资料字段不在约定范围。',1;
        IF @action<>'RESET_PASSWORD' AND (NULLIF(LTRIM(RTRIM(JSON_VALUE(@data,'$.code'))),N'') IS NULL OR NULLIF(LTRIM(RTRIM(JSON_VALUE(@data,'$.name'))),N'') IS NULL
            OR LEN(JSON_VALUE(@data,'$.code'))>150 OR LEN(JSON_VALUE(@data,'$.name'))>150 OR LEN(JSON_VALUE(@data,'$.status'))>30
            OR EXISTS(SELECT 1 FROM OPENJSON(@data) WHERE ([key] IN ('code','name','status') AND type<>1) OR ([key]='fields' AND type<>5))
            OR JSON_VALUE(@data,'$.status') IS NULL OR JSON_QUERY(@data,'$.fields') IS NULL OR LEFT(JSON_QUERY(@data,'$.fields'),1)<>'{') THROW 52703,N'代码、名称、状态和资料字段必填。',1;
        -- 先检查原始文本的小数精度，再转decimal；极小非零值不能被解析精度提前舍入为零。
        IF EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] IN ('lengthM','breadthM','maxDraftM','grossTonnage','deadweightT','maxDwt','longitude','latitude') AND value IS NOT NULL
            AND (value=N'' OR value COLLATE Latin1_General_100_BIN2 LIKE N'%[^0-9.-]%' OR LEN(value)-LEN(REPLACE(value,N'.',N''))>1
                OR (CHARINDEX(N'.',value)>0 AND LEN(value)-CHARINDEX(N'.',value)>CASE WHEN [key] IN ('longitude','latitude') THEN 6 ELSE 2 END))) THROW 52703,N'小数字段必须使用约定精度的十进制文本。',1;
        -- 固定字段值排序后指纹：属性顺序变化不会重复写；密码hash及原始密码均不进指纹/审计。
        DECLARE @canonical nvarchar(max)=(SELECT JSON_VALUE(@data,'$.code') code,JSON_VALUE(@data,'$.name') name,JSON_VALUE(@data,'$.status') status,
            JSON_QUERY((SELECT [key],[value],type FROM OPENJSON(@data,'$.fields') ORDER BY [key] FOR JSON PATH,INCLUDE_NULL_VALUES)) fields FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
        DECLARE @fingerprint varchar(64)=CONVERT(varchar(64),HASHBYTES('SHA2_256',CONCAT(@kind,'|',@action,'|',@id,'|',@expected_snapshot,'|',@canonical,'|',@reason)),2),
            @prior nvarchar(max),@prior_id varchar(100),@prior_actor bigint;
        SELECT @prior=new_data_json,@prior_id=record_id,@prior_actor=operator_id FROM dbo.audit_log WHERE JSON_VALUE(new_data_json,'$.referenceRequestKey')=CONVERT(varchar(36),@request_key);
        IF @prior IS NOT NULL
        BEGIN
            IF @prior_actor<>@operator_id OR JSON_VALUE(@prior,'$.requestFingerprint')<>@fingerprint THROW 52708,N'该请求编号已用于不同的资料办理。',1;
            COMMIT TRANSACTION;
            SELECT (SELECT @kind kind,@prior_id id,@action action,CONVERT(bit,1) replayed FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) result;
            RETURN;
        END;
        DECLARE @before nvarchar(max),@after nvarchar(max),@snapshot varchar(64),@impacts nvarchar(max);
        IF @action<>'CREATE'
        BEGIN
            EXEC dbo.usp_reference_context @kind,@id,@before OUTPUT,@snapshot OUTPUT,@impacts OUTPUT;
            IF @snapshot IS NULL THROW 52704,N'资料不存在。',1;
            IF @expected_snapshot IS NULL OR @expected_snapshot<>@snapshot THROW 52705,N'资料或关联业务已变化，请读取最新资料后重新预览。',1;
            IF @action='SET_STATUS'
            BEGIN
                -- 启停只能改变状态，不能借该动作暗中更正其他字段。
                IF JSON_VALUE(@data,'$.code')<>JSON_VALUE(@before,'$.code') OR JSON_VALUE(@data,'$.name')<>JSON_VALUE(@before,'$.name') THROW 52703,N'启停动作只能改变状态。',1;
                IF EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') d FULL JOIN OPENJSON(@before,'$.fields') b ON b.[key]=d.[key]
                    WHERE COALESCE(b.[key],d.[key]) NOT IN ('shipTypeName','shippingCompanyName','portName','terminalName','supportedShipTypeNames','roleName')
                    AND (d.[key] IS NULL OR b.[key] IS NULL OR d.value<>b.value OR (d.value IS NULL AND b.value IS NOT NULL) OR (d.value IS NOT NULL AND b.value IS NULL))
                    AND NOT (COALESCE(b.[key],d.[key]) IN ('lengthM','breadthM','maxDraftM','grossTonnage','deadweightT','maxDwt','longitude','latitude','capacityVesselCount','sortNo','shipTypeItemId','shippingCompanyId','portId','terminalId')
                        AND TRY_CONVERT(decimal(38,18),d.value) IS NOT NULL AND TRY_CONVERT(decimal(38,18),b.value) IS NOT NULL
                        AND TRY_CONVERT(decimal(38,18),d.value)=TRY_CONVERT(decimal(38,18),b.value))
                    AND NOT (COALESCE(b.[key],d.[key])='supportedShipTypeIds' AND NOT EXISTS(SELECT TRY_CONVERT(bigint,value) FROM STRING_SPLIT(d.value,',') EXCEPT SELECT TRY_CONVERT(bigint,value) FROM STRING_SPLIT(b.value,','))
                        AND NOT EXISTS(SELECT TRY_CONVERT(bigint,value) FROM STRING_SPLIT(b.value,',') EXCEPT SELECT TRY_CONVERT(bigint,value) FROM STRING_SPLIT(d.value,',')))) THROW 52703,N'启停动作只能改变状态。',1;
            END;
        END;
        IF @kind IN ('companies','ships') EXEC dbo.usp_write_reference_vessel @kind,@action,@id OUTPUT,@data;
        ELSE IF @kind IN ('ports','terminals','anchorages','berths') EXEC dbo.usp_write_reference_facility @kind,@action,@id OUTPUT,@data;
        ELSE EXEC dbo.usp_write_reference_governance @kind,@action,@operator_id,@id OUTPUT,@data,@password_hash;
        EXEC dbo.usp_reference_context @kind,@id,@after OUTPUT,@snapshot OUTPUT,@impacts OUTPUT;
        DECLARE @old_values TABLE(field nvarchar(150) PRIMARY KEY,value nvarchar(max));
        DECLARE @new_values TABLE(field nvarchar(150) PRIMARY KEY,value nvarchar(max));
        INSERT @old_values SELECT [key],value FROM OPENJSON(@before) WHERE [key] IN ('code','name','status') UNION ALL SELECT CONCAT('fields.',[key]),value FROM OPENJSON(@before,'$.fields') WHERE [key] NOT IN ('shipTypeName','shippingCompanyName','portName','terminalName','supportedShipTypeNames','roleName');
        INSERT @new_values SELECT [key],value FROM OPENJSON(@after) WHERE [key] IN ('code','name','status') UNION ALL SELECT CONCAT('fields.',[key]),value FROM OPENJSON(@after,'$.fields') WHERE [key] NOT IN ('shipTypeName','shippingCompanyName','portName','terminalName','supportedShipTypeNames','roleName');
        DECLARE @changes nvarchar(max)=(SELECT COALESCE(n.field,o.field) field,CASE COALESCE(n.field,o.field) WHEN 'fields.shipTypeItemId' THEN JSON_VALUE(@before,'$.fields.shipTypeName') WHEN 'fields.shippingCompanyId' THEN JSON_VALUE(@before,'$.fields.shippingCompanyName') WHEN 'fields.portId' THEN JSON_VALUE(@before,'$.fields.portName') WHEN 'fields.terminalId' THEN JSON_VALUE(@before,'$.fields.terminalName') WHEN 'fields.supportedShipTypeIds' THEN JSON_VALUE(@before,'$.fields.supportedShipTypeNames') WHEN 'fields.roleCode' THEN JSON_VALUE(@before,'$.fields.roleName') ELSE o.value END [before],CASE COALESCE(n.field,o.field) WHEN 'fields.shipTypeItemId' THEN JSON_VALUE(@after,'$.fields.shipTypeName') WHEN 'fields.shippingCompanyId' THEN JSON_VALUE(@after,'$.fields.shippingCompanyName') WHEN 'fields.portId' THEN JSON_VALUE(@after,'$.fields.portName') WHEN 'fields.terminalId' THEN JSON_VALUE(@after,'$.fields.terminalName') WHEN 'fields.supportedShipTypeIds' THEN JSON_VALUE(@after,'$.fields.supportedShipTypeNames') WHEN 'fields.roleCode' THEN JSON_VALUE(@after,'$.fields.roleName') ELSE n.value END [after] FROM @old_values o FULL JOIN @new_values n ON n.field=o.field
            WHERE o.value<>n.value OR (o.value IS NULL AND n.value IS NOT NULL) OR (o.value IS NOT NULL AND n.value IS NULL) ORDER BY COALESCE(n.field,o.field) FOR JSON PATH,INCLUDE_NULL_VALUES);
        DECLARE @audit nvarchar(max)=(SELECT @kind referenceKind,@action action,CONVERT(varchar(36),@request_key) referenceRequestKey,@fingerprint requestFingerprint,@reason reason,
            JSON_QUERY(@after) record,JSON_QUERY(COALESCE(@changes,N'[]')) changes FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),
            @table varchar(100)=CASE @kind WHEN 'companies' THEN 'shipping_company' WHEN 'ships' THEN 'ship' WHEN 'ports' THEN 'port' WHEN 'terminals' THEN 'terminal'
                WHEN 'anchorages' THEN 'anchorage' WHEN 'berths' THEN 'berth' WHEN 'ship-types' THEN 'dictionary_item' WHEN 'accounts' THEN 'user_account' END;
        INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
            VALUES(@table,CONVERT(varchar(100),@id),CASE @action WHEN 'CREATE' THEN 'INSERT' ELSE 'UPDATE' END,@before,@audit,@operator_id);
        COMMIT TRANSACTION;
        SELECT (SELECT @kind kind,CONVERT(varchar(20),@id) id,@action action,CONVERT(bit,0) replayed FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) result;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
        IF ERROR_NUMBER() IN (2601,2627) THROW 52707,N'资料代码、IMO、MMSI或账号已存在。',1;
        THROW;
    END CATCH;
END;
GO
