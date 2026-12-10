"""独立 QA 答辩快照的查询负载验收；Python 3.10+、sqlcmd、Windows 集成认证。

默认只读。--expand 必须同时给出带 purpose=final-system-qa 的本批运行清单；
清单须保留 prepare-defense-data.ps1 runtime.json 的 server/database/asOf/
targetDate/manifest 字段。扩充只导入有审计来源的 DRAFT 预约，不制造运营历史、
有效占用或统计样本；不建对象、不清缓存、不修改 SQL Server 配置、不删除夹具。

例如（在仓库根目录）：
  python tests/database/benchmark_queries.py --server '(localdb)\\PortQueueDev' \
    --database PortQueueDefense_20261208_120000_0123abcd --output artifacts/final-acceptance/perf-read.json
  python tests/database/benchmark_queries.py --server '(localdb)\\PortQueueDev' \
    --database PortQueueDefense_20261208_120000_0123abcd --expand \
    --qa-manifest artifacts/final-acceptance/qa-runtime.json --output artifacts/final-acceptance/perf-expanded.json

每个阶段的所有查询在一个连接中先各预热一次，再顺序重复。SQL 内时钟记录
执行及结果传输的 wall elapsed，包含等待和可能的编译；不是 CPU 时间或纯执行计划
耗时。另记整个 sqlcmd 进程 wall，绝不将进程启动/连接耗时当成 SQL 查询耗时。
这是单客户端观察，不代替并发、HTTP、UI、队列/排期扩容量或视觉验收。
"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import math
from pathlib import Path
import platform
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import uuid


ROOT = Path(__file__).resolve().parents[2]
DATABASE_PATTERN = re.compile(r"PortQueueDefense_[0-9]{8}_[0-9]{6}_[a-f0-9]{8}\Z")
FIXTURE_SOURCE = "final-qa-performance-v1"
DEFENSE_SOURCE = "defense-20261216-v1"
SQLCMD_FALLBACK = Path(r"C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE")
SET_OPTIONS = """SET NOCOUNT ON; SET XACT_ABORT ON; SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON;
SET CONCAT_NULL_YIELDS_NULL ON; SET ARITHABORT ON; SET NUMERIC_ROUNDABORT OFF;
"""


def sql_text(value: str) -> str:
    """文本按 UTF-16 十六进制传入 SQL 变量，不能形成 SQL/sqlcmd 指令。"""
    return "CONVERT(nvarchar(max),0x" + value.encode("utf-16le").hex() + ")"


def literal_pattern(value: str) -> str:
    return "%" + "".join("\\" + c if c in "\\%_[" else c for c in value) + "%"


def read_json(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError(f"JSON object required: {path}")
    return value


def validate_manifest(args: argparse.Namespace) -> dict | None:
    """在查找 sqlcmd/建立连接之前验证授权；仅名称匹配不构成扩充授权。"""
    if not DATABASE_PATTERN.fullmatch(args.database):
        raise ValueError("Only a generated PortQueueDefense_YYYYMMDD_HHMMSS_guid snapshot is accepted")
    if args.expand and args.manifest is None:
        raise ValueError("--expand requires --qa-manifest with purpose=final-system-qa")
    if args.manifest is None:
        return None
    runtime_path = args.manifest.resolve(strict=True)
    runtime = read_json(runtime_path)
    if runtime.get("purpose") != "final-system-qa":
        raise ValueError("QA runtime purpose must be final-system-qa; delivery/runtime manifests cannot authorize expansion")
    if runtime.get("server", "").strip().casefold() != args.server.strip().casefold():
        raise ValueError("QA manifest server does not exactly match --server")
    if runtime.get("database") != args.database:
        raise ValueError("QA manifest database does not exactly match --database")
    expected_source = (ROOT / "artifacts" / "defense-data" / args.database / "manifest.json").resolve()
    source_path = Path(runtime.get("manifest", ""))
    if not source_path.is_absolute():
        source_path = ROOT / source_path
    if source_path.resolve(strict=True) != expected_source:
        raise ValueError("QA manifest must reference this repository's generated defense-data manifest")
    source = read_json(source_path)
    if source.get("databaseName") != args.database or source.get("source") != DEFENSE_SOURCE:
        raise ValueError("Original defense manifest database/source does not match")
    for field in ("asOf", "targetDate"):
        if not runtime.get(field) or runtime[field] != source.get(field):
            raise ValueError(f"QA and original defense manifests disagree on {field}")
    date.fromisoformat(runtime["targetDate"])
    datetime.fromisoformat(runtime["asOf"].replace("Z", "+00:00"))
    return {"path": str(runtime_path), "sha256": hashlib.sha256(runtime_path.read_bytes()).hexdigest(),
            "source_manifest": str(source_path), "asOf": runtime["asOf"], "targetDate": runtime["targetDate"]}


class Runner:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.sqlcmd = args.sqlcmd or shutil.which("sqlcmd")
        if not self.sqlcmd and SQLCMD_FALLBACK.is_file():
            self.sqlcmd = str(SQLCMD_FALLBACK)
        if not self.sqlcmd:
            raise ValueError("sqlcmd is required (Windows integrated authentication only)")
        self.guard = ("IF DB_NAME()<>" + sql_text(args.database)
                      + " THROW 53980,'Unexpected benchmark database.',1;\n")

    def run(self, sql: str) -> tuple[str, float]:
        with tempfile.TemporaryDirectory(prefix="pq-query-benchmark-") as directory:
            script = Path(directory) / "benchmark.sql"
            script.write_text(SET_OPTIONS + self.guard + sql, encoding="utf-8-sig")
            started = time.perf_counter()
            result = subprocess.run(
                [str(self.sqlcmd), "-S", self.args.server, "-d", self.args.database, "-E", "-C", "-b", "-I", "-x",
                 "-l", "8", "-t", str(self.args.timeout), "-f", "65001", "-y", "0", "-w", "65535", "-i", str(script)],
                capture_output=True, encoding="utf-8", errors="replace", timeout=self.args.timeout + 20)
            process_ms = (time.perf_counter() - started) * 1000
        if result.returncode:
            raise RuntimeError((result.stdout + result.stderr)[-8000:])
        return result.stdout, round(process_ms, 3)

    def json_query(self, sql: str) -> dict:
        marker = "PQJSON" + uuid.uuid4().hex
        output, _ = self.run(f"PRINT '{marker}BEGIN';\n{sql}\nPRINT '{marker}END';")
        body = output.split(marker + "BEGIN", 1)[1].split(marker + "END", 1)[0]
        # sqlcmd may wrap a long FOR JSON cell; JSON string newlines are escaped by SQL.
        return json.loads("".join(line.strip() for line in body.splitlines()))


def inspect_database(runner: Runner, manifest: dict | None) -> dict:
    result = runner.json_query("""
DECLARE @source nvarchar(max)=(SELECT TOP(1) new_data_json FROM dbo.audit_log
    WHERE table_name='defense_dataset' AND record_id='defense-20261216-v1' AND operation_type='INSERT' ORDER BY audit_id);
IF @source IS NULL THROW 53981,'No complete defense dataset provenance.',1;
IF DATABASE_PRINCIPAL_ID('portqueue_probe') IS NULL THROW 53981,'Application probe user is missing.',1;
SELECT (SELECT DB_NAME() database_name,CONVERT(nvarchar(128),SERVERPROPERTY('ServerName')) actual_server,
    CONVERT(nvarchar(128),SERVERPROPERTY('ProductVersion')) sql_version,
    CONVERT(nvarchar(128),SERVERPROPERTY('Edition')) edition,@@VERSION version_description,
    d.compatibility_level,d.is_auto_close_on,d.is_read_committed_snapshot_on,
    SESSIONPROPERTY('ARITHABORT') arithabort,JSON_QUERY(@source) provenance,
    (SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped=0) tables,
    (SELECT COUNT(*) FROM sys.views WHERE is_ms_shipped=0) views,
    (SELECT COUNT(*) FROM sys.foreign_keys WHERE is_disabled=1 OR is_not_trusted=1)
      +(SELECT COUNT(*) FROM sys.check_constraints WHERE is_disabled=1 OR is_not_trusted=1)
      +(SELECT COUNT(*) FROM sys.triggers WHERE is_disabled=1) disabled_or_untrusted_guards
 FROM sys.databases d WHERE d.database_id=DB_ID() FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
""")
    if result["tables"] != 21 or result["views"] != 3 or result["disabled_or_untrusted_guards"]:
        raise ValueError("Expected 21 tables, 3 views and all constraints/triggers enabled and trusted")
    if result["is_auto_close_on"]:
        raise ValueError("AUTO_CLOSE must already be OFF; benchmark never changes database options")
    provenance = result["provenance"]
    if provenance.get("seed_source") != DEFENSE_SOURCE:
        raise ValueError("Database provenance source differs from the defense-data generator")
    if manifest:
        for field, source_field in (("asOf", "dataset_as_of"), ("targetDate", "target_date")):
            if manifest[field] != provenance.get(source_field):
                raise ValueError(f"Database provenance does not match QA manifest {field}")
    return result


def snapshot(runner: Runner) -> dict:
    return runner.json_query("""
SELECT (SELECT (SELECT COUNT_BIG(*) FROM dbo.ship) ships,(SELECT COUNT_BIG(*) FROM dbo.port_call) calls,
    (SELECT COUNT_BIG(*) FROM dbo.arrival_appointment) appointments,(SELECT COUNT_BIG(*) FROM dbo.anchorage_queue_entry) queue_entries,
    (SELECT COUNT_BIG(*) FROM dbo.berth_plan) plans,(SELECT COUNT_BIG(*) FROM dbo.berth_plan_revision) revisions,
    (SELECT COUNT_BIG(*) FROM dbo.port_event) events,(SELECT COUNT_BIG(*) FROM dbo.audit_log) audit_records,
    (SELECT COALESCE(MAX(audit_id),0) FROM dbo.audit_log) latest_audit_id,
    (SELECT COUNT_BIG(*) FROM dbo.audit_log WHERE table_name='arrival_appointment' AND operation_type='INSERT'
      AND JSON_VALUE(new_data_json,'$.seed_source')='final-qa-performance-v1') fixture_appointments,
    (SELECT TOP(1) a.anchorage_id FROM dbo.anchorage a JOIN dbo.port p ON p.port_id=a.port_id
      WHERE p.port_code='SH-YS' ORDER BY (SELECT COUNT(*) FROM dbo.v_anchorage_queue q
        WHERE q.anchorage_id=a.anchorage_id AND q.queue_status_code IN ('WAITING','ASSIGNED')) DESC,a.anchorage_id) busiest_anchorage_id,
    JSON_QUERY((SELECT appointment_status_code status,COUNT_BIG(*) count FROM dbo.arrival_appointment
      GROUP BY appointment_status_code ORDER BY appointment_status_code FOR JSON PATH)) appointment_states
 FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
""")


def expand_fixture(runner: Runner, manifest: dict, count: int) -> dict:
    """管理员测试夹具事务。仅限显式授权的新 QA 快照；审计与业务一起提交。

    独立船舶防止同船到访交叠。DRAFT/PLANNED 不进入有效队列或泊位占用。
    固定来源在 PortQueue.Schedule 锁内判重；重跑检查数量及状态，不覆盖用户修改。
    """
    sql = """
DECLARE @source varchar(40)='final-qa-performance-v1',@count int=__COUNT__,
    @as_of datetime2(0)=CONVERT(datetime2(0),__ASOF__),@target date=CONVERT(date,__TARGET__),
    @manifest_hash varchar(64)=CONVERT(varchar(64),__HASH__),@reused bit=0;
BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @lock int;
 EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
 IF @lock<0 THROW 53982,'Cannot obtain fixture lock.',1;
 IF NOT EXISTS(SELECT 1 FROM dbo.audit_log WHERE table_name='defense_dataset' AND record_id='defense-20261216-v1'
   AND operation_type='INSERT' AND TRY_CONVERT(datetime2(0),JSON_VALUE(new_data_json,'$.dataset_as_of'))=@as_of
   AND TRY_CONVERT(date,JSON_VALUE(new_data_json,'$.target_date'))=@target)
   THROW 53982,'Fixture database provenance changed.',1;
 IF EXISTS(SELECT 1 FROM dbo.audit_log WHERE JSON_VALUE(new_data_json,'$.seed_source')=@source)
 BEGIN
   IF (SELECT COUNT(*) FROM dbo.audit_log WHERE table_name='performance_fixture' AND record_id=@source AND operation_type='INSERT'
       AND TRY_CONVERT(int,JSON_VALUE(new_data_json,'$.fixture_count'))=@count)<>1
     THROW 53983,'Fixture exists with different parameters or incomplete provenance; use a new QA snapshot.',1;
   IF (SELECT COUNT(*) FROM dbo.audit_log l JOIN dbo.arrival_appointment a ON a.appointment_id=TRY_CONVERT(bigint,l.record_id)
       JOIN dbo.port_call c ON c.port_call_id=a.port_call_id
       WHERE l.table_name='arrival_appointment' AND l.operation_type='INSERT' AND JSON_VALUE(l.new_data_json,'$.seed_source')=@source
         AND a.appointment_status_code='DRAFT' AND c.call_status_code='PLANNED'
         AND NOT EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry q WHERE q.appointment_id=a.appointment_id)
         AND NOT EXISTS(SELECT 1 FROM dbo.berth_plan p WHERE p.appointment_id=a.appointment_id))<>@count
     THROW 53983,'Fixture rows changed; never reset them. Use a new QA snapshot.',1;
   IF (SELECT COUNT(*) FROM dbo.audit_log WHERE table_name='ship' AND operation_type='INSERT' AND JSON_VALUE(new_data_json,'$.seed_source')=@source)<>@count
     OR (SELECT COUNT(*) FROM dbo.audit_log WHERE table_name='port_call' AND operation_type='INSERT' AND JSON_VALUE(new_data_json,'$.seed_source')=@source)<>@count
     THROW 53983,'Fixture provenance incomplete.',1;
   SET @reused=1;
 END
 ELSE
 BEGIN
   DECLARE @actor bigint=(SELECT user_id FROM dbo.user_account WHERE username='pq.admin' AND role_code='ADMIN' AND status_code='ENABLED'),
     @type bigint=(SELECT dictionary_item_id FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE' AND item_code='CONTAINER' AND is_enabled=1),
     @company bigint=(SELECT company_id FROM dbo.shipping_company WHERE company_code='DEMO-SC' AND status_code='ACTIVE');
   IF @actor IS NULL OR @type IS NULL OR @company IS NULL THROW 53982,'Enabled QA fixture references missing.',1;
   DECLARE @numbers TABLE(n int PRIMARY KEY);
   INSERT @numbers SELECT TOP(@count) CONVERT(int,ROW_NUMBER() OVER(ORDER BY a.object_id,b.object_id))
     FROM sys.all_objects a CROSS JOIN sys.all_objects b;
   IF (SELECT COUNT(*) FROM @numbers)<>@count THROW 53982,'Cannot generate requested fixture size.',1;
   IF EXISTS(SELECT 1 FROM dbo.ship s JOIN @numbers n ON s.imo_no=CONVERT(varchar(7),9700000+n.n) OR s.mmsi=CONVERT(char(9),999000000+n.n))
     OR EXISTS(SELECT 1 FROM dbo.arrival_appointment a JOIN @numbers n ON a.appointment_no=CONCAT('QA-PERF-A-',n.n))
     THROW 53982,'Fixture identifiers already in use; nothing was changed.',1;
   INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,deadweight_t,shipping_company_id,status_code)
     SELECT CONVERT(varchar(7),9700000+n),CONVERT(char(9),999000000+n),CONCAT(N'性能夹具_%[',n),@type,180,25,10,30000,@company,'ACTIVE' FROM @numbers;
   INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,planned_departure_at,call_status_code)
     SELECT CONCAT('QA-PERF-C-',n.n),s.ship_id,DATEADD(minute,n.n,CONVERT(datetime2(0),@target)),
       DATEADD(hour,12,DATEADD(minute,n.n,CONVERT(datetime2(0),@target))),'PLANNED'
     FROM @numbers n JOIN dbo.ship s ON s.imo_no=CONVERT(varchar(7),9700000+n.n);
   INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,
       estimated_operation_hours,declared_draft_m,special_requirement,dangerous_goods_flag,priority_level,appointment_status_code)
     SELECT CONCAT('QA-PERF-A-',n.n),c.port_call_id,c.planned_arrival_at,c.planned_departure_at,6,8,
       N'独立QA查询性能夹具，不代表真实运营历史',0,3,'DRAFT'
     FROM @numbers n JOIN dbo.ship s ON s.imo_no=CONVERT(varchar(7),9700000+n.n)
       JOIN dbo.port_call c ON c.ship_id=s.ship_id AND c.call_no=CONCAT('QA-PERF-C-',n.n);
   INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
     SELECT 'ship',CONVERT(varchar(100),s.ship_id),'INSERT',
       (SELECT s.*,@source seed_source,N'synthetic_performance_fixture' import_kind FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@actor
       FROM @numbers n JOIN dbo.ship s ON s.imo_no=CONVERT(varchar(7),9700000+n.n)
     UNION ALL SELECT 'port_call',CONVERT(varchar(100),c.port_call_id),'INSERT',
       (SELECT c.*,@source seed_source,N'synthetic_performance_fixture' import_kind FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@actor
       FROM @numbers n JOIN dbo.ship s ON s.imo_no=CONVERT(varchar(7),9700000+n.n)
       JOIN dbo.port_call c ON c.ship_id=s.ship_id AND c.call_no=CONCAT('QA-PERF-C-',n.n)
     UNION ALL SELECT 'arrival_appointment',CONVERT(varchar(100),a.appointment_id),'INSERT',
       (SELECT a.*,@source seed_source,N'synthetic_performance_fixture' import_kind FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@actor
       FROM @numbers n JOIN dbo.arrival_appointment a ON a.appointment_no=CONCAT('QA-PERF-A-',n.n);
   INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
     VALUES('performance_fixture',@source,'INSERT',(SELECT @source seed_source,@count fixture_count,@as_of dataset_as_of,
       @target target_date,@manifest_hash qa_manifest_sha256,N'synthetic_performance_fixture' import_kind FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),@actor);
 END;
 COMMIT;
 SELECT (SELECT @source source,@count fixture_count,@reused reused FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
"""
    for token, value in {"__COUNT__": str(count), "__ASOF__": sql_text(manifest["asOf"]),
                         "__TARGET__": sql_text(manifest["targetDate"]), "__HASH__": sql_text(manifest["sha256"])}.items():
        sql = sql.replace(token, value)
    return runner.json_query(sql)


def cases_for(counts: dict, environment: dict, keyword: str) -> list[dict]:
    """只有这里的仓库固定查询能成为执行语句；用户文本仅作为 sp_executesql 参数。"""
    cases = []

    def add(name: str, source: str, params: list[tuple[str, str, object]], *, procedure: bool = False):
        sql = source if procedure else (ROOT / "database" / "queries" / source).read_text(encoding="utf-8-sig")
        definitions = ",".join(f"@{key} {kind}" for key, kind, _ in params)
        arguments = []
        # SQL procedure argument values must be variables/literals, not function expressions.
        declarations = []
        for index, (key, kind, value) in enumerate(params):
            expression = "NULL" if value is None else str(value) if isinstance(value, int) else sql_text(str(value))
            declarations.append(f"DECLARE @p{index} {kind}={expression};")
            arguments.append(f"@{key}=@p{index}")
        quoted_sql = "N'" + sql.replace("'", "''") + "'"
        invoke = f"EXEC sys.sp_executesql {quoted_sql},N'{definitions}'," + ",".join(arguments) + ";"
        cases.append({"name": name, "source": "dbo.usp_query_statistics" if procedure else f"database/queries/{source}",
                      "source_sha256": hashlib.sha256(sql.encode("utf-8")).hexdigest(),
                      "parameters": {key: value for key, _, value in params}, "setup": "\n".join(declarations), "sql": invoke})

    home = ("HomePortCode", "varchar(10)", "SH-YS")
    for name, pattern, offset in (("appointments_first_page", None, 0),
                                  ("appointments_last_page", None, max(0, (counts["appointments"] - 1) // 20 * 20)),
                                  ("appointments_literal_search", literal_pattern(keyword), 0),
                                  ("appointments_special_literal", literal_pattern("%_["), 0)):
        add(name, "appointments.sql", [("Status", "varchar(30)", None), ("Pattern", "nvarchar(402)", pattern),
                                       ("Offset", "int", offset), ("PageSize", "int", 20)])
    add("overview", "overview.sql", [home, ("EventOffset", "int", 0), ("EventPageSize", "int", 20)])
    add("anchorages", "anchorages.sql", [home, ("AppointmentId", "bigint", None)])
    if counts["busiest_anchorage_id"] is None:
        raise ValueError("QA snapshot has no home-port anchorage")
    add("anchorage_queue", "anchorage-queue.sql", [home, ("AnchorageId", "bigint", counts["busiest_anchorage_id"])])
    as_of = datetime.fromisoformat(environment["provenance"]["dataset_as_of"].replace("Z", "+00:00"))
    # Measure the live snapshot's populated schedule, rather than an empty future defense date.
    schedule_day = (as_of + timedelta(hours=8)).date()
    from_utc = datetime.combine(schedule_day, datetime.min.time()) - timedelta(hours=8)
    add("berth_schedule", "berth-schedule.sql", [home, ("FromUtc", "datetime2(0)", from_utc.isoformat()),
                                                 ("ToUtc", "datetime2(0)", (from_utc + timedelta(days=1)).isoformat())])
    add("berth_waiting", "berth-visits.sql", [home, ("Scope", "varchar(12)", "waiting"), ("Keyword", "nvarchar(200)", ""),
                                              ("Page", "int", 1), ("Offset", "int", 0), ("PageSize", "int", 20)])
    end = (as_of + timedelta(hours=8)).date()
    add("statistics_30_days", "EXEC dbo.usp_query_statistics @from=@From,@to=@To,@as_of=@AsOf,@home_port_code=@HomePortCode;",
        [home, ("From", "date", (end - timedelta(days=29)).isoformat()), ("To", "date", end.isoformat()),
         ("AsOf", "datetime2(0)", as_of.isoformat())], procedure=True)
    return cases


def benchmark(runner: Runner, phase: str, environment: dict) -> dict:
    before = snapshot(runner)
    cases = cases_for(before, environment, runner.args.keyword)
    token = "PQTIME" + uuid.uuid4().hex
    chunks = ["EXECUTE AS USER='portqueue_probe';"]
    # Separate batches let each case use local parameter names and reuse its cached plan.
    for case in cases:
        for iteration in range(runner.args.repeats + 1):
            chunks.append("GO\n" + case["setup"] + "\nDECLARE @started datetime2(7)=SYSUTCDATETIME();\n" + case["sql"]
                          + f"\nPRINT CONCAT('{token}|{case['name']}|{iteration}|',"
                          + "CONVERT(decimal(19,3),DATEDIFF_BIG(microsecond,@started,SYSUTCDATETIME())/1000.0));")
    chunks.append("GO\nREVERT;")
    output, process_ms = runner.run("\n".join(chunks))
    readings = {}
    for name, iteration, ms in re.findall(r"^" + token + r"\|([a-z0-9_]+)\|(\d+)\|([0-9.]+)\s*$", output, re.MULTILINE):
        key = (name, int(iteration))
        if key in readings:
            raise RuntimeError("Duplicate timing marker")
        readings[key] = float(ms)
    results = []
    for case in cases:
        values = [readings[(case["name"], n)] for n in range(1, runner.args.repeats + 1)]
        results.append({key: case[key] for key in ("name", "source", "source_sha256", "parameters")} | {
            "warmup_ms": readings[(case["name"], 0)], "samples_ms": values, "min_ms": min(values),
            "median_ms": statistics.median(values), "p95_ms": sorted(values)[math.ceil(len(values) * .95) - 1], "max_ms": max(values)})
    after = snapshot(runner)
    if before != after:
        raise RuntimeError("Business/audit counts changed during reads; no stable comparison can be claimed")
    return {"phase": phase, "counts": before, "read_counts_stable": True, "sqlcmd_process_wall_ms": process_ms, "queries": results}


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--server", required=True, help="Explicit SQL Server instance; no implicit development connection")
    parser.add_argument("--database", required=True, help="Generated independent PortQueueDefense_* QA snapshot")
    parser.add_argument("--manifest", "--qa-manifest", dest="manifest", type=Path, help="This batch's purpose=final-system-qa runtime JSON")
    parser.add_argument("--expand", action="store_true", help="Commit tagged DRAFT fixtures only to the manifest-authorized QA snapshot")
    parser.add_argument("--expand-count", type=int, default=1000, help="Tagged fixture total, 1..10000; replays must use the same total (default: 1000)")
    parser.add_argument("--repeats", type=int, default=5, help="Measured executions per query after one warmup, 1..30 (default: 5)")
    parser.add_argument("--timeout", type=int, default=180, help="sqlcmd execution timeout in seconds, 10..1800 (default: 180)")
    parser.add_argument("--keyword", default="海岚", help="Literal appointment search text, at most 100 characters (default: 海岚)")
    parser.add_argument("--sqlcmd", help="Optional installed sqlcmd executable path")
    parser.add_argument("--output", type=Path, help="Write result JSON (including errors); otherwise print JSON")
    args = parser.parse_args(argv)
    if not 1 <= args.expand_count <= 10000 or not 1 <= args.repeats <= 30 or not 10 <= args.timeout <= 1800:
        parser.error("expand-count/repeats/timeout outside the documented bounds")
    if len(args.keyword) > 100 or not args.server.strip():
        parser.error("server is required and keyword must be at most 100 characters")
    if not args.expand and args.expand_count != 1000:
        parser.error("--expand-count requires --expand")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    result = {"status": "failed", "started_at_utc": datetime.now(timezone.utc).isoformat(), "server": args.server,
              "database": args.database, "mode": "expand" if args.expand else "read_only", "phases": [],
              "client": {"python": sys.version, "platform": platform.platform()},
              "measurement": "SQL server wall elapsed including waits/compilation/result transfer; one unmeasured warmup; no cache flush; process wall separate",
              "scope": "Single client; only DRAFT appointment/ship/call volume grows. No queue/plan/event growth, HTTP/UI/concurrency or performance SLA claim."}
    exit_code = 1
    try:
        manifest = validate_manifest(args)
        result["qa_manifest"] = manifest
        runner = Runner(args)
        result["client"]["sqlcmd"] = str(runner.sqlcmd)
        result["environment"] = inspect_database(runner, manifest)
        result["phases"].append(benchmark(runner, "before_expand" if args.expand else "current", result["environment"]))
        result["baseline_is_pristine"] = result["phases"][0]["counts"]["fixture_appointments"] == 0
        if args.expand:
            result["expansion"] = expand_fixture(runner, manifest, args.expand_count)
            result["phases"].append(benchmark(runner, "after_expand", result["environment"]))
            before, after = [phase["counts"] for phase in result["phases"]]
            added = 0 if result["expansion"]["reused"] else args.expand_count
            for key in ("ships", "calls", "appointments", "fixture_appointments"):
                if after[key] - before[key] != added:
                    raise RuntimeError(f"Unexpected expansion count for {key}")
            for key in ("queue_entries", "plans", "revisions", "events"):
                if before[key] != after[key]:
                    raise RuntimeError(f"Expansion changed {key}; reject performance comparison")
            if after["audit_records"] - before["audit_records"] != (0 if not added else 3 * added + 1):
                raise RuntimeError("Expansion audit count does not match the fixture transaction")
        result["status"] = "measured"
        exit_code = 0
    except Exception as error:
        result["error"] = f"{type(error).__name__}: {error}"
        print(result["error"], file=sys.stderr)
    result["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
    serialized = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(serialized, encoding="utf-8")
        print(f"{result['status']}: {args.output}")
    else:
        print(serialized)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
