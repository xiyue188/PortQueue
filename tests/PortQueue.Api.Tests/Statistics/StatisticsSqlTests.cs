// 用可核算样本对照 SQL 的等待、资源占用和偏差结果。
using System.Globalization;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using PortQueue.Api.Tests.Appointments;

namespace PortQueue.Api.Tests.Statistics;

[Trait("Category", "Database")]
public sealed class StatisticsSqlTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    private static readonly DateTime At = new(2025, 6, 9, 14, 0, 0, DateTimeKind.Utc);
    private static readonly decimal[] CompletedDurations = [60m, 120m];

    [Fact]
    public async Task EmptySampleHasNullMeansAndSevenShanghaiDates()
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        var sql = await db.QuerySingleAsync<string>("EXEC dbo.usp_query_statistics @from='2025-06-04',@to='2025-06-10',@ship_id=9223372036854775807,@as_of='2025-06-10T16:00:00';");
        using var document = JsonDocument.Parse(sql);
        var report = document.RootElement;
        Assert.Equal(JsonValueKind.Null, report.GetProperty("Summary").GetProperty("AverageStayMinutes").ValueKind);
        Assert.Equal(7, report.GetProperty("DailyStays").GetArrayLength());
        Assert.Empty(report.GetProperty("CompletedStays").EnumerateArray());
        Assert.Equal(0m, report.GetProperty("Summary").GetProperty("OccupancyPercent").GetDecimal());
        Assert.All(report.GetProperty("DailyStays").EnumerateArray(), d =>
        { Assert.Equal(0, d.GetProperty("SampleCount").GetInt32()); Assert.Equal(JsonValueKind.Null, d.GetProperty("AverageMinutes").ValueKind); });
        using var thirty = await Read(db, "2025-05-12", "2025-06-10", ship: long.MaxValue);
        Assert.Equal(30, thirty.RootElement.GetProperty("DailyVisits").GetArrayLength());
        Assert.Equal("2025-05-12", thirty.RootElement.GetProperty("DailyVisits")[0].GetProperty("Date").GetString());
        foreach (var name in new[] { "CompletedStays", "CompletedVisits", "CurrentStays", "Occupancies", "Deviations" })
            Assert.Equal(JsonValueKind.Array, report.GetProperty(name).ValueKind);
    }

    [Fact]
    public async Task MultipleStaysExcludeGapAndGroupAtShanghaiLeaveDay()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await Stay(db, seed, At, At.AddHours(1));
        await Stay(db, seed, At.AddHours(3), At.AddHours(5));
        using var report = await Read(db, ship: seed.Ship);
        var root = report.RootElement;
        Assert.Equal(CompletedDurations, Rows(root, "CompletedStays").Select(Minutes));
        var visit = Assert.Single(Rows(root, "CompletedVisits"));
        Assert.Equal(180m, Minutes(visit));
        Assert.Equal("2025-06-10", visit.GetProperty("GroupDate").GetString());
        Assert.Equal(JsonValueKind.Null, visit.GetProperty("QueueEntryId").ValueKind);
        Assert.Equal(JsonValueKind.Null, visit.GetProperty("AnchorageName").ValueKind);
        Assert.Equal(90m, root.GetProperty("Summary").GetProperty("AverageStayMinutes").GetDecimal());
        Assert.Equal(180m, root.GetProperty("Summary").GetProperty("AverageVisitMinutes").GetDecimal());
        Assert.Equal(60m, root.GetProperty("DailyStays")[0].GetProperty("AverageMinutes").GetDecimal());
        Assert.Equal(120m, root.GetProperty("DailyStays")[1].GetProperty("AverageMinutes").GetDecimal());
        Assert.Equal(JsonValueKind.String, visit.GetProperty("AppointmentId").ValueKind);
        Assert.Equal(TimeSpan.Zero, visit.GetProperty("StartedAt").GetDateTimeOffset().Offset);
        Assert.Equal("", root.GetProperty("Snapshot").GetString());
        var raw = root.GetRawText(); using var repeated = await Read(db, ship: seed.Ship);
        Assert.Equal(raw, repeated.RootElement.GetRawText());
    }

    [Fact]
    public async Task CurrentWaitingIgnoresRangeAndCancelledStatusButPreventsIncompleteCumulativeSample()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await Stay(db, seed, At.AddDays(-1), At.AddDays(-1).AddHours(1));
        await Stay(db, seed, At, null);
        await db.ExecuteAsync("UPDATE dbo.arrival_appointment SET appointment_status_code='CANCELLED' WHERE appointment_id=@id;", new { id = seed.Appointment });
        using var report = await Read(db, "2025-06-10", "2025-06-10", ship: seed.Ship, asOf: At.AddHours(14));
        var root = report.RootElement; var current = Assert.Single(Rows(root, "CurrentStays"));
        Assert.Equal(840m, Minutes(current)); Assert.Equal("CANCELLED", current.GetProperty("AppointmentStatusCode").GetString());
        Assert.Empty(Rows(root, "CompletedVisits")); Assert.Empty(Rows(root, "CompletedStays"));
        Assert.Equal(1, root.GetProperty("Summary").GetProperty("CurrentAnchorageCount").GetInt32());
        using var filtered = await Read(db, ship: seed.Ship, status: "APPROVED"); Assert.Empty(Rows(filtered.RootElement, "CurrentStays"));
    }

    [Fact]
    public async Task TrueZeroStayIsASampleAndDirectArrivalIsNotAZeroWait()
    {
        var zero = await Seed(); var direct = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await Stay(db, zero, At, At);
        using var zeroReport = await Read(db, ship: zero.Ship);
        Assert.Equal(0m, Minutes(Assert.Single(Rows(zeroReport.RootElement, "CompletedStays"))));
        Assert.Equal(0m, zeroReport.RootElement.GetProperty("Summary").GetProperty("AverageVisitMinutes").GetDecimal());
        await Operate(db, direct, "PORT_ENTER", At); await Operate(db, direct, "BERTHING", At.AddHours(1));
        await Operate(db, direct, "UNBERTHING", At.AddHours(3));
        using var directReport = await Read(db, ship: direct.Ship);
        Assert.Empty(Rows(directReport.RootElement, "CompletedStays")); Assert.Empty(Rows(directReport.RootElement, "CompletedVisits"));
        Assert.Equal(JsonValueKind.Null, directReport.RootElement.GetProperty("Summary").GetProperty("AverageStayMinutes").ValueKind);
        Assert.Equal(0m, Minutes(Assert.Single(Rows(directReport.RootElement, "Deviations"))));
        Assert.Equal(100m, directReport.RootElement.GetProperty("Summary").GetProperty("OnTimePercent").GetDecimal());
    }

    [Fact]
    public async Task OccupancyClipsObservationContinuesPastPlanAndKeepsActualEndpoints()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await Operate(db, seed, "PORT_ENTER", At); await Operate(db, seed, "BERTHING", At.AddHours(1));
        // Shanghai 10 June is [16:00Z,16:00Z), observation stops 04:00Z: 12h denominator, 12h occupied.
        using var report = await Read(db, "2025-06-10", "2025-06-10", berth: seed.Berth, asOf: At.AddHours(14));
        var root = report.RootElement; var occupancy = Assert.Single(Rows(root, "Occupancies"));
        Assert.Equal(720m, Minutes(occupancy)); Assert.Equal(new DateTimeOffset(At.AddHours(1)), occupancy.GetProperty("StartedAt").GetDateTimeOffset());
        Assert.Equal(JsonValueKind.Null, occupancy.GetProperty("EndedAt").ValueKind);
        Assert.Equal("2025-06-09", occupancy.GetProperty("GroupDate").GetString());
        var usage = Assert.Single(Rows(root, "BerthUsage")); Assert.Equal(43200L, usage.GetProperty("ObservedSeconds").GetInt64());
        Assert.Equal(100m, usage.GetProperty("OccupancyPercent").GetDecimal());
        Assert.Equal(100m, root.GetProperty("Summary").GetProperty("OccupancyPercent").GetDecimal());
        Assert.Empty(Rows(root, "Deviations")); // Real berth was the preceding Shanghai day.
    }

    [Fact]
    public async Task TouchingOccupancyIntervalsCountBothCallsWithoutOverlap()
    {
        var first = await Seed(); var second = await Seed(first.Berth); await using var db = new SqlConnection(fixture.ConnectionString);
        await Operate(db, first, "PORT_ENTER", At); await Operate(db, first, "BERTHING", At.AddHours(1));
        await Operate(db, first, "UNBERTHING", At.AddHours(3));
        await Operate(db, second, "PORT_ENTER", At.AddHours(2)); await Operate(db, second, "BERTHING", At.AddHours(3));
        await Operate(db, second, "UNBERTHING", At.AddHours(4));
        using var report = await Read(db, berth: first.Berth, asOf: At.AddHours(6));
        Assert.Equal(2, Rows(report.RootElement, "Occupancies").Length);
        var usage = Assert.Single(Rows(report.RootElement, "BerthUsage")); Assert.Equal(180m, usage.GetProperty("OccupiedMinutes").GetDecimal());
        Assert.Equal(2, usage.GetProperty("CallCount").GetInt32());
        Assert.Equal(60m, report.RootElement.GetProperty("Summary").GetProperty("AverageDeviationMinutes").GetDecimal());
        Assert.Equal(50m, report.RootElement.GetProperty("Summary").GetProperty("OnTimePercent").GetDecimal());
        using var boundary = await Read(db, berth: first.Berth, asOf: At.AddHours(3));
        Assert.Single(Rows(boundary.RootElement, "Occupancies"));
        Assert.Equal(120m, Assert.Single(Rows(boundary.RootElement, "BerthUsage")).GetProperty("OccupiedMinutes").GetDecimal());
        await db.ExecuteAsync("UPDATE dbo.berth SET status_code='DISABLED' WHERE berth_id=@id;", new { id = first.Berth });
        using var disabled = await Read(db, berth: first.Berth, asOf: At.AddHours(6));
        Assert.Equal(180m, Assert.Single(Rows(disabled.RootElement, "BerthUsage")).GetProperty("OccupiedMinutes").GetDecimal());
    }

    [Fact]
    public async Task LaterConfirmedAndDraftVersionsCannotRewriteBaselineAndCorrectionsRecompute()
    {
        var seed = await Seed(); var otherBerth = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await Operate(db, seed, "PORT_ENTER", At); await Operate(db, seed, "BERTHING", At.AddHours(2));
        await Operate(db, seed, "UNBERTHING", At.AddHours(4));
        using var before = await Read(db, ship: seed.Ship);
        Assert.Equal(60m, Minutes(Assert.Single(Rows(before.RootElement, "Deviations"))));
        await db.ExecuteAsync("""
            UPDATE dbo.berth_plan_revision SET is_current=0 WHERE revision_id=@revision;
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,
                revision_reason,revised_by,revised_at,confirmed_by,confirmed_at,is_current)
            SELECT berth_plan_id,2,@other,DATEADD(hour,2,planned_berthing_at),DATEADD(hour,2,planned_unberthing_at),
                N'后续延期',@actor,DATEADD(hour,3,@at),@actor,DATEADD(hour,3,@at),1 FROM dbo.berth_plan_revision WHERE revision_id=@revision;
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,revised_at,is_current)
            SELECT berth_plan_id,3,berth_id,DATEADD(hour,3,planned_berthing_at),DATEADD(hour,3,planned_unberthing_at),N'未确认候选',@actor,DATEADD(hour,5,@at),0
                FROM dbo.berth_plan_revision WHERE revision_id=@revision;
            """, new { revision = seed.Revision, actor = seed.Actor, at = At, other = otherBerth.Berth });
        using var after = await Read(db, ship: seed.Ship); var unchanged = Assert.Single(Rows(after.RootElement, "Deviations"));
        Assert.Equal(60m, Minutes(unchanged)); Assert.Equal(seed.Revision.ToString(CultureInfo.InvariantCulture), unchanged.GetProperty("ExecutedRevisionId").GetString());
        using var executedBerth = await Read(db, ship: seed.Ship, berth: seed.Berth);
        Assert.Single(Rows(executedBerth.RootElement, "Deviations"));
        using var latestBerth = await Read(db, ship: seed.Ship, berth: otherBerth.Berth);
        Assert.Empty(Rows(latestBerth.RootElement, "Deviations"));
        var berthEvent = await db.ExecuteScalarAsync<long>("SELECT event_id FROM dbo.v_port_event WHERE appointment_id=@id AND event_type_code='BERTHING';", new { id = seed.Appointment });
        await Operate(db, seed, "CORRECT_TIME", At.AddHours(2).AddMinutes(-30), berthEvent);
        using var corrected = await Read(db, ship: seed.Ship);
        Assert.Equal(30m, Minutes(Assert.Single(Rows(corrected.RootElement, "Deviations"))));
        Assert.Equal(150m, Minutes(Assert.Single(Rows(corrected.RootElement, "Occupancies"))));
        Assert.NotEqual(before.RootElement.GetRawText(), corrected.RootElement.GetRawText());
    }

    [Fact]
    public async Task FiltersUseConfirmedOrExecutedBerthAndHistoricalDisabledResourcesRemain()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await Stay(db, seed, At, At.AddHours(1));
        using var matching = await Read(db, ship: seed.Ship, berth: seed.Berth, status: "APPROVED");
        Assert.Single(Rows(matching.RootElement, "CompletedStays"));
        foreach (var report in new[] { await Read(db, ship: long.MaxValue, berth: seed.Berth), await Read(db, ship: seed.Ship, berth: long.MaxValue), await Read(db, ship: seed.Ship, status: "REJECTED") })
        { using (report) Assert.Empty(Rows(report.RootElement, "CompletedStays")); }
        await db.ExecuteAsync("UPDATE dbo.berth_plan SET plan_status_code='DRAFT' WHERE appointment_id=@id; UPDATE dbo.berth_plan_revision SET confirmed_at=NULL,confirmed_by=NULL WHERE revision_id=@revision;", new { id = seed.Appointment, revision = seed.Revision });
        using var draft = await Read(db, ship: seed.Ship, berth: seed.Berth); Assert.Empty(Rows(draft.RootElement, "CompletedStays"));
        using var unfiltered = await Read(db, ship: seed.Ship); Assert.Single(Rows(unfiltered.RootElement, "CompletedStays"));
        await db.ExecuteAsync("UPDATE dbo.berth SET status_code='DISABLED' WHERE berth_id=@id; UPDATE dbo.ship SET status_code='DISABLED' WHERE ship_id=@ship;", new { id = seed.Berth, ship = seed.Ship });
        using var disabled = await Read(db, ship: seed.Ship);
        Assert.Single(Rows(disabled.RootElement, "CompletedStays"));
        Assert.Contains(Rows(disabled.RootElement, "Berths"), r => r.GetProperty("BerthId").GetString() == seed.Berth.ToString(CultureInfo.InvariantCulture) && r.GetProperty("StatusCode").GetString() == "DISABLED");
        Assert.Contains(Rows(disabled.RootElement, "Ships"), r => r.GetProperty("ShipId").GetString() == seed.Ship.ToString(CultureInfo.InvariantCulture));
        Assert.Contains(Rows(disabled.RootElement, "BerthUsage"), r => r.GetProperty("BerthId").GetString() == seed.Berth.ToString(CultureInfo.InvariantCulture) && r.GetProperty("ObservedSeconds").GetInt64() == 172800);
    }

    [Fact]
    public async Task ApplicationPermissionReadsStatisticsButCannotReadRawAuditOrWriteFacts()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); await db.OpenAsync();
        Assert.Equal(21, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM sys.tables WHERE schema_id=SCHEMA_ID('dbo') AND is_ms_shipped=0;"));
        Assert.Equal(3, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM sys.views WHERE schema_id=SCHEMA_ID('dbo') AND is_ms_shipped=0;"));
        Assert.Equal(30, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM sys.procedures WHERE schema_id=SCHEMA_ID('dbo') AND is_ms_shipped=0;"));
        await db.ExecuteAsync("EXECUTE AS USER='portqueue_probe';");
        try
        {
            using var report = await Read(db, ship: long.MaxValue); Assert.Empty(Rows(report.RootElement, "CompletedStays"));
            foreach (var sql in new[] { "UPDATE dbo.port_event SET event_time=event_time;", "SELECT new_data_json FROM dbo.audit_log;", "SELECT remark FROM dbo.port_event;" })
            { var error = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync(sql)); Assert.True(error.Number is 229 or 230); }
        }
        finally { await db.ExecuteAsync("REVERT;"); }
        await fixture.ApplyScriptAsync("06_smoke_tests.sql");
    }

    [Theory]
    [InlineData(30, -30, 100)]
    [InlineData(60, 0, 100)]
    [InlineData(61, 1, 0)]
    public async Task SignedDeviationUsesNoUnapprovedTolerance(int actualMinutes, int deviation, int onTimePercent)
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await Operate(db, seed, "PORT_ENTER", At); await Operate(db, seed, "BERTHING", At.AddMinutes(actualMinutes));
        using var report = await Read(db, ship: seed.Ship);
        Assert.Equal(deviation, Minutes(Assert.Single(Rows(report.RootElement, "Deviations"))));
        Assert.Equal(onTimePercent, report.RootElement.GetProperty("Summary").GetProperty("OnTimePercent").GetDecimal());
    }

    [Fact]
    public async Task ZeroObservedSecondsHasNoRateAndFutureObservationIsRejected()
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        using var report = await Read(db, "2025-06-10", "2025-06-10", ship: long.MaxValue, asOf: new DateTime(2025, 6, 9, 16, 0, 0, DateTimeKind.Utc));
        Assert.Equal(JsonValueKind.Null, report.RootElement.GetProperty("Summary").GetProperty("OccupancyPercent").ValueKind);
        Assert.All(Rows(report.RootElement, "BerthUsage"), row => Assert.Equal(0, row.GetProperty("ObservedSeconds").GetInt64()));
        var error = await Assert.ThrowsAsync<SqlException>(() => Read(db, asOf: DateTime.UtcNow.AddDays(1)));
        Assert.Equal(52601, error.Number);
    }

    [Fact]
    public async Task SharedScheduleLockRejectsBusyQueryWithoutReturningPartialReport()
    {
        await using var writer = new SqlConnection(fixture.ConnectionString); await writer.OpenAsync();
        await using var transaction = await writer.BeginTransactionAsync();
        await writer.ExecuteAsync("EXEC sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=0;", transaction: transaction);
        await using var reader = new SqlConnection(fixture.ConnectionString); await reader.OpenAsync();
        var error = await Assert.ThrowsAsync<SqlException>(() => Read(reader, ship: long.MaxValue));
        Assert.Equal(52602, error.Number); Assert.Equal(0, await reader.ExecuteScalarAsync<int>("SELECT @@TRANCOUNT;"));
        await transaction.RollbackAsync();
    }

    [Theory]
    [InlineData("@from=NULL,@to='2025-06-10'")]
    [InlineData("@from='2025-06-11',@to='2025-06-10'")]
    [InlineData("@from='2024-06-09',@to='2025-06-10'")]
    [InlineData("@from='2025-06-09',@to='2025-06-11'")]
    [InlineData("@from='2025-06-09',@to='2025-06-10',@status='INVALID'")]
    [InlineData("@from='2025-06-09',@to='2025-06-10',@ship_id=0")]
    [InlineData("@from='2025-06-09',@to='2025-06-10',@berth_id=-1")]
    [InlineData("@from='2025-06-09',@to='2025-06-10',@home_port_code='UNKNOWN'")]
    public async Task InvalidQueriesFailWithSpecificErrorAndNoOpenTransaction(string parameters)
    {
        await using var db = new SqlConnection(fixture.ConnectionString); await db.OpenAsync();
        var error = await Assert.ThrowsAsync<SqlException>(() => db.QuerySingleAsync<string>("EXEC dbo.usp_query_statistics " + parameters + ",@as_of='2025-06-10T04:00:00';"));
        Assert.Equal(52601, error.Number); Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT @@TRANCOUNT;"));
    }

    private static JsonElement[] Rows(JsonElement report, string name) => report.GetProperty(name).EnumerateArray().ToArray();
    private static decimal Minutes(JsonElement row) => row.GetProperty("Minutes").GetDecimal();
    private static async Task<JsonDocument> Read(SqlConnection db, string from = "2025-06-09", string to = "2025-06-10", long? ship = null, long? berth = null, string status = "", DateTime? asOf = null)
        => JsonDocument.Parse(await db.QuerySingleAsync<string>("EXEC dbo.usp_query_statistics @from,@to,@ship,@berth,@status,@as_of=@asOf;", new { from, to, ship, berth, status, asOf = asOf ?? At.AddHours(26) }));
    private static async Task Stay(SqlConnection db, SeedData seed, DateTime start, DateTime? end)
    {
        await db.ExecuteAsync("EXEC dbo.usp_record_anchorage_event @ap,@anchor,'ANCHORAGE_ENTER',@start,@actor;", new { ap = seed.Appointment, anchor = seed.Anchor, start, actor = seed.Actor });
        if (end.HasValue) await db.ExecuteAsync("""
            DECLARE @stay bigint=(SELECT queue_entry_id FROM dbo.v_anchorage_queue WHERE appointment_id=@ap AND left_anchorage_at IS NULL);
            EXEC dbo.usp_record_anchorage_event @ap,@anchor,'ANCHORAGE_LEAVE',@end,@actor,@queue_entry_id=@stay;
            """, new { ap = seed.Appointment, anchor = seed.Anchor, end, actor = seed.Actor });
    }
    private static async Task Operate(SqlConnection db, SeedData seed, string action, DateTime time, long? eventId = null)
        => await db.ExecuteAsync("""
            DECLARE @snapshot varchar(64); EXEC dbo.usp_operation_snapshot @id,@snapshot OUTPUT;
            EXEC dbo.usp_operate_port_event @id,@actor,@key,@snapshot,@action,@time,N'隔离事实核验',@event_id=@eventId,@executed_revision_id=@revision;
            """, new { id = seed.Appointment, actor = seed.Actor, key = Guid.NewGuid(), action, time, eventId, revision = action is "BERTHING" or "UNBERTHING" ? seed.Revision : (long?)null });
    private async Task<SeedData> Seed(long? berth = null)
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        return await db.QuerySingleAsync<SeedData>("""
            SET QUOTED_IDENTIFIER ON;
            DECLARE @port bigint=(SELECT port_id FROM dbo.port WHERE port_code='SH-YS'),@actor bigint=(SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher');
            DECLARE @type bigint=(SELECT dictionary_item_id FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE' AND item_code='CONTAINER');
            IF @berth IS NULL
            BEGIN
                DECLARE @terminal bigint=(SELECT TOP(1) terminal_id FROM dbo.terminal WHERE port_id=@port AND status_code='AVAILABLE');
                INSERT dbo.berth(terminal_id,berth_code,berth_name,length_m,max_draft_m,max_dwt,status_code) VALUES(@terminal,@tag,@tag,400,20,200000,'AVAILABLE');
                SET @berth=SCOPE_IDENTITY(); INSERT dbo.berth_ship_type(berth_id,ship_type_item_id,relation_status) VALUES(@berth,@type,'ENABLED');
            END;
            DECLARE @company bigint=(SELECT TOP(1) company_id FROM dbo.shipping_company);
            INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,deadweight_t,shipping_company_id,status_code)
            VALUES(LEFT(@tag,7),LEFT(@tag,9),@tag,@type,180,25,10,30000,@company,'ACTIVE'); DECLARE @ship bigint=SCOPE_IDENTITY();
            INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,planned_departure_at,call_status_code) VALUES(@tag,@ship,@at,DATEADD(day,2,@at),'PLANNED');
            DECLARE @call bigint=SCOPE_IDENTITY();
            INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,estimated_operation_hours,declared_draft_m,priority_level,appointment_status_code,submitted_at,reviewed_by,reviewed_at)
            VALUES(@tag,@call,@at,DATEADD(day,2,@at),3,8,1,'APPROVED',DATEADD(day,-4,@at),@actor,DATEADD(day,-3,@at)); DECLARE @ap bigint=SCOPE_IDENTITY();
            INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id,operated_at)
            VALUES('arrival_appointment',CONVERT(varchar(100),@ap),'INSERT',(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@ap FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),@actor,DATEADD(day,-3,@at));
            INSERT dbo.berth_plan(appointment_id,plan_status_code) VALUES(@ap,'CONFIRMED'); DECLARE @plan bigint=SCOPE_IDENTITY();
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,revised_at,confirmed_by,confirmed_at,is_current)
            VALUES(@plan,1,@berth,DATEADD(hour,1,@at),DATEADD(hour,3,@at),N'统计手算历史基准',@actor,DATEADD(day,-1,@at),@actor,DATEADD(hour,-1,@at),1);
            SELECT @ap Appointment,@ship Ship,@berth Berth,CONVERT(bigint,SCOPE_IDENTITY()) Revision,@actor Actor,
                (SELECT TOP(1) anchorage_id FROM dbo.anchorage WHERE port_id=@port AND status_code='AVAILABLE') Anchor;
            """, new { tag = Guid.NewGuid().ToString("N")[..25], berth, at = At });
    }
    private sealed record SeedData(long Appointment, long Ship, long Berth, long Revision, long Actor, long Anchor);
}
