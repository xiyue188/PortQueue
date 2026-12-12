-- Run only before publishing a NEW rehearsal database. Normal restarts never require untouched visits.
SET NOCOUNT ON;
IF DB_NAME() NOT LIKE 'PortQueueDefense[_]%' THROW 53986,'Not an isolated database.',1;
DECLARE @clock datetime2(0)=SYSUTCDATETIME(), @until datetime2(0);
SELECT @until=TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.defense_ends_at'))
FROM dbo.audit_log WHERE table_name='defense_dataset' AND operation_type='INSERT';
IF @until IS NULL OR @until<=@clock THROW 53986,'Practice window expired.',1;
IF (SELECT COUNT(*) FROM dbo.v_anchorage_queue q JOIN dbo.arrival_appointment a ON q.appointment_id=a.appointment_id
    JOIN dbo.anchorage an ON an.anchorage_id=q.anchorage_id
    WHERE ((q.ship_name=N'江海明珠' AND an.anchorage_code='ANCH-OUTER-A') OR (q.ship_name=N'远海星河' AND an.anchorage_code='ANCH-INNER-A'))
    AND q.queue_position=5 AND q.queue_status_code='WAITING' AND q.left_anchorage_at IS NULL
    AND a.appointment_status_code='APPROVED' AND a.requested_departure_at>=DATEADD(hour,2,@until)
    AND a.estimated_operation_hours=2 AND NOT EXISTS(SELECT 1 FROM dbo.berth_plan p WHERE p.appointment_id=a.appointment_id))<>2
    THROW 53986,'The two shift starts are not both ready through closing.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.v_current_berth_plan p JOIN dbo.berth b ON p.berth_id=b.berth_id
    WHERE b.berth_code='B-02' AND p.ship_name=N'远海天际' AND p.plan_status_code='EXECUTING'
    AND p.planned_unberthing_at<=@clock
    AND EXISTS(SELECT 1 FROM dbo.v_port_event e WHERE e.appointment_id=p.appointment_id AND e.event_type_code='BERTHING')
    AND NOT EXISTS(SELECT 1 FROM dbo.v_port_event e WHERE e.appointment_id=p.appointment_id AND e.event_type_code='UNBERTHING'))
    THROW 53986,'No actual occupancy conflict at B-02.',1;
IF EXISTS(SELECT 1 FROM dbo.v_current_berth_plan p JOIN dbo.berth b ON p.berth_id=b.berth_id
    WHERE b.berth_code='B-02' AND p.plan_status_code IN ('EXECUTING','CONFIRMED')
    AND p.planned_berthing_at<DATEADD(minute,135,@until) AND p.planned_unberthing_at>@clock)
    THROW 53986,'A scheduled overlap would mask the actual occupancy at B-02.',1;
IF EXISTS(SELECT 1 FROM dbo.v_current_berth_plan p JOIN dbo.berth b ON p.berth_id=b.berth_id WHERE b.berth_code='B-01'
    AND (p.plan_status_code='EXECUTING' OR (p.plan_status_code='CONFIRMED' AND p.planned_berthing_at<DATEADD(minute,135,@until) AND p.planned_unberthing_at>@clock)))
    THROW 53986,'B-01 cannot cover both shifts.',1;
IF NOT EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN dbo.port_call c ON a.port_call_id=c.port_call_id JOIN dbo.ship s ON c.ship_id=s.ship_id
    WHERE s.ship_name=N'海岚新舟' AND a.appointment_status_code='DRAFT' AND a.requested_arrival_at>@until)
    THROW 53986,'Registration will expire mid-rehearsal.',1;
SELECT DB_NAME() AS ready_database, DATEADD(hour,8,@until) AS through_beijing;
