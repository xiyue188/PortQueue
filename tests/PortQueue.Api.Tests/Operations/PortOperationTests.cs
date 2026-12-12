// 核验进港、靠离泊及事实更正，避免时间更正破坏占用和执行版本。
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Dapper;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.DependencyInjection;
using PortQueue.Api.Controllers;
using PortQueue.Api.Tests.Appointments;
using PortQueue.Application.Accounts;
using PortQueue.Application.Operations;

namespace PortQueue.Api.Tests.Operations;

[Trait("Category", "Database")]
public sealed class PortOperationTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    // Fixed past times keep the tests independent of wall-clock seconds and make chronology assertions exact.
    private static readonly DateTimeOffset At = new(2025, 6, 10, 8, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task SameSecondSubmissionPrecedesReviewAndUsesSubmissionAuditActor()
    {
        var seed = await Seed(withPlan: false);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, reviewer) = await Login(factory, "REVIEWER"); using var owned = client;
        await using var db = new SqlConnection(fixture.ConnectionString);
        // The later review snapshot retains submitted_at; it must not become evidence of who submitted.
        await db.ExecuteAsync("""
            UPDATE dbo.arrival_appointment SET appointment_status_code='DRAFT',submitted_at=NULL,reviewed_at=NULL,reviewed_by=NULL WHERE appointment_id=@id;
            DECLARE @draft nvarchar(max)=(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
            UPDATE dbo.arrival_appointment SET appointment_status_code='PENDING',submitted_at=@at WHERE appointment_id=@id;
            DECLARE @pending nvarchar(max)=(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
            INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
            VALUES('arrival_appointment',CONVERT(varchar(100),@id),'UPDATE',@draft,@pending,@submitter);
            UPDATE dbo.arrival_appointment SET appointment_status_code='APPROVED',reviewed_at=@at,reviewed_by=@reviewer WHERE appointment_id=@id;
            INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id)
            VALUES('arrival_appointment',CONVERT(varchar(100),@id),'UPDATE',@pending,
                (SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),@reviewer);
            """, new { id = seed.Appointment, at = At.AddDays(-1).UtcDateTime, submitter = seed.Actor, reviewer });
        var detail = await Detail(client, seed);
        Assert.Collection(detail.Timeline, x => Assert.Equal("SUBMITTED", x.Kind), x => Assert.Equal("REVIEWED", x.Kind));
        Assert.Equal(detail.Timeline[0].Time, detail.Timeline[1].Time);
        Assert.Equal(await db.ExecuteScalarAsync<string>("SELECT display_name FROM dbo.user_account WHERE user_id=@id", new { id = seed.Actor }), detail.Timeline[0].ActorName);
        Assert.Equal("实际操作测试", detail.Timeline[1].ActorName);
    }

    [Fact]
    public async Task SubmissionWithoutMatchingAuditDoesNotBorrowReviewerIdentity()
    {
        var seed = await Seed(withPlan: false); await using var db = new SqlConnection(fixture.ConnectionString);
        await db.ExecuteAsync("UPDATE dbo.arrival_appointment SET submitted_at=@at WHERE appointment_id=@id", new { id = seed.Appointment, at = At.AddDays(-4).UtcDateTime });
        var json = await db.QuerySingleAsync<string>("EXEC dbo.usp_query_operations 'detail',@appointment_id=@id", new { id = seed.Appointment });
        var detail = JsonSerializer.Deserialize<OperationVisitDetail>(json)!;
        Assert.Null(Assert.Single(detail.Timeline, x => x.Kind == "SUBMITTED").ActorName);
    }

    [Fact]
    public async Task RecorderCompletesDirectVisitAndCorrectsAllThreeFactsWithAuditedReplay()
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, actor) = await Login(factory, "RECORDER"); using var owned = client;
        var initial = await Detail(client, seed); Assert.Equal("PORT_ENTER", initial.Visit.TaskCode);
        Assert.Empty(initial.Events); Assert.Empty(initial.Corrections); Assert.Empty(initial.ImpactedPlans); Assert.NotEmpty(initial.Timeline);
        var entryRequest = Request(initial, "PORT_ENTER", At);
        var entry = await Success(client, seed, entryRequest);
        Assert.False(entry.Replayed);
        var replay = await Success(client, seed, entryRequest); Assert.True(replay.Replayed); Assert.Equal(entry.EventId, replay.EventId);
        var receipt = await client.GetFromJsonAsync<OperationReceipt>($"/api/operations/requests/{entryRequest.RequestKey}");
        Assert.Equal(entry.EventId, receipt!.EventId);
        using var mismatch = await Send(client, seed, entryRequest with { Reason = "changed" }); await Conflict(mismatch, "OPERATION_REQUEST_MISMATCH");
        using var stale = await Send(client, seed, entryRequest with { RequestKey = Guid.NewGuid() }); await Conflict(stale, "OPERATION_SNAPSHOT_CHANGED");
        var afterEntry = await Detail(client, seed); Assert.Equal("BERTHING", afterEntry.Visit.TaskCode);
        var berth = await Success(client, seed, Request(afterEntry, "BERTHING", At.AddHours(1)));
        var afterBerth = await Detail(client, seed); Assert.Equal("UNBERTHING", afterBerth.Visit.TaskCode);
        var resources = await client.GetFromJsonAsync<OperationResource[]>("/api/operations/resources");
        Assert.Equal(seed.Appointment.ToString(CultureInfo.InvariantCulture), Assert.Single(resources!, r => r.BerthId == seed.Berth.ToString(CultureInfo.InvariantCulture)).AppointmentId);
        var unberth = await Success(client, seed, Request(afterBerth, "UNBERTHING", At.AddHours(3)));
        foreach (var item in new[] { (entry, At.AddMinutes(1)), (berth, At.AddHours(1).AddMinutes(1)), (unberth, At.AddHours(3).AddMinutes(1)) })
        {
            var detail = await Detail(client, seed);
            var correction = Request(detail, "CORRECT_TIME", item.Item2) with { EventId = item.Item1.EventId, Reason = "核对船方作业记录" };
            await Success(client, seed, correction);
        }
        var completed = await Detail(client, seed);
        Assert.Equal("COMPLETED", completed.Visit.TaskCode); Assert.Equal("COMPLETED", completed.Visit.AppointmentStatusCode);
        Assert.Equal(3, completed.Events.Count); Assert.Equal(3, completed.Corrections.Count);
        Assert.All(completed.Corrections, c => Assert.Equal("实际操作测试", c.ActorName));
        Assert.Contains(completed.Timeline, i => i.Kind == "PLAN_CONFIRMED");
        Assert.Contains(completed.Timeline, i => i.Kind == "SUBMITTED");
        Assert.Contains(completed.Timeline, i => i.Kind == "REVIEWED");
        Assert.Equal(completed.Timeline.OrderBy(i => i.Time).Select(i => i.Key), completed.Timeline.Select(i => i.Key));
        await using var db = new SqlConnection(fixture.ConnectionString);
        Assert.Equal(actor, await db.ExecuteScalarAsync<long>("SELECT recorded_by FROM dbo.port_event WHERE event_id=@id", new { id = entry.EventId }));
        Assert.Equal(seed.Revision, await db.ExecuteScalarAsync<long>("SELECT executed_revision_id FROM dbo.berth_event_link WHERE event_id=@id", new { id = berth.EventId }));
    }

    [Theory]
    [InlineData("ADMIN")]
    [InlineData("DISPATCHER")]
    public async Task OtherRecordingRolesCanEnterWithoutAPlanAndEmptyRemark(string role)
    {
        var seed = await Seed(withPlan: false); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, _) = await Login(factory, role); using var owned = client;
        var detail = await Detail(client, seed); Assert.Equal("PORT_ENTER", detail.Visit.TaskCode);
        await Success(client, seed, Request(detail, "PORT_ENTER", At) with { Reason = null });
        Assert.Equal("NEEDS_PLAN", (await Detail(client, seed)).Visit.TaskCode);
    }

    [Fact]
    public async Task AnonymousReviewerCsrfAndForgedActorAreRejected()
    {
        var seed = await Seed(); using var anonymous = fixture.Factory.CreateClient();
        using var anon = await anonymous.GetAsync("/api/operations/visits"); Assert.Equal(HttpStatusCode.Unauthorized, anon.StatusCode);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (reader, reviewer) = await Login(factory, "REVIEWER"); using var readonlyClient = reader;
        var detail = await Detail(reader, seed);
        using var forbidden = await Send(reader, seed, Request(detail, "PORT_ENTER", At)); Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
        await using var db = new SqlConnection(fixture.ConnectionString);
        var denied = await Assert.ThrowsAsync<SqlException>(() => Command(db, seed, "PORT_ENTER", At, actor: reviewer)); Assert.Equal(52502, denied.Number);
        var (writer, _) = await Login(factory, "ADMIN"); using var owned = writer;
        using var noCsrf = await Send(writer, seed, Request(detail, "PORT_ENTER", At), false); Assert.Equal(HttpStatusCode.BadRequest, noCsrf.StatusCode);
        using var forged = await Send(writer, seed, new { requestKey = Guid.NewGuid(), expectedSnapshot = detail.Snapshot, action = "PORT_ENTER", eventTime = Iso(At), operatorId = reviewer });
        Assert.Equal(HttpStatusCode.BadRequest, forged.StatusCode);
    }

    [Fact]
    public async Task MinimalDatabaseIdentityCanReadAndWriteOnlyThroughControlledEntryPoints()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString); await db.OpenAsync();
        var snapshot = await Snapshot(db, seed);
        await db.ExecuteAsync("EXECUTE AS USER='portqueue_probe';");
        try
        {
            var list = await db.QuerySingleAsync<string>("EXEC dbo.usp_query_operations 'list',@keyword=@tag", new { tag = seed.Tag });
            Assert.Equal(1, JsonSerializer.Deserialize<OperationVisitPage>(list)!.TotalCount);
            var detail = await db.QuerySingleAsync<string>("EXEC dbo.usp_query_operations 'detail',@appointment_id=@id", new { id = seed.Appointment });
            Assert.Equal(snapshot, JsonSerializer.Deserialize<OperationVisitDetail>(detail)!.Snapshot);
            var result = await Command(db, seed, "PORT_ENTER", At, snapshot: snapshot); Assert.Equal("PORT_ENTER", result.EventTypeCode);
            foreach (var statement in new[] { "UPDATE dbo.port_event SET event_time=event_time;", "SELECT new_data_json FROM dbo.audit_log;",
                "EXEC dbo.usp_record_port_entry 1,'2025-01-01',1;", "EXEC dbo.usp_record_berth_event 1,'BERTHING','2025-01-01',1,1;",
                "EXEC dbo.usp_validate_operation_facts 1;" })
            { var error = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync(statement)); Assert.True(error.Number is 229 or 230); }
        }
        finally { await db.ExecuteAsync("REVERT;"); }
    }

    [Fact]
    public async Task SearchIsLiteralPaginatedAndTaskFilterIncludesCompleted()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await db.ExecuteAsync("UPDATE dbo.ship SET ship_name=@name WHERE ship_id=@id", new { name = seed.Tag + "%_[", id = seed.Ship });
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, _) = await Login(factory, "REVIEWER"); using var owned = client;
        var page = await client.GetFromJsonAsync<OperationVisitPage>("/api/operations/visits?keyword=" + Uri.EscapeDataString(seed.Tag + "%_[") + "&pageSize=1");
        Assert.Equal(1, page!.TotalCount); Assert.Single(page.Items); Assert.Equal(1, page.PageSize);
        var second = await client.GetFromJsonAsync<OperationVisitPage>("/api/operations/visits?keyword=" + seed.Tag + "&page=2&pageSize=1"); Assert.Empty(second!.Items); Assert.Equal(1, second.TotalCount);
        await Command(db, seed, "PORT_ENTER", At); await Command(db, seed, "BERTHING", At.AddHours(1)); await Command(db, seed, "UNBERTHING", At.AddHours(2));
        var completed = await client.GetFromJsonAsync<OperationVisitPage>("/api/operations/visits?task=COMPLETED&keyword=" + seed.Tag); Assert.Single(completed!.Items);
        var wrong = await client.GetFromJsonAsync<OperationVisitPage>("/api/operations/visits?task=PORT_ENTER&keyword=" + seed.Tag); Assert.Empty(wrong!.Items);
    }

    [Fact]
    public async Task ReadyTasksPrecedeOlderAnchorageAndStablePagesKeepEveryVisitIncludingHistory()
    {
        var anchorage = await Seed(); var completed = await Seed(); var closed = await Seed();
        var needsPlan = await Seed(withPlan: false); var enterFirst = await Seed(); var enterSecond = await Seed();
        var berth = await Seed(); var unberth = await Seed();
        SeedData[] seeds = [anchorage, completed, closed, needsPlan, enterFirst, enterSecond, berth, unberth];
        var keyword = "priority-" + Guid.NewGuid().ToString("N");
        await using var db = new SqlConnection(fixture.ConnectionString);
        foreach (var seed in seeds)
            await db.ExecuteAsync("UPDATE dbo.ship SET ship_name=@name WHERE ship_id=@id", new { name = keyword + seed.Appointment, id = seed.Ship });
        await db.ExecuteAsync("UPDATE dbo.arrival_appointment SET requested_arrival_at=DATEADD(day,-1,requested_arrival_at) WHERE appointment_id=@id", new { id = anchorage.Appointment });
        var anchor = await db.ExecuteScalarAsync<long>("SELECT TOP(1) anchorage_id FROM dbo.anchorage WHERE status_code='AVAILABLE'");
        await AnchorStay(db, closed, anchor, At.AddHours(-4), At.AddHours(-3));
        await db.ExecuteAsync("UPDATE dbo.arrival_appointment SET appointment_status_code='CANCELLED' WHERE appointment_id=@id", new { id = closed.Appointment });
        await db.ExecuteAsync("EXEC dbo.usp_record_anchorage_event @id,@anchor,'ANCHORAGE_ENTER',@time,@actor;",
            new { id = anchorage.Appointment, anchor, time = At.AddHours(-2).UtcDateTime, actor = anchorage.Actor });
        await Command(db, needsPlan, "PORT_ENTER", At);
        await Command(db, berth, "PORT_ENTER", At);
        await Command(db, unberth, "PORT_ENTER", At); await Command(db, unberth, "BERTHING", At.AddHours(1));
        await Command(db, completed, "PORT_ENTER", At); await Command(db, completed, "BERTHING", At.AddHours(1));
        await Command(db, completed, "UNBERTHING", At.AddHours(2));

        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, _) = await Login(factory, "REVIEWER"); using var owned = client;
        var expected = new[] { unberth, berth, enterFirst, enterSecond, needsPlan, anchorage, closed, completed }
            .Select(seed => seed.Appointment.ToString(CultureInfo.InvariantCulture)).ToArray();
        var all = await client.GetFromJsonAsync<OperationVisitPage>($"/api/operations/visits?keyword={keyword}&pageSize=100");
        Assert.Equal(8, all!.TotalCount); Assert.Equal(expected, all.Items.Select(item => item.AppointmentId));
        Assert.Equal("COMPLETED", all.Items[^1].TaskCode);
        var paged = new List<string>();
        for (var page = 1; page <= 4; page++)
        {
            var url = $"/api/operations/visits?keyword={keyword}&pageSize=2&page={page}";
            var result = (await client.GetFromJsonAsync<OperationVisitPage>(url))!;
            var repeated = (await client.GetFromJsonAsync<OperationVisitPage>(url))!;
            Assert.Equal(8, result.TotalCount); Assert.Equal(2, result.Items.Count);
            Assert.Equal(result.Items.Select(item => item.AppointmentId), repeated.Items.Select(item => item.AppointmentId));
            paged.AddRange(result.Items.Select(item => item.AppointmentId));
        }
        Assert.Equal(expected, paged); Assert.Equal(8, paged.Distinct().Count());
        var filtered = (await client.GetFromJsonAsync<OperationVisitPage>($"/api/operations/visits?keyword={keyword}&task=ANCHORAGE_LEAVE"))!;
        Assert.Equal(1, filtered.TotalCount); Assert.Equal(anchorage.Appointment.ToString(CultureInfo.InvariantCulture), Assert.Single(filtered.Items).AppointmentId);
    }

    [Fact]
    public async Task FutureBeforeApprovalAndBeforePortEntryLeaveNoPartialFacts()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await Rejected(db, seed, "PORT_ENTER", new DateTimeOffset(DateTime.UtcNow.Date.AddDays(2), TimeSpan.Zero), 52507);
        await Rejected(db, seed, "PORT_ENTER", At.AddDays(-3), 52507);
        Assert.Equal(0, await EventCount(db, seed));
        await Command(db, seed, "PORT_ENTER", At);
        await Rejected(db, seed, "BERTHING", At.AddMinutes(-1), 52035);
        Assert.Equal(1, await EventCount(db, seed));
    }

    [Fact]
    public async Task ClosedAndOpenOccupancyConflictAndBoundaryTouchIsAllowed()
    {
        var first = await Seed(); var second = await Seed(first.Berth); await using var db = new SqlConnection(fixture.ConnectionString);
        await Command(db, first, "PORT_ENTER", At); await Command(db, first, "BERTHING", At.AddHours(1));
        await Command(db, second, "PORT_ENTER", At);
        await Rejected(db, second, "BERTHING", At.AddHours(2), 52509);
        await Command(db, first, "UNBERTHING", At.AddHours(3));
        await Rejected(db, second, "BERTHING", At.AddHours(2), 52509);
        await Command(db, second, "BERTHING", At.AddHours(3));
        var leave = await Event(db, first, "UNBERTHING");
        await Rejected(db, first, "CORRECT_TIME", At.AddHours(4), 52509, leave);
        Assert.Equal(At.AddHours(3).UtcDateTime, await db.ExecuteScalarAsync<DateTime>("SELECT event_time FROM dbo.port_event WHERE event_id=@id", new { id = leave }));
    }

    [Fact]
    public async Task SameShipAdjacentVisitsCannotOverlap()
    {
        var first = await Seed(); var second = await Seed(ship: first.Ship); await using var db = new SqlConnection(fixture.ConnectionString);
        await Command(db, first, "PORT_ENTER", At); await Command(db, first, "BERTHING", At.AddHours(1));
        await Rejected(db, second, "PORT_ENTER", At.AddHours(2), 52510);
        await Command(db, first, "UNBERTHING", At.AddHours(3));
        await Rejected(db, second, "PORT_ENTER", At.AddHours(2), 52510);
        await Command(db, second, "PORT_ENTER", At.AddHours(3));
        await Rejected(db, first, "CORRECT_TIME", At.AddHours(4), 52510, await Event(db, first, "UNBERTHING"));
    }

    [Fact]
    public async Task SnapshotCoversReviewChangesWithoutAnyRevisionIdChange()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString); var snapshot = await Snapshot(db, seed);
        await db.ExecuteAsync("UPDATE dbo.arrival_appointment SET reviewed_at=DATEADD(second,1,reviewed_at) WHERE appointment_id=@id", new { id = seed.Appointment });
        var error = await Assert.ThrowsAsync<SqlException>(() => Command(db, seed, "PORT_ENTER", At, snapshot: snapshot)); Assert.Equal(52506, error.Number);
        Assert.Equal(0, await EventCount(db, seed));
    }

    [Fact]
    public async Task TwoConnectionsWithSameSnapshotCannotBothRegister()
    {
        var seed = await Seed(); await using var one = new SqlConnection(fixture.ConnectionString); await using var two = new SqlConnection(fixture.ConnectionString);
        var snapshot = await Snapshot(one, seed);
        async Task<int> Attempt(SqlConnection db)
        { try { await Command(db, seed, "PORT_ENTER", At, snapshot: snapshot); return 0; } catch (SqlException ex) { return ex.Number; } }
        var results = await Task.WhenAll(Attempt(one), Attempt(two)); Assert.Contains(0, results); Assert.Contains(52506, results); Assert.Equal(1, await EventCount(one, seed));
    }

    [Theory]
    [InlineData("disabled")]
    [InlineData("draft")]
    [InlineData("type")]
    public async Task BerthingRechecksChangedResourceCapabilities(string change)
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString); await Command(db, seed, "PORT_ENTER", At);
        await db.ExecuteAsync(change switch
        {
            "disabled" => "UPDATE dbo.berth SET status_code='DISABLED' WHERE berth_id=@id",
            "draft" => "UPDATE dbo.berth SET max_draft_m=2 WHERE berth_id=@id",
            _ => "UPDATE dbo.berth_ship_type SET relation_status='DISABLED' WHERE berth_id=@id"
        }, new { id = seed.Berth });
        await Rejected(db, seed, "BERTHING", At.AddHours(1), 52512);
    }

    [Fact]
    public async Task OriginalExecutionRevisionCannotBeReinterpretedByCorrectionOrRetrospectiveRegistration()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString); await Command(db, seed, "PORT_ENTER", At);
        await Command(db, seed, "BERTHING", At.AddHours(1));
        await db.ExecuteAsync("""
            UPDATE dbo.berth_plan_revision SET is_current=0 WHERE revision_id=@revision;
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,confirmed_by,confirmed_at,is_current)
            SELECT berth_plan_id,2,berth_id,planned_berthing_at,DATEADD(hour,1,planned_unberthing_at),N'执行后延期',revised_by,confirmed_by,@confirmed,1 FROM dbo.berth_plan_revision WHERE revision_id=@revision;
            """, new { revision = seed.Revision, confirmed = At.AddHours(2).UtcDateTime });
        await Rejected(db, seed, "CORRECT_TIME", At.AddMinutes(-61), 52507, await Event(db, seed, "BERTHING"));
        await Rejected(db, seed, "CORRECT_TIME", At.AddHours(2).AddMinutes(1), 52508, await Event(db, seed, "BERTHING"));
        await Command(db, seed, "CORRECT_TIME", At.AddHours(1).AddMinutes(1), eventId: await Event(db, seed, "BERTHING"));
        await Command(db, seed, "UNBERTHING", At.AddHours(4));
        Assert.Equal(seed.Revision, await db.ExecuteScalarAsync<long>("SELECT executed_revision_id FROM dbo.v_port_event WHERE appointment_id=@id AND event_type_code='UNBERTHING'", new { id = seed.Appointment }));
        var late = await Seed(); await Command(db, late, "PORT_ENTER", At);
        await db.ExecuteAsync("UPDATE dbo.berth_plan_revision SET confirmed_at=@time WHERE revision_id=@id", new { time = At.AddHours(2).UtcDateTime, id = late.Revision });
        await Rejected(db, late, "BERTHING", At.AddHours(1), 52036);
    }

    [Fact]
    public async Task AnchoragePathCorrectionsValidateWholeHistoricalCapacityAndChronology()
    {
        var first = await Seed(); var second = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        var anchor = await db.ExecuteScalarAsync<long>("""
            INSERT dbo.anchorage(port_id,anchorage_code,anchorage_name,anchorage_type_code,capacity_vessel_count,status_code)
            SELECT port_id,@tag,N'容量核对锚地','GENERAL',1,'AVAILABLE' FROM dbo.port WHERE port_code='SH-YS'; SELECT CONVERT(bigint,SCOPE_IDENTITY());
            """, new { tag = first.Tag });
        await AnchorStay(db, first, anchor, At.AddHours(-4), At.AddHours(-3));
        await AnchorStay(db, second, anchor, At.AddHours(-2), At.AddHours(-1));
        await Rejected(db, first, "CORRECT_TIME", At.AddMinutes(-30), 52511, await Event(db, first, "ANCHORAGE_LEAVE"));
        await Command(db, first, "CORRECT_TIME", At.AddHours(-4).AddMinutes(-1), eventId: await Event(db, first, "ANCHORAGE_ENTER"));
        await Command(db, first, "CORRECT_TIME", At.AddHours(-3).AddMinutes(1), eventId: await Event(db, first, "ANCHORAGE_LEAVE"));
        await Command(db, first, "PORT_ENTER", At);
        await Rejected(db, first, "CORRECT_TIME", At.AddMinutes(1), 52507, await Event(db, first, "ANCHORAGE_LEAVE"));
        await Command(db, first, "BERTHING", At.AddHours(1));
        await Command(db, first, "UNBERTHING", At.AddHours(3));
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, _) = await Login(factory, "REVIEWER"); using var owned = client;
        var detail = await Detail(client, first); Assert.Equal(5, detail.Events.Count); Assert.Equal(2, detail.Corrections.Count);
        Assert.Equal("COMPLETED", detail.Visit.TaskCode);
        Assert.Contains(detail.Timeline, t => t.Kind == "ANCHORAGE_ENTER"); Assert.Contains(detail.Timeline, t => t.Kind == "ANCHORAGE_LEAVE");
    }

    [Fact]
    public async Task AuditFailureRollsBackCorrectionAndRegistrationWithNoReceipt()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString); await Command(db, seed, "PORT_ENTER", At);
        var before = await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log");
        await db.ExecuteAsync("""
            CREATE OR ALTER TRIGGER dbo.tr_test_operations_failure ON dbo.audit_log AFTER INSERT AS
            IF EXISTS(SELECT 1 FROM inserted WHERE JSON_VALUE(new_data_json,'$.operation_key') IS NOT NULL) THROW 53998,'test operation audit failure',1;
            """);
        try
        {
            var key = Guid.NewGuid();
            var failed = await Assert.ThrowsAsync<SqlException>(() => Command(db, seed, "BERTHING", At.AddHours(1), key: key)); Assert.Equal(53998, failed.Number);
            Assert.Equal(1, await EventCount(db, seed));
            await Rejected(db, seed, "CORRECT_TIME", At.AddMinutes(1), 53998, await Event(db, seed, "PORT_ENTER"));
            Assert.Equal(before, await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log"));
            Assert.Null(await db.QuerySingleOrDefaultAsync<string>("EXEC dbo.usp_get_operation_receipt @key,@actor", new { key, actor = seed.Actor }));
            Assert.Equal(At.UtcDateTime, await db.ExecuteScalarAsync<DateTime>("SELECT event_time FROM dbo.v_port_event WHERE appointment_id=@id", new { id = seed.Appointment }));
        }
        finally { await db.ExecuteAsync("DROP TRIGGER dbo.tr_test_operations_failure;"); }
    }

    [Fact]
    public async Task ReceiptIsActorBoundReadOnlyAndMigrationPreservesFacts()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString); var key = Guid.NewGuid();
        var saved = await Command(db, seed, "PORT_ENTER", At, key: key);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (otherClient, other) = await Login(factory, "ADMIN"); using var owned = otherClient;
        Assert.Null(await db.QuerySingleOrDefaultAsync<string>("EXEC dbo.usp_get_operation_receipt @key,@actor", new { key, actor = other }));
        var audits = await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log");
        await fixture.ApplyScriptAsync("23_port_operations.sql"); await fixture.ApplyScriptAsync("23_port_operations.sql"); await fixture.ApplyScriptAsync("06_smoke_tests.sql");
        var receipt = await db.QuerySingleAsync<string>("EXEC dbo.usp_get_operation_receipt @key,@actor", new { key, actor = seed.Actor });
        Assert.Equal(saved.EventId, JsonSerializer.Deserialize<OperationReceipt>(receipt)!.EventId);
        Assert.Equal(audits, await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log"));
    }

    [Fact]
    public async Task CorrectedFactMayFollowOriginalRecordingTimeWithoutChangingCreationAudit()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        var recorded = await Command(db, seed, "PORT_ENTER", At);
        // Simulate a historical mistaken entry: creation time is evidence and must remain unchanged.
        var created = At.AddMinutes(1).UtcDateTime;
        await db.ExecuteAsync("UPDATE dbo.port_event SET created_at=@created WHERE event_id=@id", new { created, id = recorded.EventId });
        await Command(db, seed, "CORRECT_TIME", At.AddMinutes(2), eventId: long.Parse(recorded.EventId, CultureInfo.InvariantCulture));
        Assert.Equal(created, await db.ExecuteScalarAsync<DateTime>("SELECT created_at FROM dbo.port_event WHERE event_id=@id", new { id = recorded.EventId }));
        Assert.Equal(At.AddMinutes(2).UtcDateTime, await db.ExecuteScalarAsync<DateTime>("SELECT event_time FROM dbo.port_event WHERE event_id=@id", new { id = recorded.EventId }));
    }

    [Fact]
    public async Task CancelledAnchorageFactsRemainQueryableAndCorrectableButCannotEnterPort()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        var anchor = await db.ExecuteScalarAsync<long>("SELECT TOP(1) anchorage_id FROM dbo.anchorage WHERE status_code='AVAILABLE'");
        await AnchorStay(db, seed, anchor, At.AddHours(-4), At.AddHours(-3));
        await db.ExecuteAsync("""
            UPDATE dbo.arrival_appointment SET appointment_status_code='CANCELLED' WHERE appointment_id=@id;
            UPDATE dbo.berth_plan SET plan_status_code='CANCELLED' WHERE appointment_id=@id;
            """, new { id = seed.Appointment });
        var detailJson = await db.QuerySingleAsync<string>("EXEC dbo.usp_query_operations 'detail',@appointment_id=@id", new { id = seed.Appointment });
        var detail = JsonSerializer.Deserialize<OperationVisitDetail>(detailJson)!;
        Assert.Equal("CLOSED", detail.Visit.TaskCode); Assert.Equal(2, detail.Events.Count);
        await Command(db, seed, "CORRECT_TIME", At.AddHours(-4).AddMinutes(1), eventId: await Event(db, seed, "ANCHORAGE_ENTER"));
        await Rejected(db, seed, "PORT_ENTER", At, 52512);
    }

    [Theory]
    [InlineData("REJECTED", "审核驳回")]
    [InlineData("CANCELLED", "审核完成")]
    public async Task ReviewedHistoricalFactsNeverMislabelRejectedOrCancelledVisitAsApproved(string status, string label)
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        var anchor = await db.ExecuteScalarAsync<long>("SELECT TOP(1) anchorage_id FROM dbo.anchorage WHERE status_code='AVAILABLE'");
        await AnchorStay(db, seed, anchor, At.AddHours(-4), At.AddHours(-3));
        await db.ExecuteAsync("UPDATE dbo.arrival_appointment SET appointment_status_code=@status WHERE appointment_id=@id", new { status, id = seed.Appointment });
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, _) = await Login(factory, "REVIEWER"); using var owned = client;
        var detail = await Detail(client, seed);
        Assert.Equal("CLOSED", detail.Visit.TaskCode);
        Assert.Equal(label, Assert.Single(detail.Timeline, item => item.Key == "reviewed-" + seed.Appointment).Label);
    }

    [Fact]
    public async Task EachAnchorageStayRetainsItsOwnApprovalEpisodeAcrossReapproval()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        var anchor = await db.ExecuteScalarAsync<long>("SELECT TOP(1) anchorage_id FROM dbo.anchorage WHERE status_code='AVAILABLE'");
        await db.ExecuteAsync("UPDATE dbo.arrival_appointment SET reviewed_at=@at WHERE appointment_id=@id", new { at = At.UtcDateTime, id = seed.Appointment });
        await AnchorStay(db, seed, anchor, At.AddMinutes(10), At.AddMinutes(20));
        var first = await Event(db, seed, "ANCHORAGE_ENTER");
        await db.ExecuteAsync("""
            DECLARE @before nvarchar(max)=(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
            UPDATE dbo.arrival_appointment SET appointment_status_code='PENDING',submitted_at=@pending,reviewed_at=NULL,reviewed_by=NULL WHERE appointment_id=@id;
            INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id,operated_at)
            VALUES('arrival_appointment',CONVERT(varchar(100),@id),'UPDATE',@before,
                JSON_MODIFY((SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),'$.lifecycle_action','REAPPROVE'),@actor,@pending);
            SET @before=(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
            UPDATE dbo.arrival_appointment SET appointment_status_code='APPROVED',reviewed_at=@approved,reviewed_by=@actor WHERE appointment_id=@id;
            INSERT dbo.audit_log(table_name,record_id,operation_type,old_data_json,new_data_json,operator_id,operated_at)
            VALUES('arrival_appointment',CONVERT(varchar(100),@id),'UPDATE',@before,
                (SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),@actor,@approved);
            """, new { id = seed.Appointment, actor = seed.Actor, pending = At.AddHours(1).UtcDateTime, approved = At.AddHours(2).UtcDateTime });
        await AnchorStay(db, seed, anchor, At.AddHours(3), At.AddHours(4));
        var second = await db.ExecuteScalarAsync<long>("SELECT MAX(event_id) FROM dbo.v_port_event WHERE appointment_id=@id AND event_type_code='ANCHORAGE_ENTER'", new { id = seed.Appointment });
        await Rejected(db, seed, "CORRECT_TIME", At.AddMinutes(90), 52507, second);
        await Command(db, seed, "CORRECT_TIME", At.AddMinutes(15), eventId: first);
        await Command(db, seed, "CORRECT_TIME", At.AddMinutes(150), eventId: second);
        Assert.Equal(At.AddMinutes(15).UtcDateTime, await db.ExecuteScalarAsync<DateTime>("SELECT event_time FROM dbo.port_event WHERE event_id=@id", new { id = first }));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ReceiptWaitsForInFlightTransactionAndNeverWrites(bool commit)
    {
        var seed = await Seed(); await using var gate = new SqlConnection(fixture.ConnectionString); await gate.OpenAsync();
        var snapshot = await Snapshot(gate, seed); var key = Guid.NewGuid(); var before = await gate.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log");
        using var transaction = gate.BeginTransaction();
        await gate.QuerySingleAsync<string>("""
            EXEC dbo.usp_operate_port_event @id,@actor,@key,@snapshot,'PORT_ENTER',@time,N'核对';
            """, new { id = seed.Appointment, actor = seed.Actor, key, snapshot, time = At.UtcDateTime }, transaction);
        var written = await gate.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log", transaction: transaction);
        await using var reader = new SqlConnection(fixture.ConnectionString);
        var receipt = reader.QuerySingleOrDefaultAsync<string>("EXEC dbo.usp_get_operation_receipt @key,@actor", new { key, actor = seed.Actor });
        await Task.Delay(150); Assert.False(receipt.IsCompleted);
        if (commit) transaction.Commit(); else transaction.Rollback();
        Assert.Equal(commit, await receipt is not null);
        Assert.Equal(commit ? written : before, await gate.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log"));
    }

    private async Task<SeedData> Seed(long? berth = null, long? ship = null, bool withPlan = true)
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
            IF @ship IS NULL
            BEGIN
                DECLARE @company bigint=(SELECT TOP(1) company_id FROM dbo.shipping_company);
                INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,deadweight_t,shipping_company_id,status_code)
                VALUES(LEFT(@tag,7),LEFT(@tag,9),@tag,@type,180,25,10,30000,@company,'ACTIVE'); SET @ship=SCOPE_IDENTITY();
            END;
            INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,planned_departure_at,call_status_code) VALUES(@tag,@ship,@at,DATEADD(day,1,@at),'PLANNED');
            DECLARE @call bigint=SCOPE_IDENTITY();
            INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,estimated_operation_hours,
                declared_draft_m,priority_level,appointment_status_code,submitted_at,reviewed_by,reviewed_at)
            VALUES(@tag,@call,@at,DATEADD(day,1,@at),3,8,1,'APPROVED',DATEADD(day,-3,@at),@actor,DATEADD(day,-2,@at));
            DECLARE @ap bigint=SCOPE_IDENTITY(),@revision bigint=0;
            INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id,operated_at)
            VALUES('arrival_appointment',CONVERT(varchar(100),@ap),'INSERT',(SELECT * FROM dbo.arrival_appointment WHERE appointment_id=@ap FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),@actor,DATEADD(day,-2,@at));
            IF @withPlan=1
            BEGIN
                INSERT dbo.berth_plan(appointment_id,plan_status_code) VALUES(@ap,'CONFIRMED'); DECLARE @plan bigint=SCOPE_IDENTITY();
                INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,revised_at,confirmed_by,confirmed_at,is_current)
                VALUES(@plan,1,@berth,DATEADD(hour,1,@at),DATEADD(hour,3,@at),N'隔离历史事实测试',@actor,DATEADD(day,-1,@at),@actor,DATEADD(hour,-1,@at),1);
                SET @revision=SCOPE_IDENTITY();
            END;
            SELECT @ap Appointment,@berth Berth,@ship Ship,@revision Revision,@actor Actor,@tag Tag;
            """, new { tag = Guid.NewGuid().ToString("N")[..25], berth, ship, withPlan, at = At.UtcDateTime });
    }
    private static Task<int> AnchorStay(SqlConnection db, SeedData seed, long anchor, DateTimeOffset start, DateTimeOffset end) => db.ExecuteAsync("""
        EXEC dbo.usp_record_anchorage_event @ap,@anchor,'ANCHORAGE_ENTER',@start,@actor;
        DECLARE @stay bigint=(SELECT TOP(1) queue_entry_id FROM dbo.v_anchorage_queue WHERE appointment_id=@ap AND left_anchorage_at IS NULL);
        EXEC dbo.usp_record_anchorage_event @ap,@anchor,'ANCHORAGE_LEAVE',@finish,@actor,@queue_entry_id=@stay;
        """, new { ap = seed.Appointment, anchor, start = start.UtcDateTime, finish = end.UtcDateTime, actor = seed.Actor });
    private static Task<long> Event(SqlConnection db, SeedData seed, string type) => db.ExecuteScalarAsync<long>("SELECT event_id FROM dbo.v_port_event WHERE appointment_id=@id AND event_type_code=@type", new { id = seed.Appointment, type });
    private static Task<int> EventCount(SqlConnection db, SeedData seed) => db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.v_port_event WHERE appointment_id=@id", new { id = seed.Appointment });
    private static async Task<string> Snapshot(SqlConnection db, SeedData seed) => (await db.ExecuteScalarAsync<string>("DECLARE @s varchar(64); EXEC dbo.usp_operation_snapshot @id,@s OUTPUT; SELECT @s;", new { id = seed.Appointment }))!;
    private static async Task<OperationReceipt> Command(SqlConnection db, SeedData seed, string action, DateTimeOffset time,
        long? eventId = null, Guid? key = null, string? snapshot = null, long? actor = null)
    {
        snapshot ??= await Snapshot(db, seed);
        var json = await db.QuerySingleAsync<string>("""
            EXEC dbo.usp_operate_port_event @appointment_id=@id,@operator_id=@actor,@request_key=@key,@expected_snapshot=@snapshot,
                @action=@action,@event_time=@time,@reason=N'核对事实',@event_id=@eventId,@executed_revision_id=@revision;
            """, new { id = seed.Appointment, actor = actor ?? seed.Actor, key = key ?? Guid.NewGuid(), snapshot, action, time = time.UtcDateTime,
                eventId, revision = action is "BERTHING" or "UNBERTHING" ? seed.Revision : (long?)null });
        return JsonSerializer.Deserialize<OperationReceipt>(json)!;
    }
    private static async Task Rejected(SqlConnection db, SeedData seed, string action, DateTimeOffset time, int number, long? eventId = null)
    { var error = await Assert.ThrowsAsync<SqlException>(() => Command(db, seed, action, time, eventId)); Assert.Equal(number, error.Number); }
    private static PortOperationRequest Request(OperationVisitDetail detail, string action, DateTimeOffset time) =>
        new(Guid.NewGuid(), detail.Snapshot, action, Iso(time), "", ExecutedRevisionId: action == "BERTHING" ? detail.Visit.CurrentRevisionId : action == "UNBERTHING" ? detail.Visit.ExecutedRevisionId : null);
    private static string Iso(DateTimeOffset time) => time.ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd'T'HH:mm:sszzz", CultureInfo.InvariantCulture);
    private static async Task<OperationVisitDetail> Detail(HttpClient client, SeedData seed) => (await client.GetFromJsonAsync<OperationVisitDetail>($"/api/operations/visits/{seed.Appointment}"))!;
    private static async Task<OperationReceipt> Success(HttpClient client, SeedData seed, object body)
    { using var response = await Send(client, seed, body); Assert.True(response.StatusCode == HttpStatusCode.OK, await response.Content.ReadAsStringAsync()); return (await response.Content.ReadFromJsonAsync<OperationReceipt>())!; }
    private static async Task Conflict(HttpResponseMessage response, string code)
    { Assert.Equal(HttpStatusCode.Conflict, response.StatusCode); Assert.Contains(code, await response.Content.ReadAsStringAsync(), StringComparison.Ordinal); }
    private static async Task<HttpResponseMessage> Send(HttpClient client, SeedData seed, object body, bool csrf = true) =>
        await SendUrl(client, $"/api/operations/visits/{seed.Appointment}/commands", body, csrf);
    private static async Task<HttpResponseMessage> SendUrl(HttpClient client, string url, object body, bool csrf = true)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = JsonContent.Create(body) };
        if (csrf) request.Headers.Add("X-CSRF-TOKEN", (await client.GetFromJsonAsync<SessionResponse>("/api/session"))!.CsrfToken);
        return await client.SendAsync(request);
    }
    private static async Task<(HttpClient Client, long Actor)> Login(WebApplicationFactory<Program> factory, string role)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        using var scope = factory.Services.CreateScope(); var username = "operations." + Guid.NewGuid().ToString("N"); var password = Guid.NewGuid().ToString("N");
        var hash = Encoding.UTF8.GetBytes(scope.ServiceProvider.GetRequiredService<IPasswordHasher<Account>>().HashPassword(new Account(), password));
        var actor = await scope.ServiceProvider.GetRequiredService<IAccountStore>().ManageAsync("create", username, "实际操作测试", role, hash, CancellationToken.None);
        using var response = await SendUrl(client, "/api/session/login", new { username, password }); Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (client, actor);
    }
    private sealed record SeedData(long Appointment, long Berth, long Ship, long Revision, long Actor, string Tag);
}
