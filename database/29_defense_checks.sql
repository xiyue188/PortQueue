/* 答辩库只读核验及故事定位清单。只查询事实，不修改业务、时间或审计。
   任何失败通过THROW退出；输出单个JSON，准备工具保存为manifest.json。 */
USE [PortQueue];
GO
SET NOCOUNT ON;
IF DB_NAME() NOT LIKE 'PortQueueDefense[_]%' THROW 53970,N'请在独立答辩库核验。',1;
DECLARE @source varchar(40)='defense-20261216-v1',@as_of datetime2(0),@target date,@now datetime2(0)=SYSUTCDATETIME(),
    @defense_start datetime2(0),@defense_end datetime2(0);
SELECT @as_of=TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.dataset_as_of')),
    @target=TRY_CONVERT(date,JSON_VALUE(new_data_json,'$.target_date')),
    @defense_start=TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.defense_starts_at')),
    @defense_end=TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.defense_ends_at'))
FROM dbo.audit_log WHERE table_name='defense_dataset' AND record_id=@source AND operation_type='INSERT';
IF @as_of IS NULL OR @target IS NULL THROW 53971,N'没有完整答辩场景来源记录。',1;
DECLARE @scenes TABLE(appointment_id bigint PRIMARY KEY,story varchar(40));
INSERT @scenes SELECT TRY_CONVERT(bigint,record_id),JSON_VALUE(new_data_json,'$.story_key')
FROM dbo.audit_log WHERE table_name='arrival_appointment' AND operation_type='INSERT' AND JSON_VALUE(new_data_json,'$.seed_source')=@source;
DECLARE @checks TABLE(name varchar(80) PRIMARY KEY,violations int);
INSERT @checks VALUES('defense_window_valid',CASE WHEN @defense_start IS NULL AND @defense_end IS NULL THEN 0
    WHEN @defense_end>@defense_start AND CONVERT(date,DATEADD(hour,8,@defense_start))=@target
        AND CONVERT(date,DATEADD(hour,8,@defense_end))=@target THEN 0 ELSE 1 END);
-- Validate original import snapshots, so later rehearsals may legitimately change/complete this visit.
INSERT @checks SELECT 'initial_registration_window_after_snapshot',COUNT(*) FROM dbo.audit_log
WHERE table_name='arrival_appointment' AND operation_type='INSERT' AND JSON_VALUE(new_data_json,'$.seed_source')=@source
    AND JSON_VALUE(new_data_json,'$.story_key') IN ('REGISTRATION','PENDING_REVIEW')
    AND TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.requested_arrival_at'))<=@as_of;
INSERT @checks VALUES('schema_21_tables_3_views_30_procedures',
    CASE WHEN (SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped=0)=21 AND (SELECT COUNT(*) FROM sys.views WHERE is_ms_shipped=0)=3
        AND (SELECT COUNT(*) FROM sys.procedures WHERE is_ms_shipped=0)=30 THEN 0 ELSE 1 END);
INSERT @checks SELECT 'all_constraints_and_triggers_enabled',
    (SELECT COUNT(*) FROM sys.foreign_keys WHERE is_disabled=1 OR is_not_trusted=1)+
    (SELECT COUNT(*) FROM sys.check_constraints WHERE is_disabled=1 OR is_not_trusted=1)+
    (SELECT COUNT(*) FROM sys.triggers WHERE is_disabled=1);
INSERT @checks SELECT 'event_exactly_one_matching_classification',COUNT(*) FROM dbo.port_event e
    LEFT JOIN dbo.anchorage_event_link a ON a.event_id=e.event_id LEFT JOIN dbo.port_entry_event_link p ON p.event_id=e.event_id
    LEFT JOIN dbo.berth_event_link b ON b.event_id=e.event_id
WHERE (CASE WHEN a.event_id IS NULL THEN 0 ELSE 1 END+CASE WHEN p.event_id IS NULL THEN 0 ELSE 1 END+CASE WHEN b.event_id IS NULL THEN 0 ELSE 1 END)<>1
    OR (a.event_id IS NOT NULL AND e.event_type_code NOT IN ('ANCHORAGE_ENTER','ANCHORAGE_LEAVE'))
    OR (p.event_id IS NOT NULL AND e.event_type_code<>'PORT_ENTER')
    OR (b.event_id IS NOT NULL AND e.event_type_code NOT IN ('BERTHING','UNBERTHING'));
INSERT @checks SELECT 'no_future_actual_approval_confirmation',
    (SELECT COUNT(*) FROM dbo.port_event WHERE event_time>@now)+
    (SELECT COUNT(*) FROM dbo.arrival_appointment WHERE submitted_at>@now OR reviewed_at>@now OR reviewed_at<submitted_at)+
    (SELECT COUNT(*) FROM dbo.berth_plan_revision WHERE confirmed_at>@now OR revised_at>@now OR confirmed_at<revised_at);
INSERT @checks SELECT 'source_complete_and_unique',
    CASE WHEN (SELECT COUNT(*) FROM @scenes)=146 AND (SELECT COUNT(DISTINCT story) FROM @scenes)=146
        AND NOT EXISTS(SELECT 1 FROM @scenes s LEFT JOIN dbo.arrival_appointment a ON a.appointment_id=s.appointment_id WHERE a.appointment_id IS NULL) THEN 0 ELSE 1 END;
INSERT @checks SELECT 'history_108_complete_visits',
    CASE WHEN (SELECT COUNT(*) FROM @scenes WHERE story LIKE 'HIST-%' OR story IN ('MAIN_COMPLETE','EXECUTION_EXTENSION'))=108
        AND NOT EXISTS(SELECT 1 FROM @scenes s JOIN dbo.arrival_appointment a ON a.appointment_id=s.appointment_id
            LEFT JOIN dbo.berth_plan p ON p.appointment_id=a.appointment_id
            WHERE (s.story LIKE 'HIST-%' OR s.story IN ('MAIN_COMPLETE','EXECUTION_EXTENSION')) AND (a.appointment_status_code<>'COMPLETED' OR p.plan_status_code<>'COMPLETED')) THEN 0 ELSE 1 END;
INSERT @checks SELECT 'one_current_revision_per_plan',COUNT(*) FROM dbo.berth_plan p
WHERE (SELECT COUNT(*) FROM dbo.berth_plan_revision r WHERE r.berth_plan_id=p.berth_plan_id AND r.is_current=1)<>1;
INSERT @checks SELECT 'confirmed_versions_follow_applicable_approval',COUNT(*) FROM dbo.berth_plan_revision r JOIN dbo.berth_plan p ON p.berth_plan_id=r.berth_plan_id
    JOIN dbo.arrival_appointment a ON a.appointment_id=p.appointment_id
WHERE r.confirmed_at IS NOT NULL AND (r.confirmed_by IS NULL OR NOT EXISTS(
    SELECT 1 FROM (SELECT a.reviewed_at approved_at WHERE a.appointment_status_code IN ('APPROVED','COMPLETED')
        UNION ALL SELECT TRY_CONVERT(datetime2(0),JSON_VALUE(j.data,'$.reviewed_at')) FROM dbo.audit_log l
        CROSS APPLY(VALUES(l.old_data_json),(l.new_data_json)) j(data)
        WHERE l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),a.appointment_id)
            AND JSON_VALUE(j.data,'$.appointment_status_code') IN ('APPROVED','COMPLETED')) approval
    WHERE approval.approved_at<=r.confirmed_at));
-- 初始资源适配按导入快照核对。后续合法改名、调能力或停用不能反向推翻历史安排。
;WITH initial_ship AS (
    SELECT JSON_VALUE(new_data_json,'$.ship_id') id,new_data_json data FROM dbo.audit_log
    WHERE table_name='ship' AND operation_type='INSERT' AND JSON_VALUE(new_data_json,'$.seed_source')=@source
), initial_berth AS (
    SELECT JSON_VALUE(new_data_json,'$.berth_id') id,new_data_json data FROM dbo.audit_log
    WHERE table_name='berth' AND JSON_VALUE(new_data_json,'$.seed_source')=@source
), initial_appointment AS (
    SELECT JSON_VALUE(new_data_json,'$.appointment_id') id,new_data_json data FROM dbo.audit_log
    WHERE table_name='arrival_appointment' AND operation_type='INSERT' AND JSON_VALUE(new_data_json,'$.seed_source')=@source
)
INSERT @checks SELECT 'imported_draft_and_resource_compatibility',COUNT(*) FROM dbo.audit_log imported
JOIN dbo.berth_plan p ON p.berth_plan_id=TRY_CONVERT(bigint,JSON_VALUE(imported.new_data_json,'$.berth_plan_id'))
JOIN initial_appointment a ON a.id=CONVERT(varchar(20),p.appointment_id)
JOIN dbo.port_call c ON c.port_call_id=TRY_CONVERT(bigint,JSON_VALUE(a.data,'$.port_call_id'))
JOIN initial_ship s ON s.id=CONVERT(varchar(20),c.ship_id)
JOIN initial_berth b ON b.id=JSON_VALUE(imported.new_data_json,'$.berth_id')
WHERE imported.table_name='berth_plan_revision' AND imported.operation_type='INSERT' AND JSON_VALUE(imported.new_data_json,'$.seed_source')=@source
    AND (TRY_CONVERT(decimal(12,2),JSON_VALUE(s.data,'$.length_m'))>TRY_CONVERT(decimal(12,2),JSON_VALUE(b.data,'$.length_m'))
    OR TRY_CONVERT(decimal(12,2),JSON_VALUE(a.data,'$.declared_draft_m'))>TRY_CONVERT(decimal(12,2),JSON_VALUE(b.data,'$.max_draft_m'))
    OR TRY_CONVERT(decimal(12,2),JSON_VALUE(a.data,'$.declared_draft_m'))>TRY_CONVERT(decimal(12,2),JSON_VALUE(s.data,'$.max_draft_m'))
    OR TRY_CONVERT(decimal(12,2),JSON_VALUE(s.data,'$.deadweight_t'))>TRY_CONVERT(decimal(12,2),JSON_VALUE(b.data,'$.max_dwt'))
    OR NOT EXISTS(SELECT 1 FROM dbo.audit_log bt WHERE bt.table_name='berth_ship_type' AND JSON_VALUE(bt.new_data_json,'$.seed_source')=@source
        AND JSON_VALUE(bt.new_data_json,'$.berth_id')=b.id AND JSON_VALUE(bt.new_data_json,'$.ship_type_item_id')=JSON_VALUE(s.data,'$.ship_type_item_id')
        AND JSON_VALUE(bt.new_data_json,'$.relation_status')='ENABLED'));
INSERT @checks SELECT 'actual_chronology_and_completion_state',COUNT(*) FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
LEFT JOIN dbo.berth_plan p ON p.appointment_id=a.appointment_id
OUTER APPLY(SELECT MAX(CASE WHEN event_type_code='PORT_ENTER' THEN event_time END) port_enter,
    MAX(CASE WHEN event_type_code='BERTHING' THEN event_time END) berth,
    MAX(CASE WHEN event_type_code='UNBERTHING' THEN event_time END) depart FROM dbo.v_port_event e WHERE e.appointment_id=a.appointment_id) facts
WHERE facts.port_enter<a.reviewed_at OR (facts.berth IS NOT NULL AND (facts.port_enter IS NULL OR facts.berth<facts.port_enter))
    OR (facts.depart IS NOT NULL AND (facts.berth IS NULL OR facts.depart<=facts.berth OR a.appointment_status_code<>'COMPLETED' OR p.plan_status_code<>'COMPLETED' OR c.call_status_code<>'COMPLETED'))
    OR (facts.berth IS NOT NULL AND facts.depart IS NULL AND (p.plan_status_code<>'EXECUTING' OR a.appointment_status_code<>'APPROVED'))
    OR (facts.depart IS NULL AND a.appointment_status_code='COMPLETED');
INSERT @checks SELECT 'anchorage_chronology_and_current_state',COUNT(*) FROM dbo.v_anchorage_queue q JOIN dbo.arrival_appointment a ON a.appointment_id=q.appointment_id
OUTER APPLY(SELECT MAX(event_time) port_enter FROM dbo.v_port_event e WHERE e.appointment_id=q.appointment_id AND e.event_type_code='PORT_ENTER') facts
WHERE q.entered_anchorage_at IS NULL OR NOT EXISTS(
    SELECT 1 FROM (SELECT a.reviewed_at approved_at WHERE a.appointment_status_code IN ('APPROVED','COMPLETED')
        UNION ALL SELECT TRY_CONVERT(datetime2(0),JSON_VALUE(j.data,'$.reviewed_at')) FROM dbo.audit_log l
        CROSS APPLY(VALUES(l.old_data_json),(l.new_data_json)) j(data)
        WHERE l.table_name='arrival_appointment' AND l.record_id=CONVERT(varchar(100),a.appointment_id)
            AND JSON_VALUE(j.data,'$.appointment_status_code') IN ('APPROVED','COMPLETED')) approval
    WHERE approval.approved_at<=q.entered_anchorage_at)
    OR q.left_anchorage_at<q.entered_anchorage_at
    OR (facts.port_enter IS NOT NULL AND (q.left_anchorage_at IS NULL OR facts.port_enter<q.left_anchorage_at))
    -- 撤销或重审暂停队列不等于物理离锚；实际在场仍由入离锚事件还原。
    OR (q.left_anchorage_at IS NULL AND q.queue_status_code NOT IN ('WAITING','ASSIGNED','CANCELLED'))
    OR (q.left_anchorage_at IS NOT NULL AND q.queue_status_code NOT IN ('LEFT','CANCELLED'));
INSERT @checks SELECT 'queue_positions_contiguous',COUNT(*) FROM dbo.anchorage an
CROSS APPLY(SELECT COUNT(*) n,MIN(queue_position) first_position,MAX(queue_position) last_position FROM dbo.anchorage_queue_entry q
    WHERE q.anchorage_id=an.anchorage_id AND q.queue_status_code IN ('WAITING','ASSIGNED')) positions
WHERE positions.n>0 AND (positions.first_position<>1 OR positions.last_position<>positions.n);
INSERT @checks SELECT 'queue_assigned_has_confirmed_plan',COUNT(*) FROM dbo.anchorage_queue_entry q
LEFT JOIN dbo.berth_plan p ON p.appointment_id=q.appointment_id
WHERE q.queue_status_code='ASSIGNED' AND (p.plan_status_code IS NULL OR p.plan_status_code<>'CONFIRMED');
INSERT @checks SELECT 'imported_capacity_at_each_original_entry',COUNT(*) FROM dbo.v_anchorage_queue boundary
CROSS APPLY(SELECT TOP(1) TRY_CONVERT(int,JSON_VALUE(log.new_data_json,'$.capacity_vessel_count')) capacity
    FROM dbo.audit_log log WHERE log.table_name='anchorage' AND log.record_id=CONVERT(varchar(20),boundary.anchorage_id)
        AND JSON_VALUE(log.new_data_json,'$.seed_source')=@source ORDER BY log.audit_id) original
WHERE boundary.entered_anchorage_at<=@as_of AND original.capacity IS NOT NULL AND (SELECT COUNT(*) FROM dbo.v_anchorage_queue q
    WHERE q.anchorage_id=boundary.anchorage_id AND q.entered_anchorage_at<=boundary.entered_anchorage_at
        AND (q.left_anchorage_at IS NULL OR q.left_anchorage_at>boundary.entered_anchorage_at))>original.capacity;
INSERT @checks SELECT 'current_actual_presence_within_current_capacity',COUNT(*) FROM dbo.anchorage an
WHERE an.capacity_vessel_count IS NOT NULL AND (SELECT COUNT(*) FROM dbo.v_anchorage_queue q WHERE q.anchorage_id=an.anchorage_id
    AND q.entered_anchorage_at IS NOT NULL AND q.left_anchorage_at IS NULL)>an.capacity_vessel_count;
DECLARE @occupancy TABLE(appointment_id bigint PRIMARY KEY,ship_id bigint,berth_id bigint,revision_id bigint,starts datetime2(0),finishes datetime2(0));
INSERT @occupancy SELECT e.appointment_id,c.ship_id,r.berth_id,e.executed_revision_id,e.event_time,finish.event_time
FROM dbo.v_port_event e JOIN dbo.berth_plan_revision r ON r.revision_id=e.executed_revision_id
JOIN dbo.arrival_appointment a ON a.appointment_id=e.appointment_id JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
OUTER APPLY(SELECT event_time FROM dbo.v_port_event f WHERE f.appointment_id=e.appointment_id AND f.event_type_code='UNBERTHING') finish
WHERE e.event_type_code='BERTHING';
INSERT @checks SELECT 'actual_berth_occupancy_no_overlap',COUNT(*) FROM @occupancy a JOIN @occupancy b ON a.appointment_id<b.appointment_id AND a.berth_id=b.berth_id
WHERE a.starts<COALESCE(b.finishes,CONVERT(datetime2,'9999-12-31')) AND b.starts<COALESCE(a.finishes,CONVERT(datetime2,'9999-12-31'));
INSERT @checks SELECT 'confirmed_schedule_no_overlap',COUNT(*) FROM dbo.v_current_berth_plan a
JOIN dbo.v_current_berth_plan b ON a.berth_plan_id<b.berth_plan_id AND a.berth_id=b.berth_id
WHERE a.plan_status_code IN ('CONFIRMED','EXECUTING') AND b.plan_status_code IN ('CONFIRMED','EXECUTING')
    AND a.planned_berthing_at<b.planned_unberthing_at AND b.planned_berthing_at<a.planned_unberthing_at;
INSERT @checks SELECT 'execution_uses_last_applicable_confirmed_version',COUNT(*) FROM @occupancy o
JOIN dbo.berth_plan_revision r ON r.revision_id=o.revision_id
WHERE o.revision_id<>COALESCE((SELECT TOP(1) applicable.revision_id FROM dbo.berth_plan_revision applicable
    WHERE applicable.berth_plan_id=r.berth_plan_id AND applicable.confirmed_at<=o.starts ORDER BY applicable.confirmed_at DESC,applicable.version_no DESC),0)
    OR EXISTS(SELECT 1 FROM dbo.v_port_event leave WHERE leave.appointment_id=o.appointment_id AND leave.event_type_code='UNBERTHING' AND leave.executed_revision_id<>o.revision_id);
DECLARE @visits TABLE(appointment_id bigint PRIMARY KEY,ship_id bigint,starts datetime2(0),finishes datetime2(0));
INSERT @visits SELECT a.appointment_id,c.ship_id,MIN(e.event_time),
    COALESCE(MAX(CASE WHEN e.event_type_code='UNBERTHING' THEN e.event_time END),
        CASE WHEN a.appointment_status_code='CANCELLED'
            AND MAX(CASE WHEN e.event_type_code='PORT_ENTER' THEN e.event_time END) IS NULL
            AND NOT EXISTS(SELECT 1 FROM dbo.v_anchorage_queue open_stay WHERE open_stay.appointment_id=a.appointment_id
                AND open_stay.entered_anchorage_at IS NOT NULL AND open_stay.left_anchorage_at IS NULL)
            THEN MAX(CASE WHEN e.event_type_code='ANCHORAGE_LEAVE' THEN e.event_time END) END)
FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id JOIN dbo.v_port_event e ON e.appointment_id=a.appointment_id
GROUP BY a.appointment_id,c.ship_id,a.appointment_status_code;
INSERT @checks SELECT 'same_ship_visits_no_overlap',COUNT(*) FROM @visits a JOIN @visits b ON a.appointment_id<b.appointment_id AND a.ship_id=b.ship_id
WHERE a.starts<COALESCE(b.finishes,CONVERT(datetime2,'9999-12-31')) AND b.starts<COALESCE(a.finishes,CONVERT(datetime2,'9999-12-31'));
INSERT @checks SELECT 'same_visit_stays_no_overlap',COUNT(*) FROM dbo.v_anchorage_queue a JOIN dbo.v_anchorage_queue b ON a.appointment_id=b.appointment_id AND a.queue_entry_id<b.queue_entry_id
WHERE a.entered_anchorage_at<COALESCE(b.left_anchorage_at,CONVERT(datetime2,'9999-12-31')) AND b.entered_anchorage_at<COALESCE(a.left_anchorage_at,CONVERT(datetime2,'9999-12-31'));
INSERT @checks SELECT 'source_snapshots_and_actual_audit_present',COUNT(*) FROM dbo.port_event e
WHERE NOT EXISTS(SELECT 1 FROM dbo.audit_log a WHERE a.table_name='port_event' AND a.record_id=CONVERT(varchar(100),e.event_id) AND a.operation_type='INSERT');
INSERT @checks SELECT 'meaningful_wait_samples_and_multiple_stays',CASE WHEN
    (SELECT COUNT(DISTINCT DATEDIFF(minute,entered_anchorage_at,left_anchorage_at)) FROM dbo.v_anchorage_queue WHERE left_anchorage_at IS NOT NULL)>=10
    AND (SELECT COUNT(*) FROM (SELECT appointment_id FROM dbo.v_anchorage_queue GROUP BY appointment_id HAVING COUNT(*)>1) multiple)>=2
    -- 24小时只限定导入的历史样本；跨天演练的真实离锚仍按上面的时序和在场约束核验。
    AND NOT EXISTS(SELECT 1 FROM dbo.v_anchorage_queue WHERE left_anchorage_at<=@as_of AND DATEDIFF(hour,entered_anchorage_at,left_anchorage_at)>24)
    THEN 0 ELSE 1 END;
INSERT @checks SELECT 'deviation_has_early_ontime_late_samples',CASE WHEN EXISTS(SELECT 1 FROM @occupancy o JOIN dbo.berth_plan_revision r ON r.revision_id=o.revision_id WHERE o.starts<r.planned_berthing_at)
    AND EXISTS(SELECT 1 FROM @occupancy o JOIN dbo.berth_plan_revision r ON r.revision_id=o.revision_id WHERE o.starts=r.planned_berthing_at)
    AND EXISTS(SELECT 1 FROM @occupancy o JOIN dbo.berth_plan_revision r ON r.revision_id=o.revision_id WHERE o.starts>r.planned_berthing_at) THEN 0 ELSE 1 END;
DECLARE @failed nvarchar(2048)=(SELECT TOP(1) CONCAT(N'答辩数据核验失败：',name,N'，异常数 ',violations) FROM @checks WHERE violations>0 ORDER BY name);
IF @failed IS NOT NULL THROW 53972,@failed,1;
SELECT (SELECT DB_NAME() databaseName,@source source,@as_of asOf,@target targetDate,@now checkedAt,
    @defense_start defenseStartsAt,@defense_end defenseEndsAt,
    JSON_QUERY((SELECT (SELECT COUNT(*) FROM dbo.ship) ships,(SELECT COUNT(*) FROM dbo.shipping_company) companies,
        (SELECT COUNT(*) FROM dbo.port_call) calls,(SELECT COUNT(*) FROM dbo.arrival_appointment) appointments,
        (SELECT COUNT(*) FROM dbo.port_event) events,(SELECT COUNT(*) FROM dbo.audit_log) auditRecords,
        (SELECT COUNT(*) FROM dbo.anchorage) anchorages,(SELECT COUNT(*) FROM dbo.berth) berths,
        JSON_QUERY((SELECT appointment_status_code status,COUNT(*) count FROM dbo.arrival_appointment GROUP BY appointment_status_code ORDER BY appointment_status_code FOR JSON PATH)) appointmentStates,
        JSON_QUERY((SELECT plan_status_code status,COUNT(*) count FROM dbo.berth_plan GROUP BY plan_status_code ORDER BY plan_status_code FOR JSON PATH)) planStates,
        JSON_QUERY((SELECT an.anchorage_name name,an.capacity_vessel_count capacity,COUNT(q.queue_entry_id) count FROM dbo.anchorage an LEFT JOIN dbo.v_anchorage_queue q ON q.anchorage_id=an.anchorage_id AND q.left_anchorage_at IS NULL
            GROUP BY an.anchorage_id,an.anchorage_name,an.capacity_vessel_count ORDER BY an.anchorage_id FOR JSON PATH)) queues
        FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)) counts,
    JSON_QUERY((SELECT s.story storyKey,CONVERT(varchar(20),a.appointment_id) appointmentId,a.appointment_no appointmentNo,
        CONVERT(varchar(20),c.port_call_id) portCallId,c.call_no callNo,CONVERT(varchar(20),ship.ship_id) shipId,ship.ship_name shipName,
        a.appointment_status_code appointmentStatus,CONVERT(varchar(20),p.berth_plan_id) planId,p.plan_status_code planStatus,
        CONVERT(varchar(20),current_plan.revision_id) currentRevisionId,CONVERT(varchar(20),o.revision_id) executedRevisionId,
        CONVERT(varchar(20),q.queue_entry_id) queueEntryId,q.anchorage_name anchorageName,q.queue_position queuePosition,
        o.starts actualBerthingAt,o.finishes actualUnberthingAt,
        CONVERT(decimal(18,4),DATEDIFF_BIG(second,executed.planned_berthing_at,o.starts)/60.0) deviationMinutes,
        (SELECT CONVERT(decimal(18,4),SUM(DATEDIFF_BIG(second,entered_anchorage_at,left_anchorage_at))/60.0) FROM dbo.v_anchorage_queue waits WHERE waits.appointment_id=a.appointment_id AND waits.left_anchorage_at IS NOT NULL) completedWaitMinutes
        FROM @scenes s JOIN dbo.arrival_appointment a ON a.appointment_id=s.appointment_id JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
        JOIN dbo.ship ship ON ship.ship_id=c.ship_id LEFT JOIN dbo.berth_plan p ON p.appointment_id=a.appointment_id
        LEFT JOIN dbo.v_current_berth_plan current_plan ON current_plan.appointment_id=a.appointment_id
        LEFT JOIN @occupancy o ON o.appointment_id=a.appointment_id LEFT JOIN dbo.berth_plan_revision executed ON executed.revision_id=o.revision_id
        OUTER APPLY(SELECT TOP(1) * FROM dbo.v_anchorage_queue q WHERE q.appointment_id=a.appointment_id AND q.left_anchorage_at IS NULL ORDER BY q.queue_entry_id DESC) q
        WHERE s.story NOT LIKE 'HIST-%' OR (SELECT COUNT(*) FROM dbo.anchorage_queue_entry stay WHERE stay.appointment_id=a.appointment_id)>1
        ORDER BY CASE s.story WHEN 'MAIN_COMPLETE' THEN 0 WHEN 'MAIN_LIVE' THEN 1 WHEN 'REGISTRATION' THEN 2 ELSE 3 END,s.story FOR JSON PATH,INCLUDE_NULL_VALUES)) stories,
    JSON_QUERY((SELECT name,CONVERT(bit,CASE WHEN violations=0 THEN 1 ELSE 0 END) passed,violations FROM @checks ORDER BY name FOR JSON PATH)) checks
    FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) result;
GO
