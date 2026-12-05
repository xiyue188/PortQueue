/* 7A—7C：从真实事件与固定执行版本计算统计，不新增关系或业务视图。
   部署于23之后、09之前。日期为含首尾的北京时间；事件仍以UTC保存。
   分母是本港资源的日历观测秒数，包含停用资源，不能解释为维护可用时间。 */
USE [PortQueue];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER PROCEDURE dbo.usp_query_statistics
    @from date,@to date,@ship_id bigint=NULL,@berth_id bigint=NULL,@status varchar(12)='',
    @home_port_code varchar(10)='SH-YS',@as_of datetime2(0)=NULL
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    -- Floor the server clock: datetime2(0)'s normal conversion would round into the future.
    DECLARE @clock datetime2(7)=SYSUTCDATETIME(),@now datetime2(0);
    SET @now=DATEADD(second,DATEDIFF(second,CONVERT(date,@clock),@clock),CONVERT(datetime2(0),CONVERT(date,@clock)));
    SET @as_of=COALESCE(@as_of,@now);
    IF @from IS NULL OR @to IS NULL OR @from>@to OR YEAR(@from)<1900 OR YEAR(@to)>9998
        OR DATEDIFF(day,@from,@to)>365 OR @as_of>@now OR YEAR(@as_of) NOT BETWEEN 1900 AND 9998
        OR @to>CONVERT(date,DATEADD(hour,8,@as_of)) OR @status IS NULL
        OR @status NOT IN ('','DRAFT','PENDING','APPROVED','REJECTED','CANCELLED','COMPLETED')
        OR @ship_id<=0 OR @berth_id<=0 OR NULLIF(@home_port_code,'') IS NULL
        THROW 52601,N'请检查统计日期、船舶、泊位、预约状态和观察时刻。',1;
    DECLARE @start datetime2(0)=DATEADD(hour,-8,CONVERT(datetime2(0),@from)),
        @end datetime2(0)=DATEADD(hour,-8,DATEADD(day,1,CONVERT(datetime2(0),@to))),
        @observed_end datetime2(0),@observed_seconds bigint,@payload nvarchar(max),@ships nvarchar(max),@lock int;
    SET @observed_end=CASE WHEN @end<@as_of THEN @end ELSE @as_of END;
    SET @observed_seconds=CASE WHEN @observed_end>@start THEN DATEDIFF_BIG(second,@start,@observed_end) ELSE 0 END;
    BEGIN TRY
        BEGIN TRANSACTION;
        EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
        IF @lock<0 THROW 52602,N'港口业务正在办理，请稍后重新查询统计。',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.port WHERE port_code=@home_port_code)
            THROW 52601,N'统计港口不存在。',1;

        DECLARE @berths TABLE(berth_id bigint PRIMARY KEY,berth_name nvarchar(100),status_code varchar(30));
        INSERT @berths SELECT b.berth_id,b.berth_name,b.status_code FROM dbo.berth b
            JOIN dbo.terminal t ON t.terminal_id=b.terminal_id JOIN dbo.port p ON p.port_id=t.port_id WHERE p.port_code=@home_port_code;
        DECLARE @visits TABLE(appointment_id bigint PRIMARY KEY,port_call_id bigint,call_no varchar(40),ship_id bigint,ship_name nvarchar(100),
            appointment_status_code varchar(30),berth_id bigint NULL,berth_name nvarchar(100) NULL,
            berthed_at datetime2(0) NULL,unberthed_at datetime2(0) NULL,executed_revision_id bigint NULL,
            version_no int NULL,planned_berthing_at datetime2(0) NULL);
        INSERT @visits
        SELECT a.appointment_id,c.port_call_id,c.call_no,s.ship_id,s.ship_name,a.appointment_status_code,
            COALESCE(executed.berth_id,confirmed.berth_id),b.berth_name,e.berthed_at,e.unberthed_at,
            e.executed_revision_id,executed.version_no,executed.planned_berthing_at
        FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id JOIN dbo.ship s ON s.ship_id=c.ship_id
        LEFT JOIN dbo.berth_plan p ON p.appointment_id=a.appointment_id
        OUTER APPLY(SELECT MAX(CASE WHEN event_type_code='BERTHING' THEN event_time END) berthed_at,
            MAX(CASE WHEN event_type_code='UNBERTHING' THEN event_time END) unberthed_at,
            MAX(CASE WHEN event_type_code='BERTHING' THEN executed_revision_id END) executed_revision_id
            FROM dbo.v_port_event WHERE appointment_id=a.appointment_id AND event_time<=@as_of) e
        LEFT JOIN dbo.berth_plan_revision executed ON executed.revision_id=e.executed_revision_id
        LEFT JOIN dbo.berth_plan_revision confirmed ON confirmed.berth_plan_id=p.berth_plan_id AND confirmed.is_current=1
            AND confirmed.confirmed_at<=@as_of AND p.plan_status_code IN ('CONFIRMED','EXECUTING','COMPLETED')
        LEFT JOIN @berths b ON b.berth_id=COALESCE(executed.berth_id,confirmed.berth_id)
        -- The model is single-port; visits without a resource are local. Explicit foreign history is excluded.
        WHERE NOT EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry q JOIN dbo.anchorage an ON an.anchorage_id=q.anchorage_id
                JOIN dbo.port pp ON pp.port_id=an.port_id WHERE q.appointment_id=a.appointment_id AND pp.port_code<>@home_port_code)
            AND NOT EXISTS(SELECT 1 FROM dbo.berth_plan_revision r JOIN dbo.berth b2 ON b2.berth_id=r.berth_id
                JOIN dbo.terminal t ON t.terminal_id=b2.terminal_id JOIN dbo.port pp ON pp.port_id=t.port_id
                WHERE r.berth_plan_id=p.berth_plan_id AND pp.port_code<>@home_port_code);
        SET @ships=(SELECT CONVERT(varchar(20),ship_id) ShipId,ship_name ShipName FROM @visits GROUP BY ship_id,ship_name ORDER BY ship_name,ship_id FOR JSON PATH);
        DELETE FROM @visits WHERE (@ship_id IS NOT NULL AND ship_id<>@ship_id)
            OR (@berth_id IS NOT NULL AND (berth_id IS NULL OR berth_id<>@berth_id))
            OR (@status<>'' AND appointment_status_code<>@status);

        DECLARE @stays TABLE(queue_entry_id bigint PRIMARY KEY,appointment_id bigint,anchorage_name nvarchar(100),entered_at datetime2(0),left_at datetime2(0) NULL);
        INSERT @stays SELECT q.queue_entry_id,q.appointment_id,q.anchorage_name,q.entered_anchorage_at,
            CASE WHEN q.left_anchorage_at<=@as_of THEN q.left_anchorage_at END
            FROM dbo.v_anchorage_queue q JOIN @visits v ON v.appointment_id=q.appointment_id WHERE q.entered_anchorage_at<=@as_of;
        DECLARE @samples TABLE(kind varchar(12),sample_key varchar(50),appointment_id bigint,queue_entry_id bigint NULL,
            anchorage_name nvarchar(100) NULL,started_at datetime2(0),ended_at datetime2(0) NULL,seconds bigint,group_date date);
        INSERT @samples
        SELECT 'stay',CONCAT('stay:',queue_entry_id),appointment_id,queue_entry_id,anchorage_name,entered_at,left_at,
            DATEDIFF_BIG(second,entered_at,left_at),CONVERT(date,DATEADD(hour,8,left_at)) FROM @stays
            WHERE left_at>=@start AND left_at<@end;
        INSERT @samples
        SELECT 'visit',CONCAT('visit:',appointment_id),appointment_id,NULL,NULL,MIN(entered_at),MAX(left_at),
            SUM(DATEDIFF_BIG(second,entered_at,left_at)),CONVERT(date,DATEADD(hour,8,MAX(left_at))) FROM @stays
            GROUP BY appointment_id HAVING COUNT(*)=COUNT(left_at) AND MAX(left_at)>=@start AND MAX(left_at)<@end;
        -- Current waiting is a snapshot; the date-range filter must not hide an earlier entry still in the anchorage.
        INSERT @samples
        SELECT 'current',CONCAT('current:',queue_entry_id),appointment_id,queue_entry_id,anchorage_name,entered_at,NULL,
            DATEDIFF_BIG(second,entered_at,@as_of),CONVERT(date,DATEADD(hour,8,entered_at)) FROM @stays WHERE left_at IS NULL;
        INSERT @samples
        SELECT 'occupancy',CONCAT('occupancy:',v.appointment_id),v.appointment_id,NULL,NULL,v.berthed_at,v.unberthed_at,
            DATEDIFF_BIG(second,CASE WHEN v.berthed_at<@start THEN @start ELSE v.berthed_at END,
                CASE WHEN v.unberthed_at<@observed_end THEN v.unberthed_at ELSE @observed_end END),
            CONVERT(date,DATEADD(hour,8,v.berthed_at)) FROM @visits v
            WHERE v.berthed_at<@observed_end AND COALESCE(v.unberthed_at,@as_of)>@start AND @observed_end>@start;
        INSERT @samples
        SELECT 'deviation',CONCAT('deviation:',v.appointment_id),v.appointment_id,NULL,NULL,v.planned_berthing_at,v.berthed_at,
            DATEDIFF_BIG(second,v.planned_berthing_at,v.berthed_at),CONVERT(date,DATEADD(hour,8,v.berthed_at)) FROM @visits v
            WHERE v.berthed_at>=@start AND v.berthed_at<@end;

        DECLARE @dates TABLE(day date PRIMARY KEY);
        DECLARE @day date=@from;
        WHILE @day<=@to BEGIN INSERT @dates VALUES(@day); SET @day=DATEADD(day,1,@day); END;
        DECLARE @usage TABLE(berth_id bigint PRIMARY KEY,berth_name nvarchar(100),status_code varchar(30),occupied_seconds bigint,call_count int);
        INSERT @usage
        SELECT b.berth_id,b.berth_name,b.status_code,COALESCE(SUM(s.seconds),0),COUNT(s.sample_key)
            FROM @berths b LEFT JOIN @visits v ON v.berth_id=b.berth_id
            LEFT JOIN @samples s ON s.appointment_id=v.appointment_id AND s.kind='occupancy'
            WHERE @berth_id IS NULL OR b.berth_id=@berth_id GROUP BY b.berth_id,b.berth_name,b.status_code;
        DECLARE @sample_json nvarchar(max)=(SELECT s.kind Kind,s.sample_key SampleKey,CONVERT(varchar(20),v.appointment_id) AppointmentId,
            CONVERT(varchar(20),v.port_call_id) PortCallId,v.call_no CallNo,CONVERT(varchar(20),v.ship_id) ShipId,v.ship_name ShipName,
            v.appointment_status_code AppointmentStatusCode,CONVERT(varchar(20),v.berth_id) BerthId,v.berth_name BerthName,
            CONVERT(varchar(20),s.queue_entry_id) QueueEntryId,s.anchorage_name AnchorageName,
            TODATETIMEOFFSET(s.started_at,'+00:00') StartedAt,TODATETIMEOFFSET(s.ended_at,'+00:00') EndedAt,
            CONVERT(decimal(18,4),s.seconds/60.0) Minutes,CONVERT(varchar(20),v.executed_revision_id) ExecutedRevisionId,
            v.version_no VersionNo,s.group_date GroupDate
            FROM @samples s JOIN @visits v ON v.appointment_id=s.appointment_id
            ORDER BY s.group_date,s.started_at,v.appointment_id,s.queue_entry_id,s.sample_key FOR JSON PATH,INCLUDE_NULL_VALUES);
        -- Remove the internal discriminator before returning the common sample contract.
        DECLARE @stay_json nvarchar(max),@visit_json nvarchar(max),@current_json nvarchar(max),@occupancy_json nvarchar(max),@deviation_json nvarchar(max);
        -- ISNULL avoids COALESCE's duplicated ordered aggregate in SQL Server's expression expansion.
        SELECT @stay_json=ISNULL('['+STRING_AGG(CONVERT(nvarchar(max),JSON_MODIFY(value,'$.Kind',NULL)),',') WITHIN GROUP(ORDER BY CONVERT(int,[key]))+']','[]') FROM OPENJSON(@sample_json) WHERE JSON_VALUE(value,'$.Kind')='stay';
        SELECT @visit_json=ISNULL('['+STRING_AGG(CONVERT(nvarchar(max),JSON_MODIFY(value,'$.Kind',NULL)),',') WITHIN GROUP(ORDER BY CONVERT(int,[key]))+']','[]') FROM OPENJSON(@sample_json) WHERE JSON_VALUE(value,'$.Kind')='visit';
        SELECT @current_json=ISNULL('['+STRING_AGG(CONVERT(nvarchar(max),JSON_MODIFY(value,'$.Kind',NULL)),',') WITHIN GROUP(ORDER BY CONVERT(int,[key]))+']','[]') FROM OPENJSON(@sample_json) WHERE JSON_VALUE(value,'$.Kind')='current';
        SELECT @occupancy_json=ISNULL('['+STRING_AGG(CONVERT(nvarchar(max),JSON_MODIFY(value,'$.Kind',NULL)),',') WITHIN GROUP(ORDER BY CONVERT(int,[key]))+']','[]') FROM OPENJSON(@sample_json) WHERE JSON_VALUE(value,'$.Kind')='occupancy';
        SELECT @deviation_json=ISNULL('['+STRING_AGG(CONVERT(nvarchar(max),JSON_MODIFY(value,'$.Kind',NULL)),',') WITHIN GROUP(ORDER BY CONVERT(int,[key]))+']','[]') FROM OPENJSON(@sample_json) WHERE JSON_VALUE(value,'$.Kind')='deviation';
        SET @payload=(SELECT @from [From],@to [To],TODATETIMEOFFSET(@as_of,'+00:00') AsOf,CONVERT(varchar(64),'') Snapshot,
            JSON_QUERY(@ships) Ships,JSON_QUERY((SELECT CONVERT(varchar(20),berth_id) BerthId,berth_name BerthName,status_code StatusCode FROM @berths ORDER BY berth_id FOR JSON PATH)) Berths,
            JSON_QUERY((SELECT (SELECT CONVERT(decimal(18,4),AVG(CONVERT(decimal(28,6),seconds))/60.0) FROM @samples WHERE kind='stay') AverageStayMinutes,
                (SELECT CONVERT(decimal(18,4),AVG(CONVERT(decimal(28,6),seconds))/60.0) FROM @samples WHERE kind='visit') AverageVisitMinutes,
                (SELECT COUNT(*) FROM @samples WHERE kind='current') CurrentAnchorageCount,
                (SELECT CONVERT(decimal(18,4),100.0*SUM(occupied_seconds)/NULLIF(CONVERT(decimal(28,4),@observed_seconds)*COUNT(*),0)) FROM @usage) OccupancyPercent,
                (SELECT COUNT(*) FROM @samples WHERE kind='deviation') BerthedCalls,
                (SELECT COUNT(*) FROM @samples WHERE kind='deviation' AND seconds<=0) OnTimeCalls,
                (SELECT CONVERT(decimal(18,4),100.0*SUM(CASE WHEN seconds<=0 THEN 1 ELSE 0 END)/NULLIF(COUNT(*),0)) FROM @samples WHERE kind='deviation') OnTimePercent,
                (SELECT CONVERT(decimal(18,4),AVG(CONVERT(decimal(28,6),seconds))/60.0) FROM @samples WHERE kind='deviation') AverageDeviationMinutes
                FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER)) Summary,
            JSON_QUERY((SELECT d.day Date,COUNT(s.sample_key) SampleCount,CONVERT(decimal(18,4),AVG(CONVERT(decimal(28,6),s.seconds))/60.0) AverageMinutes
                FROM @dates d LEFT JOIN @samples s ON s.group_date=d.day AND s.kind='stay' GROUP BY d.day ORDER BY d.day FOR JSON PATH,INCLUDE_NULL_VALUES)) DailyStays,
            JSON_QUERY((SELECT d.day Date,COUNT(s.sample_key) SampleCount,CONVERT(decimal(18,4),AVG(CONVERT(decimal(28,6),s.seconds))/60.0) AverageMinutes
                FROM @dates d LEFT JOIN @samples s ON s.group_date=d.day AND s.kind='visit' GROUP BY d.day ORDER BY d.day FOR JSON PATH,INCLUDE_NULL_VALUES)) DailyVisits,
            JSON_QUERY(@stay_json) CompletedStays,JSON_QUERY(@visit_json) CompletedVisits,JSON_QUERY(@current_json) CurrentStays,
            JSON_QUERY(@occupancy_json) Occupancies,JSON_QUERY(@deviation_json) Deviations,
            JSON_QUERY((SELECT CONVERT(varchar(20),berth_id) BerthId,berth_name BerthName,status_code StatusCode,
                CONVERT(decimal(18,4),occupied_seconds/60.0) OccupiedMinutes,
                CONVERT(decimal(18,4),100.0*occupied_seconds/NULLIF(@observed_seconds,0)) OccupancyPercent,
                @observed_seconds ObservedSeconds,call_count CallCount FROM @usage ORDER BY berth_id FOR JSON PATH,INCLUDE_NULL_VALUES)) BerthUsage
            FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
        COMMIT;
        SELECT @payload Payload;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT>0 ROLLBACK;
        THROW;
    END CATCH;
END;
GO
