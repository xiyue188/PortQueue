-- 只检查新场次，继续上一次进度不运行此脚本。
SET NOCOUNT ON;
IF DB_NAME() NOT LIKE 'PortQueueDefense[_]%' THROW 53986,'Not an isolated database.',1;
DECLARE @clock datetime2(0)=SYSUTCDATETIME(),@arrival datetime2(0),@finish datetime2(0),@session datetime2(0),@created datetime2(0);
SELECT @session=TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.defense_starts_at')),
       @created=TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.dataset_as_of'))
FROM dbo.audit_log WHERE table_name='defense_dataset' AND operation_type='INSERT';
IF @session IS NULL OR @created IS NULL THROW 53986,'Missing session metadata.',1;
IF @session<@created OR CONVERT(date,DATEADD(hour,8,@session))<>CONVERT(date,DATEADD(hour,8,@created)) SET @session=@created;
IF (SELECT COUNT(*) FROM dbo.arrival_appointment WHERE appointment_status_code='DRAFT')<>1
    THROW 53986,'Expected a single registration draft.',1;
SELECT @arrival=a.requested_arrival_at,@finish=DATEADD(hour,2,a.requested_arrival_at)
FROM dbo.arrival_appointment a JOIN dbo.port_call c ON a.port_call_id=c.port_call_id JOIN dbo.ship s ON s.ship_id=c.ship_id
WHERE s.ship_name=N'海岚新舟' AND a.appointment_status_code='DRAFT' AND a.estimated_operation_hours=2
    AND a.requested_departure_at=DATEADD(hour,4,a.requested_arrival_at) AND c.planned_arrival_at=a.requested_arrival_at
    AND c.planned_departure_at=a.requested_departure_at AND NOT EXISTS(SELECT 1 FROM dbo.berth_plan p WHERE p.appointment_id=a.appointment_id);
IF @arrival IS NULL OR @arrival<=@clock OR @arrival<DATEADD(minute,30,@session) OR @arrival>=DATEADD(minute,45,@session)
    OR DATEPART(minute,@arrival)%15<>0 OR DATEPART(second,@arrival)<>0
    THROW 53986,'Check the registration date and session start.',1;
IF EXISTS(SELECT 1 FROM dbo.port_call WHERE previous_port_id=next_port_id)
    THROW 53986,'Unexpected duplicate port pair in generated route.',1;
IF (SELECT COUNT(DISTINCT role_code) FROM dbo.user_account WHERE role_code IN ('DISPATCHER','RECORDER','REVIEWER','ADMIN') AND status_code='ENABLED')<>4
    THROW 53986,'Missing local account role.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.anchorage a JOIN dbo.v_anchorage_queue q ON a.anchorage_id=q.anchorage_id
    WHERE a.anchorage_code='ANCH-OUTER-A' AND q.left_anchorage_at IS NULL AND q.entered_anchorage_at IS NOT NULL
    GROUP BY a.anchorage_id,a.capacity_vessel_count HAVING COUNT(*)=8 AND MAX(q.queue_position)=8 AND a.capacity_vessel_count>8)
    THROW 53986,'South anchorage must allow position 9.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.v_current_berth_plan p JOIN dbo.berth b ON p.berth_id=b.berth_id
    WHERE b.berth_code='B-02' AND p.ship_name=N'远海天际' AND p.plan_status_code='EXECUTING'
    AND p.planned_berthing_at<@finish AND p.planned_unberthing_at>@arrival
    AND EXISTS(SELECT 1 FROM dbo.v_port_event e WHERE e.appointment_id=p.appointment_id AND e.event_type_code='BERTHING')
    AND NOT EXISTS(SELECT 1 FROM dbo.v_port_event e WHERE e.appointment_id=p.appointment_id AND e.event_type_code='UNBERTHING'))
    THROW 53986,'No active schedule conflict at B-02.',1;
IF EXISTS(SELECT 1 FROM dbo.v_current_berth_plan p JOIN dbo.berth b ON p.berth_id=b.berth_id WHERE b.berth_code='B-01'
    AND (p.plan_status_code='EXECUTING' OR (p.plan_status_code='CONFIRMED' AND p.planned_berthing_at<@finish AND p.planned_unberthing_at>@arrival)))
    THROW 53986,'B-01 cannot cover this visit.',1;
SELECT DB_NAME() AS ready_database, DATEADD(hour,8,@arrival) AS arrival_beijing, DATEADD(hour,8,@finish) AS finish_beijing;
