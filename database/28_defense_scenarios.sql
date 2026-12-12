/* 答辩场景：仅向新建的独立答辩库导入有来源的合成业务，绝不重置开发库。
   历史申请/审批/确认是导入的业务快照；created_at、审计operated_at保留真实导入时间。
   实际入离锚、进港、靠离泊均调用现有事务过程，未发生的时间只用于预约及计划。
   调用者在同一连接设置 defense_as_of（UTC datetime2）及 defense_target_date（date）。 */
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
IF DB_NAME() NOT LIKE 'PortQueueDefense[_]%' THROW 53950,N'答辩场景只能导入独立 PortQueueDefense_ 数据库。',1;
DECLARE @as_of datetime2(0)=TRY_CONVERT(datetime2(0),SESSION_CONTEXT(N'defense_as_of')),
    @target date=TRY_CONVERT(date,SESSION_CONTEXT(N'defense_target_date')),
    @source varchar(40)='defense-20261216-v1';
IF @as_of IS NULL OR @as_of>SYSUTCDATETIME() OR @target IS NULL
    THROW 53951,N'必须提供不晚于真实时钟的UTC快照时间及答辩日期。',1;
-- The source tag is an immutable import version retained for old snapshots; the actual date is @target.
DECLARE @defense_start datetime2(0)=COALESCE(TRY_CONVERT(datetime2(0),SESSION_CONTEXT(N'defense_starts_at')),DATEADD(minute,330,CONVERT(datetime2(0),@target))),
    @defense_end datetime2(0)=COALESCE(TRY_CONVERT(datetime2(0),SESSION_CONTEXT(N'defense_ends_at')),DATEADD(hour,6,CONVERT(datetime2(0),@target)));
IF @defense_end<=@defense_start OR CONVERT(date,DATEADD(hour,8,@defense_start))<>@target
    OR CONVERT(date,DATEADD(hour,8,@defense_end))<>@target
    THROW 53951,N'答辩起止时刻必须按UTC传入，且属于同一答辩日期、结束晚于开始。',1;
BEGIN TRY
    BEGIN TRANSACTION;
    DECLARE @lock int;
    EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
    IF @lock<0 THROW 53952,N'业务正在办理，请稍后准备答辩数据。',1;
    IF EXISTS(SELECT 1 FROM dbo.audit_log WHERE JSON_VALUE(new_data_json,'$.seed_source')=@source)
    BEGIN
        IF NOT EXISTS(SELECT 1 FROM dbo.audit_log WHERE table_name='defense_dataset' AND record_id=@source
            AND TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.dataset_as_of'))=@as_of
            AND TRY_CONVERT(date,JSON_VALUE(new_data_json,'$.target_date'))=@target
            AND COALESCE(TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.defense_starts_at')),@defense_start)=@defense_start
            AND COALESCE(TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.defense_ends_at')),@defense_end)=@defense_end)
            THROW 53953,N'该库已有其他快照或未完整导入；请创建新答辩库，不能移动既有业务时间。',1;
        COMMIT;
        RETURN;
    END;
    IF EXISTS(SELECT 1 FROM dbo.port_call) OR EXISTS(SELECT 1 FROM dbo.port_event) OR EXISTS(SELECT 1 FROM dbo.ship)
        THROW 53954,N'目标库不是空业务库；保留原记录，请另建答辩快照。',1;
    DECLARE @admin bigint=(SELECT user_id FROM dbo.user_account WHERE username='pq.admin' AND role_code='ADMIN' AND status_code='ENABLED'),
        @dispatcher bigint=(SELECT user_id FROM dbo.user_account WHERE username='pq.dispatcher' AND role_code='DISPATCHER' AND status_code='ENABLED'),
        @reviewer bigint=(SELECT user_id FROM dbo.user_account WHERE username='pq.reviewer' AND role_code='REVIEWER' AND status_code='ENABLED'),
        @recorder bigint=(SELECT user_id FROM dbo.user_account WHERE username='pq.recorder' AND role_code='RECORDER' AND status_code='ENABLED'),
        @port bigint=(SELECT port_id FROM dbo.port WHERE port_code='SH-YS');
    IF @admin IS NULL OR @dispatcher IS NULL OR @reviewer IS NULL OR @recorder IS NULL OR @port IS NULL
        THROW 53955,N'先部署05参考资料和四个真实演示账号。',1;
    DECLARE @placeholder_account nvarchar(max)=(SELECT * FROM dbo.user_account WHERE username='demo.dispatcher' FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
    UPDATE dbo.user_account SET display_name=N'历史占位账号',status_code='DISABLED' WHERE username='demo.dispatcher';
    -- 占位账号不能登录；审计只保留公开账号资料，不包含密码散列。
    INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
    SELECT 'user_account',CONVERT(varchar(100),user_id),'UPDATE',
        JSON_MODIFY(@placeholder_account,'$.password_hash',NULL),
        (SELECT u.user_id,u.username,u.display_name,u.role_code,u.status_code,@source seed_source FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),@admin
    FROM dbo.user_account u WHERE username='demo.dispatcher';

    -- 先保留05参考资料原快照。中文名称与能力只在本独立库调整，稳定代码不改写。
    DECLARE @reference_before TABLE(kind varchar(40),id varchar(100),data nvarchar(max));
    INSERT @reference_before
    SELECT 'shipping_company',CONVERT(varchar(100),company_id),(SELECT c.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.shipping_company c
    UNION ALL SELECT 'dictionary_item',CONVERT(varchar(100),dictionary_item_id),(SELECT d.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.dictionary_item d
    UNION ALL SELECT 'role',role_code,(SELECT r.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.role r
    UNION ALL SELECT 'terminal',CONVERT(varchar(100),terminal_id),(SELECT t.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.terminal t
    UNION ALL SELECT 'anchorage',CONVERT(varchar(100),anchorage_id),(SELECT a.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.anchorage a
    UNION ALL SELECT 'berth',CONVERT(varchar(100),berth_id),(SELECT b.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.berth b;
    UPDATE dbo.role SET role_name=CASE role_code WHEN 'ADMIN' THEN N'系统管理员' WHEN 'DISPATCHER' THEN N'调度员' WHEN 'REVIEWER' THEN N'审核员' WHEN 'RECORDER' THEN N'记录员' END;
    UPDATE dbo.dictionary_item SET item_name=CASE item_code WHEN 'CONTAINER' THEN N'集装箱船' WHEN 'BULK' THEN N'散货船' WHEN 'GENERAL' THEN N'杂货船' WHEN 'TANKER' THEN N'油船' ELSE item_name END WHERE dictionary_type='SHIP_TYPE';
    UPDATE dbo.dictionary_item SET item_name=CASE dictionary_type WHEN 'TERMINAL_TYPE' THEN N'集装箱码头' WHEN 'BERTH_TYPE' THEN N'集装箱泊位' WHEN 'ANCHORAGE_TYPE' THEN CASE item_code WHEN 'OUTER' THEN N'港外锚地' ELSE N'港内锚地' END ELSE item_name END WHERE dictionary_type<>'SHIP_TYPE';
    UPDATE dbo.shipping_company SET company_name=N'海岚航运',contact_name=N'陈航',contact_phone='021-55501001' WHERE company_code='DEMO-SC';
    INSERT dbo.shipping_company(company_code,company_name,contact_name,contact_phone,status_code) VALUES
        ('PQ-YH',N'远海集运',N'林远','021-55501002','ACTIVE'),('PQ-JH',N'江海航运',N'周宁','021-55501003','ACTIVE'),
        ('PQ-DF',N'东帆物流',N'徐帆','021-55501004','ACTIVE');
    INSERT dbo.port(port_code,port_name,country_code,timezone,status_code) VALUES
        ('CN-NGB',N'宁波舟山港','CN','Asia/Shanghai','ENABLED'),('CN-XMN',N'厦门港','CN','Asia/Shanghai','ENABLED'),
        ('SG-SIN',N'新加坡港','SG','Asia/Singapore','ENABLED'),('KR-PUS',N'釜山港','KR','Asia/Seoul','ENABLED');
    UPDATE dbo.terminal SET terminal_name=N'集装箱一区' WHERE terminal_code='T-A' AND port_id=@port;
    INSERT dbo.terminal(port_id,terminal_code,terminal_name,terminal_type_code,status_code) VALUES
        (@port,'T-B',N'集装箱二区','CONTAINER','AVAILABLE'),(@port,'T-C',N'综合作业区','GENERAL','AVAILABLE');
    UPDATE dbo.anchorage SET anchorage_name=CASE anchorage_code WHEN 'ANCH-OUTER-A' THEN N'南锚地' ELSE N'北锚地' END,
        capacity_vessel_count=CASE anchorage_code WHEN 'ANCH-OUTER-A' THEN 12 ELSE 10 END WHERE port_id=@port;
    INSERT dbo.anchorage(port_id,anchorage_code,anchorage_name,anchorage_type_code,capacity_vessel_count,status_code) VALUES
        (@port,'ANCH-EAST',N'东锚地','OUTER',8,'AVAILABLE'),(@port,'ANCH-WEST',N'西锚地','OUTER',6,'AVAILABLE');
    UPDATE dbo.berth SET berth_name=N'集装箱1号泊位',remark=N'集装箱作业区泊位' WHERE berth_code='B-01';
    INSERT dbo.berth(terminal_id,berth_code,berth_name,berth_type_code,length_m,max_draft_m,max_dwt,status_code,remark)
    SELECT terminal_id,'B-02',N'集装箱2号泊位','CONTAINER',320,14.5,100000,'AVAILABLE',N'集装箱作业区泊位' FROM dbo.terminal WHERE terminal_code='T-B'
    UNION ALL SELECT terminal_id,'B-03',N'综合泊位','GENERAL',280,12,70000,'AVAILABLE',N'散货、杂货及兼容箱船' FROM dbo.terminal WHERE terminal_code='T-C';
    INSERT dbo.berth_ship_type(berth_id,ship_type_item_id,relation_status)
    SELECT b.berth_id,d.dictionary_item_id,'ENABLED' FROM dbo.berth b CROSS JOIN dbo.dictionary_item d
    WHERE d.dictionary_type='SHIP_TYPE' AND ((b.berth_code='B-02' AND d.item_code='CONTAINER')
        OR (b.berth_code='B-03' AND d.item_code IN ('CONTAINER','BULK','GENERAL')));
    DECLARE @refs TABLE(kind varchar(40),id varchar(100),data nvarchar(max));
    INSERT @refs
    SELECT 'shipping_company',CONVERT(varchar(100),company_id),(SELECT c.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.shipping_company c
    UNION ALL SELECT 'dictionary_item',CONVERT(varchar(100),dictionary_item_id),(SELECT d.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.dictionary_item d
    UNION ALL SELECT 'role',role_code,(SELECT r.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.role r
    UNION ALL SELECT 'terminal',CONVERT(varchar(100),terminal_id),(SELECT t.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.terminal t
    UNION ALL SELECT 'anchorage',CONVERT(varchar(100),anchorage_id),(SELECT a.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.anchorage a
    UNION ALL SELECT 'berth',CONVERT(varchar(100),berth_id),(SELECT b.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.berth b
    UNION ALL SELECT 'port',CONVERT(varchar(100),port_id),(SELECT p.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.port p WHERE p.port_code<>'SH-YS'
    UNION ALL SELECT 'berth_ship_type',CONCAT(berth_id,':',ship_type_item_id),(SELECT bt.* FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER) FROM dbo.berth_ship_type bt;
    INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
    SELECT r.kind,r.id,CASE WHEN b.id IS NULL THEN 'INSERT' ELSE 'UPDATE' END,b.data,JSON_MODIFY(r.data,'$.seed_source',@source),@admin
    FROM @refs r LEFT JOIN @reference_before b ON b.kind=r.kind AND b.id=r.id WHERE b.id IS NULL OR b.data<>r.data;

    DECLARE @ships TABLE(n int PRIMARY KEY,ship_name nvarchar(100),type_code varchar(30),ship_id bigint NULL);
    INSERT @ships(n,ship_name,type_code) VALUES
        (1,N'海岚晨星','CONTAINER'),(2,N'海岚云帆','CONTAINER'),(3,N'远海长风','CONTAINER'),(4,N'远海蓝湾','CONTAINER'),
        (5,N'江海明珠','CONTAINER'),(6,N'海岚新程','CONTAINER'),(7,N'东帆逐浪','CONTAINER'),(8,N'海岚春晓','CONTAINER'),
        (9,N'远海青屿','CONTAINER'),(10,N'江海潮生','CONTAINER'),(11,N'东帆启航','CONTAINER'),(12,N'海岚朝晖','CONTAINER'),
        (13,N'远海星河','CONTAINER'),(14,N'江海观澜','CONTAINER'),(15,N'东帆云洲','CONTAINER'),(16,N'海岚锦程','CONTAINER'),
        (17,N'江海丰禾','BULK'),(18,N'东帆嘉禾','GENERAL'),(19,N'江海青峰','BULK'),(20,N'东帆海岳','GENERAL'),
        (21,N'江海沧澜','BULK'),(22,N'东帆安澜','GENERAL'),(23,N'江海谷雨','BULK'),(24,N'东帆和风','GENERAL'),
        (25,N'海岚凌波','CONTAINER'),(26,N'远海天际','CONTAINER'),(27,N'江海载丰','BULK'),(28,N'海岚远帆','CONTAINER'),
        (29,N'远海北辰','CONTAINER'),(30,N'东帆青云','GENERAL'),(31,N'海岚清和','CONTAINER'),(32,N'远海沐光','CONTAINER'),
        (33,N'江海长宁','BULK'),(34,N'东帆平川','GENERAL'),(35,N'海岚星远','CONTAINER'),(36,N'远海鸣沙','CONTAINER'),
        (37,N'海岚晓风','CONTAINER'),(38,N'远海望舒','CONTAINER'),(39,N'海岚海越','CONTAINER'),(40,N'远海云汀','CONTAINER'),
        (41,N'海岚清晖','CONTAINER'),(42,N'远海春汛','CONTAINER'),(43,N'海岚临海','CONTAINER'),(44,N'远海映川','CONTAINER'),
        (45,N'江海丰年','BULK'),(46,N'东帆瑞和','GENERAL'),(47,N'江海青禾','BULK'),(48,N'东帆万里','GENERAL'),
        (49,N'海岚新舟','CONTAINER'),(50,N'远海新湾','CONTAINER'),(51,N'江海新港','BULK'),(52,N'东帆安航','TANKER');
    DECLARE @n int=1,@sid bigint,@company bigint,@type bigint,@six varchar(6),@imo varchar(7);
    WHILE @n<=52
    BEGIN
        SET @six=CONVERT(varchar(6),980600+@n);
        SET @imo=CONCAT(@six,(CONVERT(int,SUBSTRING(@six,1,1))*7+CONVERT(int,SUBSTRING(@six,2,1))*6+
            CONVERT(int,SUBSTRING(@six,3,1))*5+CONVERT(int,SUBSTRING(@six,4,1))*4+
            CONVERT(int,SUBSTRING(@six,5,1))*3+CONVERT(int,SUBSTRING(@six,6,1))*2)%10);
        SELECT @company=c.company_id FROM dbo.shipping_company c JOIN @ships s ON s.n=@n
            AND c.company_code=CASE LEFT(s.ship_name,2) WHEN N'海岚' THEN 'DEMO-SC' WHEN N'远海' THEN 'PQ-YH' WHEN N'江海' THEN 'PQ-JH' WHEN N'东帆' THEN 'PQ-DF' END;
        SELECT @type=d.dictionary_item_id FROM @ships s JOIN dbo.dictionary_item d ON d.dictionary_type='SHIP_TYPE' AND d.item_code=s.type_code WHERE s.n=@n;
        INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,gross_tonnage,deadweight_t,shipping_company_id,status_code)
        SELECT @imo,CONCAT('99006',RIGHT(CONCAT('0000',@n),4)),ship_name,@type,
            168+(@n%9)*9,25+@n%6,10.5+(@n%4)*0.5,18500+@n*370,26000+@n*600,@company,'ACTIVE' FROM @ships WHERE n=@n;
        SET @sid=SCOPE_IDENTITY();
        UPDATE @ships SET ship_id=@sid WHERE n=@n;
        INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
        SELECT 'ship',CONVERT(varchar(100),@sid),'INSERT',(SELECT s.*,@source seed_source FROM dbo.ship s WHERE ship_id=@sid FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@admin;
        SET @n+=1;
    END;

    DECLARE @anchor TABLE(n int PRIMARY KEY,id bigint);
    INSERT @anchor SELECT CASE anchorage_code WHEN 'ANCH-OUTER-A' THEN 1 WHEN 'ANCH-INNER-A' THEN 2 WHEN 'ANCH-EAST' THEN 3 ELSE 4 END,anchorage_id FROM dbo.anchorage WHERE port_id=@port;
    DECLARE @berths TABLE(n int PRIMARY KEY,id bigint);
    INSERT @berths SELECT CASE berth_code WHEN 'B-01' THEN 1 WHEN 'B-02' THEN 2 ELSE 3 END,berth_id FROM dbo.berth;
    -- 模板表只在本事务中存在。日期/负载采用明确的工作安排，不在前端随机改变数据。
    DECLARE @calls TABLE(seq int IDENTITY PRIMARY KEY,story varchar(40),ship_n int,kind varchar(20),resource_n int NULL,
        anchor_n int NULL,starts datetime2(0),finishes datetime2(0),wait_min int,deviation_min int,multiple_stays bit DEFAULT(0),
        appointment_id bigint NULL);
    DECLARE @midnight datetime2(0)=DATEADD(hour,-8,CONVERT(datetime2(0),CONVERT(date,DATEADD(hour,8,@as_of)))),
        @day int=1,@b int,@start datetime2(0),@end datetime2(0),@ship_n int,@counter int=0;
    WHILE @day<=28
    BEGIN
        SET @b=1;
        WHILE @b<=3
        BEGIN
            SET @counter+=1;
            SET @start=DATEADD(hour,6+@b*2,DATEADD(day,@day-29,@midnight));
            SET @end=DATEADD(minute,240+(@day%3)*30,@start);
            -- 最近四天使用空闲历史船组，避免当前长等待与同船上一航次交叠。
            SET @ship_n=CASE WHEN @b=3 THEN 45+(@day%4) ELSE CASE WHEN @day>24 THEN 35+(@day+@b)%10 ELSE 1+(@counter*7)%16 END END;
            IF @day=27 AND @b=1 SET @ship_n=1;
            INSERT @calls(story,ship_n,kind,resource_n,anchor_n,starts,finishes,wait_min,deviation_min,multiple_stays)
            VALUES(CASE WHEN @day=27 AND @b=1 THEN 'MAIN_COMPLETE' WHEN @day=26 AND @b=3 THEN 'EXECUTION_EXTENSION' ELSE CONCAT('HIST-',RIGHT(CONCAT('0',@day),2),'-',@b) END,
                @ship_n,'HISTORICAL',@b,1+(@day+@b)%4,@start,@end,
                CASE WHEN @day%7=0 AND @b=3 THEN 810 WHEN @day%4=0 AND @b=2 THEN 0 ELSE 35+(@day*37+@b*23)%410 END,
                CASE WHEN @day IN (9,18) AND @b=1 THEN 75
                    WHEN @day IN (11,22) AND @b=2 THEN 95
                    WHEN @day IN (10,20) AND @b=3 THEN -40
                    ELSE CASE (@day+@b)%6 WHEN 0 THEN -20 WHEN 1 THEN 0 WHEN 2 THEN 10 WHEN 3 THEN 25 WHEN 4 THEN -10 ELSE 45 END END,
                CASE WHEN @day IN (9,20) AND @b=3 THEN 1 ELSE 0 END);
            SET @b+=1;
        END;
        IF @day<=24
        BEGIN
            SET @b=CASE WHEN @day%3=0 THEN 2 ELSE 1 END;
            SET @start=DATEADD(hour,16,DATEADD(day,@day-29,@midnight));
            SET @end=DATEADD(minute,240+(@day%2)*30,@start);
            SET @ship_n=25+(@day%10);
            -- 综合船不进入箱船泊位；晚班只从箱船组选择。
            SET @ship_n=CASE WHEN @ship_n IN (27,30,33,34) THEN 35+@day%10 ELSE @ship_n END;
            INSERT @calls(story,ship_n,kind,resource_n,anchor_n,starts,finishes,wait_min,deviation_min)
            VALUES(CONCAT('HIST-',RIGHT(CONCAT('0',@day),2),'-LATE'),@ship_n,'HISTORICAL',@b,1+@day%4,@start,@end,50+@day*11,CASE @day%3 WHEN 0 THEN -15 WHEN 1 THEN 0 ELSE 35 END);
        END;
        SET @day+=1;
    END;
    -- 全部场次同一时序：开场后半小时申请到港，向上取整到刻钟。实际事件只锚定生成时刻。
    DECLARE @session datetime2(0)=CASE WHEN @defense_start>@as_of AND CONVERT(date,DATEADD(hour,8,@as_of))=@target
        THEN @defense_start ELSE @as_of END;
    DECLARE @registration datetime2(0)=DATEADD(minute,30+15*((DATEDIFF(second,@midnight,@session)+899)/900),@midnight);
    DECLARE @close datetime2(0)=@registration;
    SET @n=1;
    WHILE @n<=24
    BEGIN
        INSERT @calls(story,ship_n,kind,anchor_n,starts,finishes,wait_min,deviation_min)
        VALUES(CASE WHEN @n=6 THEN 'MAIN_LIVE' ELSE CONCAT('QUEUE-',RIGHT(CONCAT('0',@n),2)) END,@n,'QUEUED',
            CASE WHEN @n<=8 THEN 1 WHEN @n<=15 THEN 2 WHEN @n<=20 THEN 3 ELSE 4 END,
            DATEADD(minute,-(850-@n*29),@as_of),DATEADD(hour,18+@n%6,@as_of),0,0);
        SET @n+=1;
    END;
    SET @n=25;
    WHILE @n<=27
    BEGIN
        SET @start=DATEADD(minute,-(180-(@n-25)*45),@as_of);
        INSERT @calls(story,ship_n,kind,resource_n,starts,finishes,wait_min,deviation_min)
        VALUES(CASE WHEN @n=25 THEN 'RECENT_COMPLETE' ELSE CONCAT('EXECUTING-',@n-24) END,@n,
            CASE WHEN @n=25 THEN 'RECENT_COMPLETE' ELSE 'EXECUTING' END,@n-24,@start,DATEADD(hour,CASE WHEN @n=26 THEN 6 ELSE 5 END,@start),80+(@n-25)*40,CASE @n WHEN 25 THEN -10 WHEN 26 THEN 0 ELSE 20 END);
        SET @n+=1;
    END;
    -- 独立的直接进港和待排草稿，补充事实登记页不同待办，避免全部只剩离锚。
    INSERT @calls(story,ship_n,kind,resource_n,starts,finishes,wait_min,deviation_min) VALUES
        ('DIRECT_READY',28,'CONFIRMED',1,DATEADD(hour,3,@close),DATEADD(hour,7,@close),0,0),
        ('PORT_ENTERED',29,'PORT_ENTERED',3,DATEADD(hour,4,@as_of),DATEADD(hour,8,@as_of),0,0),
        ('GENERAL_READY',30,'CONFIRMED',3,DATEADD(minute,510,@as_of),DATEADD(minute,750,@as_of),0,0),
        ('DRAFT_PLAN',31,'DRAFT_PLAN',1,DATEADD(hour,13,@close),DATEADD(hour,17,@close),0,0),
        ('DRAFT_GENERAL',33,'DRAFT_PLAN',3,DATEADD(hour,16,@as_of),DATEADD(hour,20,@as_of),0,0),
        ('REGISTRATION',49,'DRAFT',NULL,@registration,DATEADD(hour,2,@registration),0,0),
        ('PENDING_REVIEW',50,'PENDING',NULL,DATEADD(hour,1,@close),DATEADD(hour,9,@close),0,0),
        ('REJECTED_DRAFT',51,'REJECTED',NULL,DATEADD(hour,30,@as_of),DATEADD(hour,38,@as_of),0,0),
        ('INCOMPATIBLE_TANKER',52,'REJECTED',NULL,DATEADD(hour,36,@as_of),DATEADD(hour,44,@as_of),0,0),
        ('CANCELLED_VISIT',32,'CANCELLED',NULL,DATEADD(hour,10,@as_of),DATEADD(hour,18,@as_of),0,0),
        ('CANCELLED_PLAN',34,'CANCELLED_PLAN',3,DATEADD(hour,12,@as_of),DATEADD(hour,16,@as_of),0,0);
    -- 三艘队列已有确认安排；其他队列保留待安排办理空间。
    UPDATE @calls SET resource_n=CASE ship_n WHEN 2 THEN 1 WHEN 10 THEN 2 ELSE 3 END,
        finishes=CASE ship_n WHEN 2 THEN DATEADD(hour,12,@close) WHEN 10 THEN DATEADD(hour,16,@close) ELSE DATEADD(hour,17,@as_of) END
    WHERE kind='QUEUED' AND ship_n IN (2,10,18);

    DECLARE @seq int=1,@max_seq int=(SELECT MAX(seq) FROM @calls),@story varchar(40),@kind varchar(20),@an bigint,@berth bigint,
        @arrive datetime2(0),@departure datetime2(0),@submit datetime2(0),@review datetime2(0),@confirm datetime2(0),
        @actual datetime2(0),@actual_end datetime2(0),@enter datetime2(0),@leave datetime2(0),@wait int,@dev int,@multi bit,
        @call bigint,@appointment bigint,@plan bigint,@revision bigint,@old_revision bigint,@q bigint,
        @number_date char(8),@placeholder varchar(32),@status varchar(30),@before nvarchar(max),@request uniqueidentifier,
        @berth_remark nvarchar(500);
    DECLARE @anchorage_result TABLE(event_id bigint,queue_entry_id bigint);
    WHILE @seq<=@max_seq
    BEGIN
        SELECT @story=story,@ship_n=ship_n,@kind=kind,@b=resource_n,@n=anchor_n,@start=starts,@end=finishes,
            @wait=wait_min,@dev=deviation_min,@multi=multiple_stays FROM @calls WHERE seq=@seq;
        SELECT @sid=ship_id FROM @ships WHERE n=@ship_n;
        SET @an=(SELECT id FROM @anchor WHERE n=@n); SET @berth=(SELECT id FROM @berths WHERE n=@b);
        SET @plan=NULL; SET @revision=NULL; SET @old_revision=NULL;
        SET @actual=DATEADD(minute,@dev,@start);
        SET @actual_end=DATEADD(minute,CASE @seq%4 WHEN 0 THEN -15 WHEN 1 THEN 20 WHEN 2 THEN 0 ELSE 35 END,@end);
        IF @kind='RECENT_COMPLETE' SET @actual_end=DATEADD(minute,-10,@as_of);
        SET @arrive=DATEADD(minute,-40,@start);
        IF @kind IN ('QUEUED','DRAFT','PENDING') SET @arrive=@start;
        SET @departure=DATEADD(hour,2,@end);
        SET @submit=DATEADD(hour,-48,CASE WHEN @kind='HISTORICAL' THEN @start ELSE @as_of END);
        SET @review=DATEADD(hour,-36,CASE WHEN @kind='HISTORICAL' THEN @start ELSE @as_of END);
        SET @confirm=DATEADD(hour,-18,CASE WHEN @kind='HISTORICAL' THEN @start ELSE @as_of END);
        SET @status=CASE WHEN @kind IN ('DRAFT','PENDING','REJECTED','CANCELLED') THEN @kind ELSE 'APPROVED' END;
        SET @number_date=CONVERT(char(8),DATEADD(hour,8,CASE WHEN @kind='DRAFT' THEN @as_of ELSE @submit END),112); SET @placeholder=REPLACE(CONVERT(char(36),NEWID()),'-','');
        INSERT dbo.port_call(call_no,ship_id,previous_port_id,next_port_id,planned_arrival_at,planned_departure_at,cargo_teu,cargo_weight_t,call_status_code)
        SELECT CONCAT('PC',@placeholder),@sid,(SELECT port_id FROM dbo.port WHERE port_code=CASE @seq%3 WHEN 0 THEN 'SG-SIN' WHEN 1 THEN 'CN-NGB' ELSE 'KR-PUS' END),
            (SELECT port_id FROM dbo.port WHERE port_code=CASE WHEN @seq%2=0 OR @seq%3=0 THEN 'CN-XMN' ELSE 'SG-SIN' END),@arrive,@departure,
            CASE WHEN type_code='CONTAINER' THEN 420+(@seq*53)%1700 END,CASE WHEN type_code<>'CONTAINER' THEN 8500+(@seq*211)%15000 END,
            CASE WHEN @kind='CANCELLED' THEN 'CANCELLED' ELSE 'PLANNED' END FROM @ships WHERE n=@ship_n;
        SET @call=SCOPE_IDENTITY();
        UPDATE dbo.port_call SET call_no=CONCAT('PC-',@number_date,'-',RIGHT(CONCAT('000000',@call),6)) WHERE port_call_id=@call;
        INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,estimated_operation_hours,
            declared_draft_m,special_requirement,priority_level,appointment_status_code,submitted_at,reviewed_by,reviewed_at,review_comment)
        VALUES(CONCAT('PQ',@placeholder),@call,@arrive,@departure,CASE WHEN @story IN ('QUEUE-05','QUEUE-13','REGISTRATION') THEN 2 WHEN @story='EXECUTING-2' THEN 6 ELSE 4+@seq%3*0.5 END,8.5+@ship_n%5*0.25,
            CASE WHEN @story='REGISTRATION' THEN N'冷藏箱衔接车队，船方首选集装箱2号泊位，可换靠同类泊位。'
                WHEN @kind='REJECTED' THEN N'待补充作业资料' WHEN @kind='DRAFT' THEN N'船方拟靠港，待核对到港窗口' WHEN @kind='HISTORICAL' THEN CASE WHEN @wait>720 THEN N'前序作业及潮窗衔接，延长等泊' ELSE NULL END ELSE N'按船期安排装卸作业' END,
            2,@status,CASE WHEN @kind<>'DRAFT' THEN @submit END,
            CASE WHEN @kind NOT IN ('DRAFT','PENDING','CANCELLED') THEN @reviewer END,
            CASE WHEN @kind NOT IN ('DRAFT','PENDING','CANCELLED') THEN @review END,
            CASE WHEN @kind='REJECTED' THEN CASE WHEN @ship_n=52 THEN N'本作业片区无油品接卸泊位，请调整港区及作业申请。' ELSE N'装卸清单与申报吨位待补充核验。' END
                WHEN @kind NOT IN ('DRAFT','PENDING','CANCELLED') THEN N'船型、吃水与到港窗口已核验。' END);
        SET @appointment=SCOPE_IDENTITY();
        UPDATE dbo.arrival_appointment SET appointment_no=CONCAT('PQ-',@number_date,'-',RIGHT(CONCAT('000000',@appointment),6)) WHERE appointment_id=@appointment;
        UPDATE @calls SET appointment_id=@appointment WHERE seq=@seq;
        INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
        VALUES('port_call',CONVERT(varchar(100),@call),'INSERT',(SELECT c.*,@source seed_source,@story story_key FROM dbo.port_call c WHERE port_call_id=@call FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher),
            ('arrival_appointment',CONVERT(varchar(100),@appointment),'INSERT',(SELECT a.*,@source seed_source,@story story_key,@as_of dataset_as_of,@target target_date,N'synthetic_historical_import' import_kind
                FROM dbo.arrival_appointment a WHERE appointment_id=@appointment FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);
        IF @berth IS NOT NULL
        BEGIN
            -- 既有确认快照先于实际；不会用导入时钟冒充历史确认事实。
            IF @kind='QUEUED' SET @start=CASE @ship_n WHEN 2 THEN DATEADD(hour,8,@close) WHEN 10 THEN DATEADD(hour,12,@close) ELSE DATEADD(hour,13,@as_of) END;
            INSERT dbo.berth_plan(appointment_id,plan_status_code) VALUES(@appointment,CASE WHEN @kind='DRAFT_PLAN' THEN 'DRAFT' ELSE 'CONFIRMED' END);
            SET @plan=SCOPE_IDENTITY();
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,revised_at,confirmed_by,confirmed_at,is_current)
            VALUES(@plan,1,@berth,@start,@end,N'根据到港窗口与作业能力编制安排',@dispatcher,DATEADD(hour,-2,@confirm),
                CASE WHEN @kind<>'DRAFT_PLAN' THEN @dispatcher END,CASE WHEN @kind<>'DRAFT_PLAN' THEN @confirm END,1);
            SET @revision=SCOPE_IDENTITY();
            INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
            VALUES('berth_plan',CONVERT(varchar(100),@plan),'INSERT',(SELECT p.*,@source seed_source FROM dbo.berth_plan p WHERE berth_plan_id=@plan FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher),
                ('berth_plan_revision',CONVERT(varchar(100),@revision),'INSERT',(SELECT r.*,@source seed_source FROM dbo.berth_plan_revision r WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);
            IF @story='MAIN_COMPLETE'
            BEGIN
                SET @old_revision=@revision;
                SET @before=(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
                UPDATE dbo.berth_plan_revision SET is_current=0 WHERE revision_id=@revision;
                INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@revision),'UPDATE',@before,(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);
                INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,revised_at,confirmed_by,confirmed_at,is_current)
                VALUES(@plan,2,@berth,DATEADD(minute,-30,@start),@end,N'船方提前到达，靠泊窗口提前30分钟，离泊窗口不变',@dispatcher,DATEADD(hour,2,@confirm),@dispatcher,DATEADD(hour,3,@confirm),1);
                SET @revision=SCOPE_IDENTITY();
                INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@revision),'INSERT',(SELECT r.*,@source seed_source FROM dbo.berth_plan_revision r WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);
            END;
        END;
        IF @kind IN ('HISTORICAL','EXECUTING','RECENT_COMPLETE')
        BEGIN
            SET @leave=DATEADD(minute,-30,@actual); SET @enter=DATEADD(minute,-@wait,@leave);
            IF @wait>0
            BEGIN
                SET @an=(SELECT id FROM @anchor WHERE n=COALESCE(@n,1+@seq%4));
                INSERT @anchorage_result EXEC dbo.usp_record_anchorage_event @appointment,@an,'ANCHORAGE_ENTER',@enter,@recorder,N'核对船方报到及入锚记录';
                SELECT @q=queue_entry_id FROM @anchorage_result; DELETE @anchorage_result;
                IF @multi=1
                BEGIN
                    SET @enter=DATEADD(minute,60,@enter);
                    INSERT @anchorage_result EXEC dbo.usp_record_anchorage_event @appointment,@an,'ANCHORAGE_LEAVE',@enter,@recorder,N'转移锚地前离锚',@q;
                    DELETE @anchorage_result;
                    SET @an=(SELECT id FROM @anchor WHERE n=1+@n%4); SET @enter=DATEADD(minute,45,@enter);
                    INSERT @anchorage_result EXEC dbo.usp_record_anchorage_event @appointment,@an,'ANCHORAGE_ENTER',@enter,@recorder,N'转入相邻锚地，转移间隔不计等泊';
                    SELECT @q=queue_entry_id FROM @anchorage_result; DELETE @anchorage_result;
                END;
                INSERT @anchorage_result EXEC dbo.usp_record_anchorage_event @appointment,@an,'ANCHORAGE_LEAVE',@leave,@recorder,N'前往港内作业',@q;
                DELETE @anchorage_result;
            END;
            SET @enter=DATEADD(minute,-20,@actual);
            EXEC dbo.usp_record_port_entry @appointment,@enter,@recorder,N'按港区进港记录登记',0;
            SET @berth_remark=CASE WHEN @dev>60 THEN N'引航与装卸班次衔接延后，按实际靠妥时间登记'
                WHEN @dev< -30 THEN N'前序作业提前结束，核准后提前靠泊，按实际靠妥时间登记'
                ELSE N'核对船舶靠泊记录' END;
            EXEC dbo.usp_record_berth_event @appointment,'BERTHING',@actual,@revision,@recorder,@berth_remark,0;
            IF @story='EXECUTION_EXTENSION'
            BEGIN
                -- 执行后只延长离泊；实际事件继续引用靠泊时的版本1，偏差不会被版本2抹平。
                SET @before=(SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
                UPDATE dbo.berth_plan_revision SET is_current=0 WHERE revision_id=@revision;
                INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@revision),'UPDATE',@before,
                    (SELECT * FROM dbo.berth_plan_revision WHERE revision_id=@revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);
                INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,
                    revised_by,revised_at,confirmed_by,confirmed_at,is_current)
                VALUES(@plan,2,@berth,@start,DATEADD(minute,45,@end),N'装卸批次增加，执行中仅延长预计离泊45分钟',
                    @dispatcher,DATEADD(minute,50,@actual),@dispatcher,DATEADD(minute,60,@actual),1);
                SET @old_revision=SCOPE_IDENTITY();
                INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
                VALUES('berth_plan_revision',CONVERT(varchar(100),@old_revision),'INSERT',
                    (SELECT r.*,@source seed_source FROM dbo.berth_plan_revision r WHERE revision_id=@old_revision FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@dispatcher);
            END;
            IF @kind IN ('HISTORICAL','RECENT_COMPLETE')
                EXEC dbo.usp_record_berth_event @appointment,'UNBERTHING',@actual_end,@revision,@recorder,N'核对装卸结束及离泊记录',0;
        END;
        IF @kind='QUEUED'
        BEGIN
            SET @enter=(SELECT starts FROM @calls WHERE seq=@seq);
            INSERT @anchorage_result EXEC dbo.usp_record_anchorage_event @appointment,@an,'ANCHORAGE_ENTER',@enter,@recorder,N'船方报到，登记实际入锚';
            DELETE @anchorage_result;
        END;
        IF @kind='PORT_ENTERED'
        BEGIN
            SET @enter=DATEADD(minute,-15,@as_of);
            EXEC dbo.usp_record_port_entry @appointment,@enter,@recorder,N'已进港，待实际靠泊登记',0;
        END;
        IF @kind='CANCELLED_PLAN'
        BEGIN
            SET @request=NEWID();
            EXEC dbo.usp_operate_berth_plan 'CANCEL',@appointment,@request,@revision,@revision,@dispatcher,
                @reason=N'船方变更装卸安排，取消本次泊位窗口，保留预约待重新安排',@expected_plan_status_code='CONFIRMED';
        END;
        IF @story='DIRECT_READY'
        BEGIN
            SET @request=NEWID(); SET @departure=DATEADD(minute,30,@end);
            EXEC dbo.usp_operate_berth_plan 'SAVE_ADJUSTMENT',@appointment,@request,@revision,@revision,@dispatcher,
                @berth,@start,@departure,N'拟延长装卸窗口30分钟，待确认',@expected_plan_status_code='CONFIRMED';
        END;
        SET @seq+=1;
    END;
    INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
    VALUES('defense_dataset',@source,'INSERT',(SELECT @source seed_source,@as_of dataset_as_of,@target target_date,
        @defense_start defense_starts_at,@defense_end defense_ends_at,
        (SELECT COUNT(*) FROM @calls) imported_calls,52 imported_ships,N'合成数据；时间与状态接受正式业务约束，导入不代表真实港口吞吐' provenance
        FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@admin);
    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF XACT_STATE()<>0 ROLLBACK;
    THROW;
END CATCH;
GO
