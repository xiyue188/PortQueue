/* 7D2：港口、码头、锚地、泊位能力维护。仅由25事务分派，不直接授权。 */
USE [PortQueue];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO
CREATE OR ALTER PROCEDURE dbo.usp_write_reference_facility @kind varchar(20),@action varchar(20),@id bigint OUTPUT,@data nvarchar(max)
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @code nvarchar(150)=JSON_VALUE(@data,'$.code'),@name nvarchar(150)=JSON_VALUE(@data,'$.name'),@status varchar(30)=JSON_VALUE(@data,'$.status'),
        @port bigint=TRY_CONVERT(bigint,JSON_VALUE(@data,'$.fields.portId')),@terminal bigint=TRY_CONVERT(bigint,JSON_VALUE(@data,'$.fields.terminalId')),
        @longitude decimal(38,18)=TRY_CONVERT(decimal(38,18),JSON_VALUE(@data,'$.fields.longitude')),@latitude decimal(38,18)=TRY_CONVERT(decimal(38,18),JSON_VALUE(@data,'$.fields.latitude'));
    IF LEN(@name)>100 OR LEN(@code)>30 OR @code COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%' THROW 52703,N'设施代码或名称无效。',1;
    IF @kind IN ('ports','anchorages') AND (@longitude NOT BETWEEN -180 AND 180 OR @latitude NOT BETWEEN -90 AND 90 OR @longitude<>ROUND(@longitude,6) OR @latitude<>ROUND(@latitude,6)
        OR (JSON_VALUE(@data,'$.fields.longitude') IS NOT NULL AND @longitude IS NULL) OR (JSON_VALUE(@data,'$.fields.latitude') IS NOT NULL AND @latitude IS NULL)) THROW 52703,N'经纬度或精度无效。',1;
    IF @kind='ports'
    BEGIN
        DECLARE @country nvarchar(4000)=JSON_VALUE(@data,'$.fields.countryCode'),@timezone nvarchar(4000)=JSON_VALUE(@data,'$.fields.timezone');
        IF @status IS NULL OR @status COLLATE Latin1_General_100_BIN2 NOT IN ('ENABLED','DISABLED') OR LEN(@code)>10 OR LEN(@country)<>2 OR @country COLLATE Latin1_General_100_BIN2 LIKE '%[^A-Z]%'
            OR @country IS NULL OR NULLIF(LTRIM(RTRIM(@timezone)),N'') IS NULL OR LEN(@timezone)>40 OR @timezone COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%'
            OR EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] NOT IN ('countryCode','timezone','longitude','latitude')) THROW 52703,N'港口资料无效。',1;
        IF @action<>'CREATE' AND @code<>(SELECT port_code FROM dbo.port WHERE port_id=@id) THROW 52709,N'港口代码创建后不可改变。',1;
        IF @code='SH-YS' AND (@action='CREATE' OR @status<>'ENABLED' OR @timezone<>(SELECT timezone FROM dbo.port WHERE port_id=@id)) THROW 52709,N'本港代码、启用状态和时区受保护。',1;
        IF @status='DISABLED' AND (EXISTS(SELECT 1 FROM dbo.terminal WHERE port_id=@id AND status_code<>'DISABLED') OR EXISTS(SELECT 1 FROM dbo.anchorage WHERE port_id=@id AND status_code<>'DISABLED')
            OR EXISTS(SELECT 1 FROM dbo.port_call pc JOIN dbo.arrival_appointment a ON a.port_call_id=pc.port_call_id WHERE (pc.previous_port_id=@id OR pc.next_port_id=@id) AND (a.appointment_status_code IN ('DRAFT','PENDING','APPROVED') OR pc.call_status_code='IN_PROGRESS')))
            THROW 52706,N'港口仍有关联启用设施或未结束预约。',1;
        IF @action='CREATE'
        BEGIN
            INSERT dbo.port(port_code,port_name,country_code,timezone,longitude,latitude,status_code) VALUES(@code,@name,@country,@timezone,@longitude,@latitude,@status);
            SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.port SET port_name=@name,country_code=@country,timezone=@timezone,longitude=@longitude,latitude=@latitude,status_code=@status WHERE port_id=@id;
    END
    ELSE IF @kind='terminals'
    BEGIN
        DECLARE @terminal_type nvarchar(4000)=JSON_VALUE(@data,'$.fields.terminalTypeCode'),@phone nvarchar(4000)=JSON_VALUE(@data,'$.fields.contactPhone');
        IF @status IS NULL OR @status COLLATE Latin1_General_100_BIN2 NOT IN ('AVAILABLE','MAINTENANCE','DISABLED') OR @port IS NULL OR @port<=0 OR LEN(@terminal_type)>30 OR LEN(@phone)>30
            OR @terminal_type COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%' OR @phone COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%'
            OR EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] NOT IN ('portId','terminalTypeCode','contactPhone')) THROW 52703,N'码头资料无效。',1;
        IF @action<>'CREATE' AND EXISTS(SELECT 1 FROM dbo.terminal WHERE terminal_id=@id AND (terminal_code<>@code OR port_id<>@port)) THROW 52709,N'码头代码和所属港口创建后不可改变。',1;
        IF (@action='CREATE' OR @status='AVAILABLE') AND NOT EXISTS(SELECT 1 FROM dbo.port WHERE port_id=@port AND status_code='ENABLED') THROW 52706,N'所属港口未启用。',1;
        IF @status<>'AVAILABLE' AND EXISTS(SELECT 1 FROM dbo.berth WHERE terminal_id=@id AND status_code<>'DISABLED') THROW 52706,N'请先处理码头下的启用泊位。',1;
        IF EXISTS(SELECT 1 FROM dbo.terminal WHERE terminal_id=@id AND ISNULL(terminal_type_code,'')<>ISNULL(@terminal_type,''))
            AND EXISTS(SELECT 1 FROM dbo.berth_plan bp JOIN dbo.berth_plan_revision br ON br.berth_plan_id=bp.berth_plan_id JOIN dbo.berth b ON b.berth_id=br.berth_id WHERE b.terminal_id=@id AND bp.plan_status_code IN ('DRAFT','CONFIRMED','EXECUTING'))
            THROW 52706,N'码头存在有效计划，不能直接改变作业类型。',1;
        IF @action='CREATE'
        BEGIN
            INSERT dbo.terminal(port_id,terminal_code,terminal_name,terminal_type_code,contact_phone,status_code) VALUES(@port,@code,@name,@terminal_type,@phone,@status);
            SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.terminal SET terminal_name=@name,terminal_type_code=@terminal_type,contact_phone=@phone,status_code=@status WHERE terminal_id=@id;
    END
    ELSE IF @kind='anchorages'
    BEGIN
        DECLARE @anchorage_type nvarchar(4000)=JSON_VALUE(@data,'$.fields.anchorageTypeCode'),@capacity int=TRY_CONVERT(int,JSON_VALUE(@data,'$.fields.capacityVesselCount'));
        IF @status IS NULL OR @status COLLATE Latin1_General_100_BIN2 NOT IN ('AVAILABLE','RESTRICTED','DISABLED') OR @port IS NULL OR @port<=0 OR LEN(@anchorage_type)>30 OR NULLIF(LTRIM(RTRIM(@anchorage_type)),N'') IS NULL
            OR @anchorage_type COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%' OR @capacity<0 OR (JSON_VALUE(@data,'$.fields.capacityVesselCount') IS NOT NULL AND @capacity IS NULL)
            OR EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] NOT IN ('portId','anchorageTypeCode','capacityVesselCount','longitude','latitude')) THROW 52703,N'锚地资料无效。',1;
        IF @action<>'CREATE' AND EXISTS(SELECT 1 FROM dbo.anchorage WHERE anchorage_id=@id AND (anchorage_code<>@code OR port_id<>@port)) THROW 52709,N'锚地代码和所属港口创建后不可改变。',1;
        IF (@action='CREATE' OR @status='AVAILABLE') AND NOT EXISTS(SELECT 1 FROM dbo.port WHERE port_id=@port AND status_code='ENABLED') THROW 52706,N'所属港口未启用。',1;
        DECLARE @present int=(SELECT COUNT(*) FROM dbo.v_anchorage_queue WHERE anchorage_id=@id AND entered_anchorage_at IS NOT NULL AND left_anchorage_at IS NULL);
        IF @capacity<@present THROW 52706,N'锚地容量不能小于实际在场船数。',1;
        IF (@status<>'AVAILABLE' OR EXISTS(SELECT 1 FROM dbo.anchorage WHERE anchorage_id=@id AND anchorage_type_code<>@anchorage_type))
            AND (@present>0 OR EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry WHERE anchorage_id=@id AND queue_status_code IN ('WAITING','ASSIGNED'))) THROW 52706,N'锚地存在有效队列或实际在场，不能停用、限制或改变类型。',1;
        IF @action='CREATE'
        BEGIN
            INSERT dbo.anchorage(port_id,anchorage_code,anchorage_name,anchorage_type_code,capacity_vessel_count,longitude,latitude,status_code) VALUES(@port,@code,@name,@anchorage_type,@capacity,@longitude,@latitude,@status);
            SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.anchorage SET anchorage_name=@name,anchorage_type_code=@anchorage_type,capacity_vessel_count=@capacity,longitude=@longitude,latitude=@latitude,status_code=@status WHERE anchorage_id=@id;
    END
    ELSE IF @kind='berths'
    BEGIN
        DECLARE @berth_type nvarchar(4000)=JSON_VALUE(@data,'$.fields.berthTypeCode'),@remark nvarchar(4000)=JSON_VALUE(@data,'$.fields.remark'),@ids nvarchar(4000)=JSON_VALUE(@data,'$.fields.supportedShipTypeIds'),
            @length decimal(38,18)=TRY_CONVERT(decimal(38,18),JSON_VALUE(@data,'$.fields.lengthM')),@draft decimal(38,18)=TRY_CONVERT(decimal(38,18),JSON_VALUE(@data,'$.fields.maxDraftM')),
            @dwt decimal(38,18)=TRY_CONVERT(decimal(38,18),JSON_VALUE(@data,'$.fields.maxDwt'));
        IF @status IS NULL OR @status COLLATE Latin1_General_100_BIN2 NOT IN ('AVAILABLE','MAINTENANCE','DISABLED') OR @terminal IS NULL OR @terminal<=0 OR LEN(@berth_type)>30 OR LEN(@remark)>500
            OR @berth_type COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%' OR @length IS NULL OR @length<=0 OR @length>99999.99 OR @length<>ROUND(@length,2)
            OR @draft IS NULL OR @draft<=0 OR @draft>9999.99 OR @draft<>ROUND(@draft,2) OR @dwt<=0 OR @dwt>9999999999.99 OR @dwt<>ROUND(@dwt,2)
            OR (JSON_VALUE(@data,'$.fields.maxDwt') IS NOT NULL AND @dwt IS NULL)
            OR EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] NOT IN ('terminalId','berthTypeCode','lengthM','maxDraftM','maxDwt','remark','supportedShipTypeIds')) THROW 52703,N'泊位能力、字段或精度无效。',1;
        IF @action<>'CREATE' AND EXISTS(SELECT 1 FROM dbo.berth WHERE berth_id=@id AND (berth_code<>@code OR terminal_id<>@terminal)) THROW 52709,N'泊位代码和所属码头创建后不可改变。',1;
        IF (@action='CREATE' OR @status='AVAILABLE') AND NOT EXISTS(SELECT 1 FROM dbo.terminal t JOIN dbo.port p ON p.port_id=t.port_id WHERE t.terminal_id=@terminal AND t.status_code='AVAILABLE' AND p.status_code='ENABLED') THROW 52706,N'所属码头或港口不可用。',1;
        DECLARE @types TABLE(id bigint PRIMARY KEY);
        IF NULLIF(@ids,N'') IS NOT NULL
        BEGIN
            IF @ids COLLATE Latin1_General_100_BIN2 LIKE N'%[^0-9,]%' OR @ids LIKE N',%' OR @ids LIKE N'%,' OR @ids LIKE N'%,,%'
                OR EXISTS(SELECT 1 FROM STRING_SPLIT(@ids,',') WHERE TRY_CONVERT(bigint,value) IS NULL OR TRY_CONVERT(bigint,value)<=0)
                OR EXISTS(SELECT TRY_CONVERT(bigint,value) FROM STRING_SPLIT(@ids,',') GROUP BY TRY_CONVERT(bigint,value) HAVING COUNT(*)>1) THROW 52703,N'支持船型必须为不重复的有效ID。',1;
            INSERT @types SELECT TRY_CONVERT(bigint,value) FROM STRING_SPLIT(@ids,',');
        END;
        IF EXISTS(SELECT 1 FROM @types x LEFT JOIN dbo.dictionary_item d ON d.dictionary_item_id=x.id WHERE d.dictionary_type IS NULL OR d.dictionary_type<>'SHIP_TYPE' OR d.is_enabled<>1) THROW 52706,N'支持船型必须为启用的SHIP_TYPE。',1;
        DECLARE @changed bit=CASE WHEN EXISTS(SELECT 1 FROM dbo.berth WHERE berth_id=@id AND (ISNULL(berth_type_code,'')<>ISNULL(@berth_type,'') OR length_m<>@length OR max_draft_m<>@draft OR ISNULL(max_dwt,-1)<>ISNULL(@dwt,-1)))
            OR EXISTS(SELECT id FROM @types EXCEPT SELECT ship_type_item_id FROM dbo.berth_ship_type WHERE berth_id=@id AND relation_status='ENABLED')
            OR EXISTS(SELECT ship_type_item_id FROM dbo.berth_ship_type WHERE berth_id=@id AND relation_status='ENABLED' EXCEPT SELECT id FROM @types) THEN 1 ELSE 0 END;
        IF (@status<>'AVAILABLE' OR @changed=1) AND (EXISTS(SELECT 1 FROM dbo.berth_plan bp JOIN dbo.berth_plan_revision br ON br.berth_plan_id=bp.berth_plan_id WHERE br.berth_id=@id AND bp.plan_status_code IN ('DRAFT','CONFIRMED','EXECUTING'))
            OR EXISTS(SELECT 1 FROM dbo.v_port_event e JOIN dbo.berth_plan_revision er ON er.revision_id=e.executed_revision_id WHERE er.berth_id=@id AND e.event_type_code='BERTHING' AND NOT EXISTS(SELECT 1 FROM dbo.v_port_event l WHERE l.appointment_id=e.appointment_id AND l.event_type_code='UNBERTHING')))
            THROW 52706,N'泊位存在有效计划或未离泊事实，不能停用或直接改变能力及支持船型。',1;
        IF @action='CREATE'
        BEGIN
            INSERT dbo.berth(terminal_id,berth_code,berth_name,berth_type_code,length_m,max_draft_m,max_dwt,status_code,remark) VALUES(@terminal,@code,@name,@berth_type,@length,@draft,@dwt,@status,@remark);
            SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.berth SET berth_name=@name,berth_type_code=@berth_type,length_m=@length,max_draft_m=@draft,max_dwt=@dwt,status_code=@status,remark=@remark WHERE berth_id=@id;
        -- 关系只启停和补充，不删除历史支持项；集合按ID规范读取。
        UPDATE dbo.berth_ship_type SET relation_status='DISABLED' WHERE berth_id=@id AND relation_status='ENABLED' AND ship_type_item_id NOT IN (SELECT id FROM @types);
        UPDATE bs SET relation_status='ENABLED' FROM dbo.berth_ship_type bs JOIN @types x ON x.id=bs.ship_type_item_id WHERE bs.berth_id=@id AND bs.relation_status<>'ENABLED';
        INSERT dbo.berth_ship_type(berth_id,ship_type_item_id,relation_status) SELECT @id,x.id,'ENABLED' FROM @types x WHERE NOT EXISTS(SELECT 1 FROM dbo.berth_ship_type WHERE berth_id=@id AND ship_type_item_id=x.id);
    END
    ELSE THROW 52703,N'不支持的设施类别。',1;
END;
GO
