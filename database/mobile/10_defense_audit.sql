-- Read-only initial-scene acceptance. Never repairs or deletes user input.
SET NOCOUNT ON; SET QUOTED_IDENTIFIER ON;
IF DB_NAME()<>N'PortQueueMobileDefense20261209PM' THROW 52580,'Afternoon defense instance required.',1;
DBCC CHECKDB WITH NO_INFOMSGS;
DBCC CHECKCONSTRAINTS WITH ALL_CONSTRAINTS, NO_INFOMSGS;
IF (SELECT COUNT(*) FROM dbo.arrival_appointment)<>48 THROW 52582,'Expected complete task catalog.',1;
IF EXISTS(SELECT 1 FROM dbo.port_event WHERE event_time>SYSUTCDATETIME()) THROW 52583,'Future actual event.',1;
IF EXISTS(SELECT 1 FROM dbo.berth_plan_revision a JOIN dbo.berth_plan p ON p.berth_plan_id=a.berth_plan_id
 JOIN dbo.berth_plan_revision b ON a.berth_id=b.berth_id AND a.berth_plan_id<b.berth_plan_id
 AND a.planned_berthing_at<b.planned_unberthing_at AND b.planned_berthing_at<a.planned_unberthing_at
 JOIN dbo.berth_plan q ON q.berth_plan_id=b.berth_plan_id
 WHERE a.is_current=1 AND b.is_current=1 AND p.plan_status_code='CONFIRMED' AND q.plan_status_code='CONFIRMED')
 THROW 52584,'Overlapping confirmed windows.',1;
IF EXISTS(SELECT 1 FROM dbo.mobile_report m WHERE m.report_type='ETA' AND
 (EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN dbo.anchorage_queue_entry q ON q.appointment_id=a.appointment_id
 JOIN dbo.anchorage_event_link l ON l.queue_entry_id=q.queue_entry_id JOIN dbo.port_event e ON e.event_id=l.event_id
 WHERE a.port_call_id=m.port_call_id AND e.event_type_code='ANCHORAGE_ENTER') OR
 EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN dbo.port_entry_event_link l ON l.appointment_id=a.appointment_id WHERE a.port_call_id=m.port_call_id)))
 THROW 52585,'ETA belongs to arrived task.',1;
IF EXISTS(SELECT 1 FROM dbo.mobile_report WHERE description LIKE N'%验证%' OR description LIKE N'%测试%' OR description LIKE N'%M6%')
 THROW 52586,'Initial scene has development text; inspect, never silently hide.',1;
IF (SELECT COUNT(*) FROM dbo.user_account WHERE username LIKE 'pq.%' AND user_id>100000)<>4
 THROW 52587,'New authenticated user scope expected.',1;
SELECT appointment_status_code,COUNT(*) records FROM dbo.arrival_appointment GROUP BY appointment_status_code;
SELECT report_type,status_code,COUNT(*) records FROM dbo.mobile_report GROUP BY report_type,status_code;
SELECT COUNT(*) AS photo_count FROM dbo.report_photo;
PRINT 'PASS defense date, constraints, current windows, task stages, text and identity scopes';
