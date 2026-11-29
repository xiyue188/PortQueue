/*
   可选合成场景，依赖 05、10、13、15 和 19。首次执行以当时的数据库时钟为基准，靠近午夜时窗口可跨日。
   已发生的申请和版本作为历史快照导入，实际事件由既有事务过程登记。
   以追加审计的来源标识核对整批执行，展示编号、后续状态或时间改动不会触发重建。
*/
USE [PortQueue];
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET ARITHABORT ON;
SET NUMERIC_ROUNDABORT OFF;
BEGIN TRY
    BEGIN TRANSACTION;
    DECLARE @lock int,@source varchar(40)='stage5-berth-scenarios-v1';
    EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',
        @LockOwner='Transaction',@LockTimeout=10000;
    IF @lock<0 THROW 53930,'泊位场景正在被其他事务使用，请重试。',1;

    DECLARE @imported int=(SELECT COUNT(*) FROM dbo.audit_log
        WHERE table_name='arrival_appointment' AND operation_type='INSERT' AND JSON_VALUE(new_data_json,'$.seed_source')=@source);
    IF @imported=4
    BEGIN
        COMMIT TRANSACTION;
        RETURN;
    END;
    IF @imported<>0 THROW 53931,'泊位场景的历史来源记录不完整，请核对数据库。',1;

    DECLARE @port bigint=(SELECT port_id FROM dbo.port WHERE port_code='SH-YS' AND status_code='ENABLED'),
        @type bigint=(SELECT dictionary_item_id FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE' AND item_code='CONTAINER' AND is_enabled=1),
        @company bigint=(SELECT company_id FROM dbo.shipping_company WHERE company_code='PQ-HL' AND status_code='ACTIVE'),
        @dispatcher bigint=(SELECT user_id FROM dbo.user_account WHERE username='scenario.dispatcher' AND role_code='DISPATCHER' AND status_code='ENABLED'),
        @reviewer bigint=(SELECT user_id FROM dbo.user_account WHERE username='scenario.reviewer' AND role_code='REVIEWER' AND status_code='ENABLED'),
        @admin bigint=(SELECT TOP(1) user_id FROM dbo.user_account WHERE role_code='ADMIN' AND status_code='ENABLED'
            ORDER BY CASE WHEN username='demo.admin' THEN 0 ELSE 1 END,user_id);
    IF @port IS NULL OR @type IS NULL OR @company IS NULL OR @dispatcher IS NULL OR @reviewer IS NULL
        OR (SELECT COUNT(*) FROM dbo.role WHERE role_code IN('DISPATCHER','REVIEWER') AND status_code='ENABLED')<>2
        THROW 53932,'缺少启用的主港、箱船船型、场景公司或操作账号。',1;

    DECLARE @resources TABLE(resource_no int PRIMARY KEY,berth_id bigint UNIQUE,old_name nvarchar(100),new_name nvarchar(100),old_json nvarchar(max));
    INSERT @resources
    SELECT names.resource_no,b.berth_id,b.berth_name,names.new_name,
        (SELECT b.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER)
    FROM (VALUES(1,'T-A','B-01',N'集装箱1号泊位'),
        (2,'PQ-CT','PQ-C01',N'集装箱2号泊位'),
        (3,'PQ-DEMO-T','PQ-DEMO-B',N'综合泊位')) names(resource_no,terminal_code,berth_code,new_name)
    JOIN dbo.terminal t ON t.port_id=@port AND t.terminal_code=names.terminal_code AND t.status_code='AVAILABLE'
    JOIN dbo.berth b ON b.terminal_id=t.terminal_id AND b.berth_code=names.berth_code AND b.status_code='AVAILABLE'
    JOIN dbo.berth_ship_type bt ON bt.berth_id=b.berth_id AND bt.ship_type_item_id=@type AND bt.relation_status='ENABLED'
    WHERE b.length_m>=180 AND b.max_draft_m>=9 AND (b.max_dwt IS NULL OR b.max_dwt>=32000);
    IF (SELECT COUNT(*) FROM @resources)<>3 THROW 53933,'场景所需泊位缺失、停用或和样例船型不兼容。',1;

    UPDATE b SET berth_name=r.new_name
    FROM dbo.berth b JOIN @resources r ON r.berth_id=b.berth_id
    WHERE (r.resource_no=1 AND r.old_name=N'Berth 01')
        OR (r.resource_no=2 AND r.old_name=N'集装箱 01 号泊位')
        OR (r.resource_no=3 AND r.old_name IN(N'Demo Berth',N'综合作业泊位'));
    INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
    SELECT 'berth',CONVERT(varchar(100),b.berth_id),'UPDATE',r.old_json,
        (SELECT b.*,@source AS seed_source FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),COALESCE(@admin,@dispatcher)
    FROM dbo.berth b JOIN @resources r ON r.berth_id=b.berth_id WHERE b.berth_name<>r.old_name;

    DECLARE @now datetime2(7)=SYSUTCDATETIME();
    -- 整分钟基准让历史事件早于导入，待办理窗口晚于导入，上海日期允许自然跨越午夜。
    DECLARE @anchor datetime2(0)=DATETIME2FROMPARTS(YEAR(@now),MONTH(@now),DAY(@now),
        DATEPART(hour,@now),DATEPART(minute,@now),0,0,0);
    DECLARE @scenarios TABLE(seq int PRIMARY KEY,ship_name nvarchar(100),mmsi char(9),resource_no int,start_min int,end_min int);
    INSERT @scenarios VALUES
        (1,N'海岚朝晖','990050001',1,-180,-85),
        (2,N'海岚海越','990050002',1,-45,105),
        (3,N'海岚晨星','990050003',3,35,145),
        (4,N'海岚云帆','990050004',2,70,205);
    DECLARE @seq int=1,@ship_name nvarchar(100),@mmsi char(9),@imo varchar(7),@berth bigint,@start datetime2(0),@finish datetime2(0),
        @arrive datetime2(0),@depart datetime2(0),@submitted datetime2(0),@reviewed datetime2(0),
        @revised datetime2(0),@confirmed datetime2(0),@actual datetime2(0),@candidate_finish datetime2(0),
        @ship bigint,@call bigint,@appointment bigint,@plan bigint,@revision bigint,@request uniqueidentifier,
        @number_date char(8),@digits varchar(20),@placeholder varchar(32),@candidate bigint;

    WHILE @seq<=4
    BEGIN
        SELECT @ship_name=s.ship_name,@mmsi=s.mmsi,@berth=r.berth_id,
            @start=DATEADD(minute,s.start_min,@anchor),@finish=DATEADD(minute,s.end_min,@anchor)
        FROM @scenarios s JOIN @resources r ON r.resource_no=s.resource_no WHERE s.seq=@seq;
        SET @arrive=DATEADD(minute,-20,@start);
        SET @depart=DATEADD(hour,1,@finish);
        SET @submitted=DATEADD(day,-2,@arrive);
        SET @reviewed=DATEADD(day,-1,@arrive);
        SET @revised=DATEADD(hour,2,@reviewed);
        SET @confirmed=DATEADD(hour,1,@revised);
        SET @number_date=CONVERT(char(8),DATEADD(hour,8,@submitted),112);
        SET @placeholder=REPLACE(CONVERT(char(36),NEWID()),'-','');
        -- 合成 IMO 使用保留的本项目编号段，并带标准校验位。
        SET @imo=CONCAT('98050',@seq,(9*7+8*6+5*4+@seq*2)%10);
        IF EXISTS(SELECT 1 FROM dbo.ship WHERE mmsi=@mmsi OR imo_no=@imo)
            THROW 53934,'泊位场景编号已被占用，请核对来源。',1;

        INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,deadweight_t,shipping_company_id,status_code)
        VALUES(@imo,@mmsi,@ship_name,@type,180,27,11,32000,@company,'ACTIVE');
        SET @ship=SCOPE_IDENTITY();
        INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,planned_departure_at,cargo_teu,call_status_code)
        VALUES(CONCAT('PC',@placeholder),@ship,@arrive,@depart,380+@seq*65,'PLANNED');
        SET @call=SCOPE_IDENTITY();
        SET @digits=CONVERT(varchar(20),@call);
        UPDATE dbo.port_call SET call_no=CONCAT('PC-',@number_date,'-',REPLICATE('0',CASE WHEN LEN(@digits)<6 THEN 6-LEN(@digits) ELSE 0 END),@digits)
        WHERE port_call_id=@call;
        INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,
            estimated_operation_hours,declared_draft_m,priority_level,appointment_status_code,submitted_at,reviewed_by,reviewed_at,review_comment)
        VALUES(CONCAT('PQ',@placeholder),@call,@arrive,@depart,2,9,2,'APPROVED',@submitted,@reviewer,@reviewed,N'船型、申报吃水及到港窗口已核验。');
        SET @appointment=SCOPE_IDENTITY();
        SET @digits=CONVERT(varchar(20),@appointment);
        UPDATE dbo.arrival_appointment SET appointment_no=CONCAT('PQ-',@number_date,'-',REPLICATE('0',CASE WHEN LEN(@digits)<6 THEN 6-LEN(@digits) ELSE 0 END),@digits)
        WHERE appointment_id=@appointment;
        INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
        VALUES('ship',CONVERT(varchar(100),@ship),'INSERT',
                (SELECT s.*,@source AS seed_source FROM dbo.ship s WHERE s.ship_id=@ship FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher),
            ('port_call',CONVERT(varchar(100),@call),'INSERT',
                (SELECT c.*,@source AS seed_source FROM dbo.port_call c WHERE c.port_call_id=@call FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher),
            ('arrival_appointment',CONVERT(varchar(100),@appointment),'INSERT',
                (SELECT a.*,@source AS seed_source FROM dbo.arrival_appointment a WHERE a.appointment_id=@appointment FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);

        IF @seq<=2
        BEGIN
            -- 历史确认先于进港，受同一事务锁保护并核对现有正式窗口和实际占用。
            IF EXISTS(SELECT 1 FROM dbo.berth_plan_revision r JOIN dbo.berth_plan p ON p.berth_plan_id=r.berth_plan_id
                WHERE r.berth_id=@berth AND r.is_current=1 AND r.confirmed_at IS NOT NULL
                    AND p.plan_status_code IN('CONFIRMED','EXECUTING','COMPLETED')
                    AND r.planned_berthing_at<@finish AND r.planned_unberthing_at>@start)
                OR EXISTS(SELECT 1 FROM dbo.v_port_event e
                    JOIN dbo.berth_plan_revision r ON r.revision_id=e.executed_revision_id
                    WHERE e.event_type_code='BERTHING' AND r.berth_id=@berth
                        AND (@seq=2 OR e.event_time<@finish) AND NOT EXISTS(
                            SELECT 1 FROM dbo.v_port_event l WHERE l.appointment_id=e.appointment_id
                                AND l.event_type_code='UNBERTHING' AND l.executed_revision_id=e.executed_revision_id AND l.event_time<=@start))
                THROW 53935,'集装箱1号泊位已有重叠计划或实际占用，请核对到访。',1;

            INSERT dbo.berth_plan(appointment_id,plan_status_code,created_at,updated_at)
            VALUES(@appointment,'CONFIRMED',@revised,@confirmed);
            SET @plan=SCOPE_IDENTITY();
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,
                revision_reason,revised_by,revised_at,confirmed_by,confirmed_at,is_current)
            VALUES(@plan,1,@berth,@start,@finish,N'连续箱船作业的已确认时间窗',@dispatcher,@revised,@dispatcher,@confirmed,1);
            SET @revision=SCOPE_IDENTITY();
            INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
            VALUES('berth_plan',CONVERT(varchar(100),@plan),'INSERT',
                    (SELECT p.*,@source AS seed_source FROM dbo.berth_plan p WHERE p.berth_plan_id=@plan FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher),
                ('berth_plan_revision',CONVERT(varchar(100),@revision),'INSERT',
                    (SELECT r.*,@source AS seed_source FROM dbo.berth_plan_revision r WHERE r.revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);
            IF @seq=2
            BEGIN
                -- 执行前拟调泊候选保留待确认历史，实际靠泊使用当时唯一的确认版本。
                INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,
                    revision_reason,revised_by,revised_at,is_current)
                SELECT @plan,2,berth_id,DATEADD(minute,15,@start),DATEADD(minute,15,@finish),
                    N'进港前曾拟调至集装箱2号泊位，未确认',@dispatcher,DATEADD(hour,1,@confirmed),0
                FROM @resources WHERE resource_no=2;
                SET @candidate=SCOPE_IDENTITY();
                INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@candidate),'INSERT',
                    (SELECT r.*,@source AS seed_source FROM dbo.berth_plan_revision r WHERE r.revision_id=@candidate FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);
            END;
            EXEC dbo.usp_record_port_entry @appointment,@arrive,@dispatcher,N'泊位场景导入的进港事实';
            SET @actual=DATEADD(minute,5,@start);
            EXEC dbo.usp_record_berth_event @appointment,'BERTHING',@actual,@revision,@dispatcher,N'泊位场景导入的靠泊事实';
            IF @seq=1
                EXEC dbo.usp_record_berth_event @appointment,'UNBERTHING',@finish,@revision,@dispatcher,N'泊位场景导入的离泊事实';
        END
        ELSE
        BEGIN
            SET @request=NEWID();
            EXEC dbo.usp_operate_berth_plan 'SAVE_DRAFT',@appointment,@request,NULL,NULL,@dispatcher,
                @berth,@start,@finish,N'根据船期与可用泊位编制窗口';
            IF @seq=3
            BEGIN
                SELECT @revision=r.revision_id FROM dbo.berth_plan p JOIN dbo.berth_plan_revision r ON r.berth_plan_id=p.berth_plan_id
                WHERE p.appointment_id=@appointment AND r.is_current=1;
                SET @request=NEWID();
                EXEC dbo.usp_operate_berth_plan 'CONFIRM',@appointment,@request,@revision,@revision,@dispatcher,
                    @revision_id=@revision,@expected_plan_status_code='DRAFT';
                SET @request=NEWID();
                SET @candidate_finish=DATEADD(minute,35,@finish);
                EXEC dbo.usp_operate_berth_plan 'SAVE_ADJUSTMENT',@appointment,@request,@revision,@revision,@dispatcher,
                    @berth,@start,@candidate_finish,N'待核对装卸批次，拟延长作业窗口35分钟',@expected_plan_status_code='CONFIRMED';
            END;
        END;
        SET @seq+=1;
    END;
    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
GO
