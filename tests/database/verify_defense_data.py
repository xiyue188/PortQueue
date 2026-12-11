"""答辩快照定向回归：只接受已创建的独立答辩库，不清理或重建它。

检查只读报告、同批重跑、未来/缺失/不同时间参数拒绝，以及所有业务行与审计保持不变。
未知非空库保护使用新建随机测试库的最小结构验证，结束只删除该测试库。
"""
import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
SQLCMD = shutil.which('sqlcmd') or r'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE'


def run(sql, database, expected=None):
    """-b使THROW传递到进程；生成数据库标识已经严格白名单核对。"""
    with tempfile.TemporaryDirectory(prefix='pq-defense-check-') as directory:
        script = Path(directory) / 'check.sql'
        script.write_text(sql, encoding='utf-8-sig')
        result = subprocess.run([SQLCMD, '-S', ARGS.server, '-d', database, '-E', '-C', '-b', '-I',
                                 '-l', '8', '-t', '180', '-f', '65001', '-y', '0', '-w', '65535', '-i', str(script)],
                                capture_output=True, encoding='utf-8', errors='replace', timeout=195)
    output = result.stdout + result.stderr
    if expected:
        if result.returncode == 0 or f'Msg {expected},' not in output:
            raise AssertionError(f'Expected SQL error {expected}: {output}')
    elif result.returncode:
        raise AssertionError(output)
    return result.stdout.strip()


def source(name, database):
    return (ROOT / 'database' / name).read_text(encoding='utf-8-sig').replace('USE [PortQueue]', f'USE [{database}]')


def signature(database):
    # SHA256每张表的完整JSON，包含审计；不能只核对行数而漏掉覆盖或状态回退。
    return run("""SET NOCOUNT ON;
DECLARE @sql nvarchar(max)=N'';
SELECT @sql=@sql+N'SELECT N'''+t.name+N''' name,COUNT_BIG(*) rows,CONVERT(varchar(64),HASHBYTES(''SHA2_256'',(SELECT * FROM dbo.'+
    QUOTENAME(t.name)+N' ORDER BY '+keys.columns+N' FOR JSON PATH,INCLUDE_NULL_VALUES)),2) hash FROM dbo.'+QUOTENAME(t.name)+N';'
FROM sys.tables t CROSS APPLY(SELECT STRING_AGG(CONVERT(nvarchar(max),QUOTENAME(c.name)),N',') WITHIN GROUP(ORDER BY ic.key_ordinal) columns
    FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.key_ordinal>0
    JOIN sys.columns c ON c.object_id=t.object_id AND c.column_id=ic.column_id WHERE i.object_id=t.object_id AND i.is_primary_key=1) keys
WHERE t.is_ms_shipped=0 ORDER BY t.name;
EXEC sys.sp_executesql @sql;""", database)


def lifecycle_regressions(database):
    """仅在专用QA快照启用；事务回滚保留业务和审计，但SQL身份序号可能跳号。"""
    prepare = """SET NOCOUNT ON; SET XACT_ABORT ON; BEGIN TRANSACTION;
DECLARE @reg_app bigint=(SELECT TRY_CONVERT(bigint,record_id) FROM dbo.audit_log WHERE table_name='arrival_appointment'
    AND operation_type='INSERT' AND JSON_VALUE(new_data_json,'$.story_key')='{story}'),
    @reg_actor bigint=(SELECT user_id FROM dbo.user_account WHERE username='pq.dispatcher'),
    @reg_reviewer bigint=(SELECT user_id FROM dbo.user_account WHERE username='pq.reviewer'),
    @reg_version bigint,@reg_key uniqueidentifier=NEWID(),@reg_payload nvarchar(max);
SELECT @reg_version=CONVERT(bigint,OperationVersion) FROM dbo.fn_appointment_lifecycle_impact(@reg_app);
SELECT @reg_payload=(SELECT CONVERT(varchar(20),c.ship_id) shipId,CONVERT(varchar(20),c.previous_port_id) previousPortId,
    CONVERT(varchar(20),c.next_port_id) nextPortId,TODATETIMEOFFSET(c.planned_arrival_at,'+00:00') plannedArrivalAt,
    TODATETIMEOFFSET(c.planned_departure_at,'+00:00') plannedDepartureAt,c.cargo_teu cargoTeu,c.cargo_weight_t cargoWeightT,
    TODATETIMEOFFSET(a.requested_arrival_at,'+00:00') requestedArrivalAt,TODATETIMEOFFSET(a.requested_departure_at,'+00:00') requestedDepartureAt,
    a.estimated_operation_hours estimatedOperationHours,a.declared_draft_m declaredDraftM,a.priority_level priorityLevel,
    a.dangerous_goods_flag dangerousGoodsFlag,a.special_requirement specialRequirement
    FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id WHERE a.appointment_id=@reg_app
    FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER);
"""
    check = source('29_defense_checks.sql', database)
    reapproval = prepare.format(story='QUEUE-02') + """
SET @reg_payload=JSON_MODIFY(@reg_payload,'$.specialRequirement',N'船方更新装卸要求，重新申报核对');
EXEC dbo.usp_operate_appointment_lifecycle 'REAPPROVE',@reg_actor,@reg_app,@reg_version,@reg_key,N'核对船方变更申报',@reg_payload;
GO
""" + check + "\nROLLBACK TRANSACTION;\nGO\n"
    run(reapproval, database)
    cancelled = prepare.format(story='QUEUE-17') + """
DECLARE @reg_anchor bigint,@reg_queue bigint,@reg_time datetime2(0)=SYSUTCDATETIME();
SELECT @reg_anchor=anchorage_id,@reg_queue=queue_entry_id FROM dbo.v_anchorage_queue WHERE appointment_id=@reg_app AND left_anchorage_at IS NULL;
EXEC dbo.usp_operate_appointment_lifecycle 'CANCEL',@reg_actor,@reg_app,@reg_version,@reg_key,N'船方取消本次到访';
EXEC dbo.usp_record_anchorage_event @reg_app,@reg_anchor,'ANCHORAGE_LEAVE',@reg_time,@reg_actor,N'撤销后驶离锚地',@reg_queue;
DECLARE @reg_arrive datetime2(0)=DATEADD(hour,1,@reg_time),@reg_depart datetime2(0)=DATEADD(hour,10,@reg_time);
SET @reg_payload=JSON_MODIFY(@reg_payload,'$.requestedArrivalAt',CONVERT(varchar(19),@reg_arrive,126)+'Z');
SET @reg_payload=JSON_MODIFY(@reg_payload,'$.requestedDepartureAt',CONVERT(varchar(19),@reg_depart,126)+'Z');
SET @reg_payload=JSON_MODIFY(@reg_payload,'$.plannedArrivalAt',CONVERT(varchar(19),@reg_arrive,126)+'Z');
SET @reg_payload=JSON_MODIFY(@reg_payload,'$.plannedDepartureAt',CONVERT(varchar(19),@reg_depart,126)+'Z');
SET @reg_key=NEWID();
EXEC dbo.usp_save_appointment 'CREATE',@reg_actor,@reg_payload,@reg_key,@submit=1;
SELECT @reg_app=TRY_CONVERT(bigint,record_id) FROM dbo.audit_log WHERE table_name='arrival_appointment' AND operation_type='INSERT'
    AND JSON_VALUE(new_data_json,'$.request_key')=CONVERT(varchar(36),@reg_key);
SELECT @reg_version=COALESCE(MAX(audit_id),0) FROM dbo.audit_log WHERE table_name='arrival_appointment' AND record_id=CONVERT(varchar(100),@reg_app);
EXEC dbo.usp_review_appointment @reg_app,@reg_reviewer,'APPROVED',N'核对同船新到访',@reg_version;
SET @reg_time=SYSUTCDATETIME();
EXEC dbo.usp_record_anchorage_event @reg_app,@reg_anchor,'ANCHORAGE_ENTER',@reg_time,@reg_actor,N'新到访重新入锚';
GO
""" + check + "\nROLLBACK TRANSACTION;\nGO\n"
    run(cancelled, database)
    capacity = prepare.format(story='MAIN_LIVE') + """
DECLARE @reg_anchor bigint,@reg_queue bigint,@reg_time datetime2(0)=SYSUTCDATETIME(),@reg_admin bigint=(SELECT user_id FROM dbo.user_account WHERE username='pq.admin'),
    @reg_record nvarchar(max),@reg_impacts nvarchar(max),@reg_snapshot varchar(64),@reg_present int;
SELECT @reg_anchor=anchorage_id,@reg_queue=queue_entry_id FROM dbo.v_anchorage_queue WHERE appointment_id=@reg_app AND left_anchorage_at IS NULL;
EXEC dbo.usp_record_anchorage_event @reg_app,@reg_anchor,'ANCHORAGE_LEAVE',@reg_time,@reg_actor,N'核对离锚后当前容量',@reg_queue;
SELECT @reg_present=COUNT(*) FROM dbo.v_anchorage_queue WHERE anchorage_id=@reg_anchor AND entered_anchorage_at IS NOT NULL AND left_anchorage_at IS NULL;
EXEC dbo.usp_reference_context 'anchorages',@reg_anchor,@reg_record OUTPUT,@reg_snapshot OUTPUT,@reg_impacts OUTPUT;
SET @reg_record=JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(@reg_record,'$.id',NULL),'$.fields.portName',NULL),
    '$.fields.capacityVesselCount',CONVERT(varchar(20),@reg_present));
EXEC dbo.usp_operate_reference_data 'anchorages','UPDATE',@reg_admin,@reg_key,@reg_anchor,@reg_snapshot,@reg_record,N'按当前实际在场调整锚地容量';
GO
""" + check + "\nROLLBACK TRANSACTION;\nGO\n"
    run(capacity, database)


def main():
    db = ARGS.database
    if not re.fullmatch(r'PortQueueDefense_[0-9]{8}_[0-9]{6}_[a-f0-9]{8}', db):
        raise ValueError('Only a generated PortQueueDefense snapshot name is accepted')
    before = signature(db)
    output = run(source('29_defense_checks.sql', db), db)
    manifest = json.loads(output[output.index('{'):output.rindex('}')+1])
    context = (f"DECLARE @a datetime2(0)='{manifest['asOf']}',@d date='{manifest['targetDate']}';"
               "EXEC sys.sp_set_session_context @key=N'defense_as_of',@value=@a;"
               "EXEC sys.sp_set_session_context @key=N'defense_target_date',@value=@d;\nGO\n")
    if manifest.get('defenseStartsAt') and manifest.get('defenseEndsAt'):
        context += (f"EXEC sys.sp_set_session_context @key=N'defense_starts_at',@value=N'{manifest['defenseStartsAt']}';"
                    f"EXEC sys.sp_set_session_context @key=N'defense_ends_at',@value=N'{manifest['defenseEndsAt']}';\nGO\n")
    seed = source('28_defense_scenarios.sql', db)
    run(context + seed, db)
    run(source('31_rehearsal_reference.sql', db), db)
    if signature(db) != before:
        raise AssertionError('Same-source scene/reference rerun changed data or audit')
    future = "DECLARE @a datetime2(0)=DATEADD(day,1,SYSUTCDATETIME());EXEC sys.sp_set_session_context @key=N'defense_as_of',@value=@a;\nGO\n"
    run(context + future + seed, db, 53951)
    changed = (f"DECLARE @a datetime2(0)=DATEADD(second,-1,CONVERT(datetime2(0),'{manifest['asOf']}'));"
               "EXEC sys.sp_set_session_context @key=N'defense_as_of',@value=@a;\nGO\n")
    run(context + changed + seed, db, 53953)
    if manifest.get('defenseStartsAt'):
        changed_window = (f"DECLARE @w datetime2(0)=DATEADD(minute,1,CONVERT(datetime2(0),'{manifest['defenseStartsAt']}'));"
                          "EXEC sys.sp_set_session_context @key=N'defense_starts_at',@value=@w;\nGO\n")
        run(context + changed_window + seed, db, 53953)
        reversed_window = (f"EXEC sys.sp_set_session_context @key=N'defense_ends_at',@value=N'{manifest['defenseStartsAt']}';\nGO\n")
        run(context + reversed_window + seed, db, 53951)
    run(seed, db, 53951)
    if signature(db) != before:
        raise AssertionError('Rejected import changed data or audit')

    # Guard属于数据导入器而非真实办理：空结构只用于验证未知业务存在时，先于任何资料写入拒绝。
    scratch = 'PortQueueDefense_' + '20000101_000000_' + uuid.uuid4().hex[:8]
    run(f'CREATE DATABASE [{scratch}];', 'master')
    try:
        for name in ['01_schema.sql', '02_views.sql', '03_triggers.sql', '05_seed_reference.sql']:
            run(source(name, scratch), scratch)
        run("""DECLARE @type bigint=(SELECT dictionary_item_id FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE' AND item_code='CONTAINER'),
@company bigint=(SELECT company_id FROM dbo.shipping_company WHERE company_code='DEMO-SC');
INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,deadweight_t,shipping_company_id,status_code)
VALUES('9806000','990060000',N'非本批现有船舶',@type,180,25,10,30000,@company,'ACTIVE');""", scratch)
        scratch_before = signature(scratch)
        run(context + source('28_defense_scenarios.sql', scratch), scratch, 53954)
        if signature(scratch) != scratch_before:
            raise AssertionError('Unknown nonempty database was modified')
    finally:
        # 精确清理本进程刚创建的随机测试库；从不删除传入的答辩快照。
        run(f'ALTER DATABASE [{scratch}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{scratch}];', 'master')
    passed = ['readonly_fact_checks', 'same_source_no_reset', 'practice_vessels_no_reset', 'future_rejected', 'changed_asof_rejected',
              'missing_context_rejected', 'all_rows_and_audit_unchanged', 'unknown_nonempty_preserved']
    if manifest.get('defenseStartsAt'):
        passed += ['changed_defense_window_rejected', 'reversed_defense_window_rejected']
    if ARGS.exercise_lifecycle:
        lifecycle_regressions(db)
        if signature(db) != before:
            raise AssertionError('Rolled-back lifecycle regression changed business or audit rows')
        passed += ['reapproval_preserves_original_stay_approval', 'cancel_leave_then_same_ship_new_visit',
                   'current_capacity_change_preserves_historical_capacity', 'lifecycle_rows_and_audit_rolled_back']
    print(json.dumps({'database': db, 'passed': passed}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', required=True)
    parser.add_argument('--server', default=r'(localdb)\PortQueueDev')
    parser.add_argument('--exercise-lifecycle', action='store_true', help='仅专用QA快照：正式办理后回滚；身份序号允许跳号')
    ARGS = parser.parse_args()
    main()
