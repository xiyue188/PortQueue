// 验证展示编号迁移保留原始业务标识和请求关联。
using System.Globalization;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using PortQueue.Application.Appointments;
using PortQueue.Infrastructure.Appointments;
using PortQueue.Infrastructure.Database;

namespace PortQueue.Api.Tests.Appointments;

/// <summary>只在随机测试库复原旧登记事实，验收编号整理与旧请求重放的连续性。</summary>
[Trait("Category", "Database")]
public sealed class BusinessNumberMigrationTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    [Fact]
    public async Task LegacyRequestSurvivesRenameWithFactsAuditAndManualNumbersPreserved()
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        var ship = await db.ExecuteScalarAsync<long>("SELECT MIN(ship_id) FROM dbo.ship WHERE status_code='ACTIVE'");
        var actor = await db.ExecuteScalarAsync<long>("SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher'");
        var data = new AppointmentRegistration(ship.ToString(CultureInfo.InvariantCulture), null, null,
            new DateTimeOffset(2032, 1, 1, 0, 0, 0, TimeSpan.Zero), null, 100, 2000,
            new DateTimeOffset(2032, 1, 1, 1, 0, 0, TimeSpan.Zero), new DateTimeOffset(2032, 1, 2, 1, 0, 0, TimeSpan.Zero),
            4, 8, 3, false, "旧登记测试");
        var payload = JsonSerializer.Serialize(data, Json);
        await EnsureAdministrator(db);
        var key = Guid.NewGuid();
        var legacy = await InsertLegacy(db, key, actor, ship, payload);
        var manualKey = Guid.NewGuid();
        var manual = await InsertLegacy(db, manualKey, actor, ship, payload);
        await db.ExecuteAsync("UPDATE dbo.arrival_appointment SET appointment_no='CUSTOM-BOOKING' WHERE appointment_id=@id; UPDATE dbo.port_call SET call_no='CUSTOM-CALL' WHERE port_call_id=@call", new { id = manual.AppointmentId, call = manual.CallId });
        var original = (await db.QueryAsync<string>("SELECT CONCAT(audit_id,':',new_data_json) FROM dbo.audit_log ORDER BY audit_id")).ToArray();
        var facts = await Facts(db, legacy.AppointmentId);

        await fixture.ApplyScriptAsync("20_business_numbers.sql");
        var numbers = await db.QuerySingleAsync<(string AppointmentNo, string CallNo)>("SELECT a.appointment_no,c.call_no FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id WHERE a.appointment_id=@id", new { id = legacy.AppointmentId });
        // 原创建审计 2026-01-01 16:30 UTC 对应上海 1 月 2 日，与预约未来到港日无关。
        Assert.Equal($"PQ-20260102-{legacy.AppointmentId:D6}", numbers.AppointmentNo);
        Assert.Equal($"PC-20260102-{legacy.CallId:D6}", numbers.CallNo);
        Assert.Equal(facts, await Facts(db, legacy.AppointmentId));
        Assert.Equal("CUSTOM-BOOKING", await db.ExecuteScalarAsync<string>("SELECT appointment_no FROM dbo.arrival_appointment WHERE appointment_id=@id", new { id = manual.AppointmentId }));
        Assert.Equal("CUSTOM-CALL", await db.ExecuteScalarAsync<string>("SELECT call_no FROM dbo.port_call WHERE port_call_id=@id", new { id = manual.CallId }));
        var after = (await db.QueryAsync<string>("SELECT CONCAT(audit_id,':',new_data_json) FROM dbo.audit_log ORDER BY audit_id")).ToArray();
        Assert.Equal(original, after.Take(original.Length));
        Assert.Equal(original.Length + 2, after.Length);
        Assert.Equal(2, await db.ExecuteScalarAsync<int>("""
            SELECT COUNT(*) FROM dbo.audit_log WHERE JSON_VALUE(new_data_json,'$.number_revision')='business-number-v1'
                AND old_data_json IS NOT NULL AND ((table_name='arrival_appointment' AND record_id=@appointment)
                    OR (table_name='port_call' AND record_id=@call))
            """, new { appointment = legacy.AppointmentId.ToString(CultureInfo.InvariantCulture), call = legacy.CallId.ToString(CultureInfo.InvariantCulture) }));

        // 正常 API 仓储与 SQL 过程仍识别原请求；修改表单、变更操作者均不能借改号绕过冲突。
        var registration = new SqlAppointmentRegistration(new TestConnections(fixture.ConnectionString));
        var replay = await registration.SaveAsync("CREATE", actor, data, key, null, null, false, CancellationToken.None);
        Assert.True(replay.Replayed);
        Assert.Equal(legacy.AppointmentId.ToString(CultureInfo.InvariantCulture), replay.AppointmentId);
        var conflict = await Assert.ThrowsAsync<RegistrationException>(() => registration.SaveAsync("CREATE", actor, data with { CargoTeu = 101 }, key, null, null, false, CancellationToken.None));
        Assert.Equal("REQUEST_KEY_CONFLICT", conflict.Code);
        var manuallyNamedReplay = await registration.SaveAsync("CREATE", actor, data, manualKey, null, null, false, CancellationToken.None);
        Assert.Equal(manual.AppointmentId.ToString(CultureInfo.InvariantCulture), manuallyNamedReplay.AppointmentId);
        await fixture.ApplyScriptAsync("20_business_numbers.sql");
        Assert.Equal(after, await db.QueryAsync<string>("SELECT CONCAT(audit_id,':',new_data_json) FROM dbo.audit_log ORDER BY audit_id"));
    }

    [Fact]
    public async Task RenamedLegacyScenarioRemainsTheSameVisitWhenSeedIsRunAgain()
    {
        await fixture.ApplyScriptAsync("15_yangshan_reference.sql");
        await using var db = new SqlConnection(fixture.ConnectionString);
        await EnsureAdministrator(db);
        var actor = await db.ExecuteScalarAsync<long>("SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher'");
        var ship = await db.QuerySingleAsync<long>("""
            INSERT dbo.shipping_company(company_code,company_name,status_code) VALUES('PQ4-JH',N'江海联运有限公司','ACTIVE');
            DECLARE @company bigint=SCOPE_IDENTITY(),@type bigint=(SELECT dictionary_item_id FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE' AND item_code='CONTAINER');
            INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,deadweight_t,shipping_company_id,status_code)
            VALUES('9894131','990040013',N'江澜启明',@type,221,31,11.8,47000,@company,'ACTIVE');
            SELECT CONVERT(bigint,SCOPE_IDENTITY());
            """);
        var legacy = await InsertLegacy(db, Guid.Parse("40000000-0000-4000-8000-000000000013"), actor, ship, "{}");
        await fixture.ApplyScriptAsync("20_business_numbers.sql");
        var facts = await Facts(db, legacy.AppointmentId);
        await fixture.ApplyScriptAsync("17_seed_anchorage_scenarios.sql");
        await fixture.ApplyScriptAsync("18_refine_anchorage_scenarios.sql");
        Assert.Equal(facts, await Facts(db, legacy.AppointmentId));
        Assert.Equal(15, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id JOIN dbo.ship s ON s.ship_id=c.ship_id WHERE s.mmsi BETWEEN '990040001' AND '990040015'"));
        var auditCount = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.audit_log");
        await fixture.ApplyScriptAsync("17_seed_anchorage_scenarios.sql");
        await fixture.ApplyScriptAsync("18_refine_anchorage_scenarios.sql");
        await fixture.ApplyScriptAsync("20_business_numbers.sql");
        Assert.Equal(facts, await Facts(db, legacy.AppointmentId));
        Assert.Equal(auditCount, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.audit_log"));
    }

    private static Task<int> EnsureAdministrator(SqlConnection db) => db.ExecuteAsync("""
        IF NOT EXISTS(SELECT 1 FROM dbo.user_account WHERE username='number-migration.admin')
            INSERT dbo.user_account(username,display_name,role_code,password_hash,status_code)
            VALUES('number-migration.admin',N'编号整理验收','ADMIN',CRYPT_GEN_RANDOM(32),'ENABLED');
        """);

    private static Task<(long AppointmentId, long CallId)> InsertLegacy(SqlConnection db, Guid key, long actor, long ship, string payload) => db.QuerySingleAsync<(long, long)>("""
        DECLARE @suffix varchar(32)=REPLACE(CONVERT(varchar(36),@key),'-',''),@call bigint,@appointment bigint;
        INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,cargo_teu,cargo_weight_t,call_status_code)
        VALUES('PC'+@suffix,@ship,'2032-01-01',100,2000,'PLANNED');
        SET @call=SCOPE_IDENTITY();
        INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,
            estimated_operation_hours,declared_draft_m,priority_level,dangerous_goods_flag,special_requirement,appointment_status_code)
        VALUES('PQ'+@suffix,@call,'2032-01-01T01:00:00','2032-01-02T01:00:00',4,8,3,0,N'旧登记测试','DRAFT');
        SET @appointment=SCOPE_IDENTITY();
        INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id,operated_at)
        VALUES('port_call',CONVERT(varchar(100),@call),'INSERT',
            (SELECT * FROM dbo.port_call WHERE port_call_id=@call FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),@actor,'2026-01-01T16:30:00'),
            ('arrival_appointment',CONVERT(varchar(100),@appointment),'INSERT',
            JSON_MODIFY((SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@appointment FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER),
                '$.request_hash',CONVERT(varchar(64),HASHBYTES('SHA2_256',CONCAT(@payload,'|',0)),2)),@actor,'2026-01-01T16:30:00');
        SELECT @appointment,@call;
        """, new { key, actor, ship, payload });

    private static Task<string> Facts(SqlConnection db, long id) => db.QuerySingleAsync<string>("""
        SELECT (SELECT a.appointment_id,a.port_call_id,a.requested_arrival_at,a.requested_departure_at,a.estimated_operation_hours,
            a.declared_draft_m,a.special_requirement,a.priority_level,a.appointment_status_code,a.submitted_at,a.reviewed_at,
            c.ship_id,c.planned_arrival_at,c.planned_departure_at,c.cargo_teu,c.cargo_weight_t,c.call_status_code
            FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id WHERE a.appointment_id=@id
            FOR JSON PATH,INCLUDE_NULL_VALUES,WITHOUT_ARRAY_WRAPPER)
        """, new { id });

    private sealed class TestConnections(string connectionString) : ISqlConnectionFactory
    {
        public SqlConnection Create() => new(connectionString);
    }
}
