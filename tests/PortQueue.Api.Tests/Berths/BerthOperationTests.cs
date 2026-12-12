// 用独立连接核对泊位办理，尤其是抢占同一窗口和首尾相接的不同结果。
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
using PortQueue.Application.Berths;

namespace PortQueue.Api.Tests.Berths;

[Trait("Category", "Database")]
public sealed class BerthOperationTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    private static readonly DateTimeOffset Start = new(2032, 5, 1, 8, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData("REVIEWER")]
    [InlineData("RECORDER")]
    public async Task OtherRolesCannotWriteOrLookUpRequestsAndDatabaseAlsoRejects(string role)
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, actor) = await Login(factory, role); using var loggedIn = client;
        using var response = await Send(client, Url(seed, "draft"), Save(seed));
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        using var lookup = await client.GetAsync($"/api/berths/requests/{Guid.NewGuid()}"); Assert.Equal(HttpStatusCode.Forbidden, lookup.StatusCode);
        await using var db = new SqlConnection(fixture.ConnectionString);
        var error = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync("""
            EXEC dbo.usp_operate_berth_plan 'SAVE_DRAFT',@ap,@key,NULL,NULL,@actor,@berth,@start,@finish,N'权限测试';
            """, new { ap = seed.Appointment, key = Guid.NewGuid(), actor, berth = seed.Berth, start = Start.UtcDateTime, finish = Start.AddHours(3).UtcDateTime }));
        Assert.Equal(52402, error.Number);
    }

    [Fact]
    public async Task AnonymousAndMissingCsrfCannotWrite()
    {
        var seed = await Seed(); using var anonymous = fixture.Factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        using var unauthorized = await Send(anonymous, Url(seed, "draft"), Save(seed), false); Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, _) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        using var csrf = await Send(client, Url(seed, "draft"), Save(seed), false); Assert.Equal(HttpStatusCode.BadRequest, csrf.StatusCode);
        Assert.Contains("INVALID_CSRF_TOKEN", await csrf.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task DraftIdempotenceNoopAndOwnerBoundLookupDoNotCreateVersions()
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, _) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        var body = Save(seed); var saved = await Success(client, Url(seed, "draft"), body);
        var replay = await Success(client, Url(seed, "draft"), body); Assert.Equal(saved.RevisionId, replay.RevisionId); Assert.True(replay.Replayed);
        var noop = await Success(client, Url(seed, "draft"), body with { RequestKey = Guid.NewGuid(), ExpectedCurrentRevisionId = saved.CurrentRevisionId, ExpectedLatestRevisionId = saved.RevisionId, ExpectedPlanStatusCode = saved.PlanStatusCode });
        Assert.True(noop.Unchanged); Assert.Equal(saved.RevisionId, noop.RevisionId);
        using var mismatch = await Send(client, Url(seed, "draft"), body with { Reason = "不同内容" }); await Error(mismatch, "BERTH_REQUEST_MISMATCH");
        var lookedUp = await client.GetFromJsonAsync<BerthOperationResult>($"/api/berths/requests/{body.RequestKey}"); Assert.Equal(saved.RevisionId, lookedUp!.RevisionId); Assert.True(lookedUp.Replayed);
        var (other, _) = await Login(factory, "ADMIN"); using var otherLogin = other;
        using var deniedLookup = await other.GetAsync($"/api/berths/requests/{body.RequestKey}"); Assert.Equal(HttpStatusCode.NotFound, deniedLookup.StatusCode);
        using var otherReplay = await Send(other, Url(seed, "draft"), body); await Error(otherReplay, "BERTH_REQUEST_MISMATCH");
        await using var db = new SqlConnection(fixture.ConnectionString);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.berth_plan_revision WHERE berth_plan_id=@id", new { id = saved.BerthPlanId }));
        Assert.Equal(2, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.audit_log WHERE record_id=@id AND table_name='berth_plan' AND JSON_VALUE(new_data_json,'$.request_key') IS NOT NULL", new { id = saved.BerthPlanId }));
    }

    [Fact]
    public async Task OldDraftSnapshotCannotOverwriteAndFailureLeavesNoAudit()
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, _) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        var first = await Success(client, Url(seed, "draft"), Save(seed));
        var changed = Save(seed, first) with { PlannedUnberthingAt = Iso(Start.AddHours(4)), Reason = "延长草稿" };
        var next = await Success(client, Url(seed, "draft"), changed); Assert.Equal(2, next.VersionNo);
        await using var db = new SqlConnection(fixture.ConnectionString); var audit = await CountAudit(db, next.BerthPlanId);
        using var stale = await Send(client, Url(seed, "draft"), changed with { RequestKey = Guid.NewGuid(), Reason = "旧窗口" }); await Error(stale, "BERTH_VERSION_CHANGED");
        Assert.Equal(audit, await CountAudit(db, next.BerthPlanId));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.berth_plan_revision WHERE berth_plan_id=@id AND is_current=1", new { id = next.BerthPlanId }));
    }

    [Theory]
    [InlineData("length")]
    [InlineData("draft")]
    [InlineData("dwt")]
    [InlineData("type")]
    [InlineData("disabled")]
    public async Task IncompatibleResourceCannotCreatePlanAndDoesNotLeaveRows(string kind)
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        var sql = kind switch
        {
            "length" => "UPDATE dbo.berth SET length_m=100 WHERE berth_id=@id",
            "draft" => "UPDATE dbo.berth SET max_draft_m=5 WHERE berth_id=@id",
            "dwt" => "UPDATE dbo.berth SET max_dwt=1000 WHERE berth_id=@id",
            "type" => "UPDATE dbo.berth_ship_type SET relation_status='DISABLED' WHERE berth_id=@id",
            _ => "UPDATE dbo.berth SET status_code='DISABLED' WHERE berth_id=@id"
        };
        await db.ExecuteAsync(sql, new { id = seed.Berth });
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, _) = await Login(factory, "ADMIN"); using var loggedIn = client;
        using var response = await Send(client, Url(seed, "draft"), Save(seed)); await Error(response, "BERTH_INCOMPATIBLE");
        Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.berth_plan WHERE appointment_id=@id", new { id = seed.Appointment }));
    }

    [Fact]
    public async Task TwoConnectionsConfirmingOverlapOnlyOneWinsAndAdjacentWindowIsAllowed()
    {
        var first = await Seed(); var second = await Seed(first.Berth); var adjacent = await Seed(first.Berth);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, _) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        var a = await Success(client, Url(first, "draft"), Save(first)); var b = await Success(client, Url(second, "draft"), Save(second));
        await using var gate = new SqlConnection(fixture.ConnectionString); await gate.OpenAsync();
        using var transaction = gate.BeginTransaction();
        await gate.ExecuteAsync("DECLARE @r int; EXEC @r=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=1000; IF @r<0 THROW 53999,'Test lock failed',1;", transaction: transaction);
        var one = Send(client, Url(first, "confirm"), Confirm(a)); var two = Send(client, Url(second, "confirm"), Confirm(b));
        await Task.Delay(150); Assert.False(one.IsCompleted); Assert.False(two.IsCompleted); transaction.Commit();
        var responses = await Task.WhenAll(one, two);
        Assert.Single(responses.Where(r => r.StatusCode == HttpStatusCode.OK));
        await Error(Assert.Single(responses.Where(r => r.StatusCode == HttpStatusCode.Conflict)), "BERTH_PLAN_CONFLICT");
        foreach (var response in responses) response.Dispose();
        var adjacentDraft = await Success(client, Url(adjacent, "draft"), Save(adjacent) with { PlannedBerthingAt = Iso(Start.AddHours(3)), PlannedUnberthingAt = Iso(Start.AddHours(5)) });
        var success = await Success(client, Url(adjacent, "confirm"), Confirm(adjacentDraft)); Assert.Equal("CONFIRMED", success.PlanStatusCode);
    }

    [Fact]
    public async Task CancellationPreviewedAsDraftCannotRevokeAnotherSessionsFirstConfirmation()
    {
        var seed = await Seed();
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, actor) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        var draft = await Success(client, Url(seed, "draft"), Save(seed));
        var cancel = new BerthCancelRequest(Guid.NewGuid(), draft.CurrentRevisionId, draft.RevisionId, "撤回草稿")
            { ExpectedPlanStatusCode = draft.PlanStatusCode };
        var confirm = Confirm(draft);
        await using var db = new SqlConnection(fixture.ConnectionString);
        await db.OpenAsync();
        using var transaction = db.BeginTransaction();
        var confirmation = await db.QuerySingleAsync<string>("""
            EXEC dbo.usp_operate_berth_plan 'CONFIRM',@ap,@key,@version,@version,@actor,
                @revision_id=@version,@expected_plan_status_code='DRAFT';
            """, new { ap = seed.Appointment, key = confirm.RequestKey, version = draft.RevisionId, actor }, transaction);
        Assert.Equal(draft.RevisionId, JsonSerializer.Deserialize<BerthOperationResult>(confirmation)!.CurrentRevisionId);
        var cancellation = Send(client, Url(seed, "cancel"), cancel);
        await Task.Delay(150); Assert.False(cancellation.IsCompleted);
        transaction.Commit();
        using var stale = await cancellation; await Error(stale, "BERTH_VERSION_CHANGED");
        using var missing = await Send(client, Url(seed, "cancel"), cancel with { ExpectedPlanStatusCode = null });
        await Error(missing, "BERTH_VERSION_CHANGED");
        Assert.Equal("CONFIRMED", await db.ExecuteScalarAsync<string>("SELECT plan_status_code FROM dbo.berth_plan WHERE berth_plan_id=@id", new { id = draft.BerthPlanId }));
        using var noReceipt = await client.GetAsync($"/api/berths/requests/{cancel.RequestKey}");
        Assert.Equal(HttpStatusCode.NotFound, noReceipt.StatusCode);
        Assert.True((await Success(client, Url(seed, "confirm"), confirm)).Replayed);
        using var mismatch = await Send(client, Url(seed, "confirm"), confirm with { ExpectedPlanStatusCode = "CONFIRMED" });
        await Error(mismatch, "BERTH_REQUEST_MISMATCH");
    }

    [Fact]
    public async Task AdjustmentKeepsOriginalUntilConfirmationAndStaleCandidateCannotReturn()
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, _) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        var initial = await Success(client, Url(seed, "draft"), Save(seed)); initial = await Success(client, Url(seed, "confirm"), Confirm(initial));
        var candidate = await Success(client, Url(seed, "adjustments"), Save(seed, initial) with { PlannedUnberthingAt = Iso(Start.AddHours(4)), Reason = "第一次调整" });
        Assert.Equal(initial.RevisionId, candidate.CurrentRevisionId);
        var latest = await Success(client, Url(seed, "adjustments"), Save(seed, candidate) with { PlannedUnberthingAt = Iso(Start.AddHours(5)), Reason = "最新调整" });
        using var stale = await Send(client, Url(seed, "confirm"), Confirm(latest) with { RevisionId = candidate.RevisionId }); await Error(stale, "BERTH_STATE_CHANGED");
        var confirmed = await Success(client, Url(seed, "confirm"), Confirm(latest)); Assert.Equal(latest.RevisionId, confirmed.CurrentRevisionId);
        var repeated = await Success(client, Url(seed, "confirm"), Confirm(confirmed)); Assert.True(repeated.Unchanged);
        await using var db = new SqlConnection(fixture.ConnectionString);
        Assert.Null(await db.ExecuteScalarAsync<DateTime?>("SELECT confirmed_at FROM dbo.berth_plan_revision WHERE revision_id=@id", new { id = candidate.RevisionId }));
    }

    [Fact]
    public async Task FailedAdjustmentConfirmationRetainsCurrentAndAuditThenCancellationReturnsQueueToWaiting()
    {
        var seed = await Seed(); var blocking = await Seed(seed.Berth);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, actor) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        await using var db = new SqlConnection(fixture.ConnectionString);
        await db.ExecuteAsync("""
            DECLARE @anch bigint=(SELECT TOP(1) anchorage_id FROM dbo.anchorage WHERE status_code='AVAILABLE');
            DECLARE @entered datetime2(0)=DATEADD(hour,-1,SYSUTCDATETIME());
            EXEC dbo.usp_record_anchorage_event @ap,@anch,'ANCHORAGE_ENTER',@entered,@actor;
            """, new { ap = seed.Appointment, actor });
        var initial = await Success(client, Url(seed, "draft"), Save(seed)); initial = await Success(client, Url(seed, "confirm"), Confirm(initial));
        var blocker = await Success(client, Url(blocking, "draft"), Save(blocking) with { PlannedBerthingAt = Iso(Start.AddHours(3)), PlannedUnberthingAt = Iso(Start.AddHours(6)) });
        await Success(client, Url(blocking, "confirm"), Confirm(blocker));
        var candidate = await Success(client, Url(seed, "adjustments"), Save(seed, initial) with { PlannedUnberthingAt = Iso(Start.AddHours(5)), Reason = "与后船冲突" });
        var audit = await CountAudit(db, initial.BerthPlanId);
        using var conflict = await Send(client, Url(seed, "confirm"), Confirm(candidate)); await Error(conflict, "BERTH_PLAN_CONFLICT");
        Assert.Equal(audit, await CountAudit(db, initial.BerthPlanId));
        Assert.Equal(initial.RevisionId, await db.ExecuteScalarAsync<string>("SELECT CONVERT(varchar(20),revision_id) FROM dbo.berth_plan_revision WHERE berth_plan_id=@id AND is_current=1", new { id = initial.BerthPlanId }));
        Assert.Equal("ASSIGNED", await db.ExecuteScalarAsync<string>("SELECT queue_status_code FROM dbo.anchorage_queue_entry WHERE appointment_id=@id", new { id = seed.Appointment }));
        var cancel = new BerthCancelRequest(Guid.NewGuid(), candidate.CurrentRevisionId, candidate.RevisionId, "船方取消作业") { ExpectedPlanStatusCode = candidate.PlanStatusCode };
        var cancelled = await Success(client, Url(seed, "cancel"), cancel); Assert.Equal("CANCELLED", cancelled.PlanStatusCode);
        Assert.True((await Success(client, Url(seed, "cancel"), cancel)).Replayed);
        Assert.Equal("WAITING", await db.ExecuteScalarAsync<string>("SELECT queue_status_code FROM dbo.anchorage_queue_entry WHERE appointment_id=@id", new { id = seed.Appointment }));
        Assert.Equal(2, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.berth_plan_revision WHERE berth_plan_id=@id", new { id = initial.BerthPlanId }));
        Assert.Equal("船方取消作业", await db.ExecuteScalarAsync<string>("SELECT cancel_reason FROM dbo.berth_plan WHERE berth_plan_id=@id AND cancelled_at IS NOT NULL", new { id = initial.BerthPlanId }));
        var detail = (await client.GetFromJsonAsync<BerthVisitDetail>($"/api/berths/visits/{seed.Appointment}"))!;
        Assert.NotNull(detail.CancelledAt); Assert.Equal("船方取消作业", detail.CancelReason);
    }

    [Fact]
    public async Task OpenOccupancyBlocksImmediateButNotFuturePlansAndKeepsExecutedBaseline()
    {
        var seed = await Seed(); var other = await Seed(seed.Berth);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, actor) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        var before = DateTimeOffset.UtcNow.AddHours(-5); before = DateTimeOffset.Parse(Iso(before), CultureInfo.InvariantCulture);
        var draft = await Success(client, Url(seed, "draft"), Save(seed) with { PlannedBerthingAt = Iso(before), PlannedUnberthingAt = Iso(before.AddHours(1)) });
        var original = await Success(client, Url(seed, "confirm"), Confirm(draft));
        await using var db = new SqlConnection(fixture.ConnectionString);
        // 合成旧事实只用于隔离库；靠泊仍通过实际事件过程写入并绑定原确认版本。
        await db.ExecuteAsync("""
            UPDATE dbo.berth_plan_revision SET confirmed_at=@confirmed WHERE revision_id=@revision;
            EXEC dbo.usp_record_port_entry @ap,@entry,@actor;
            EXEC dbo.usp_record_berth_event @ap,'BERTHING',@berthing,@revision,@actor;
            """, new { ap = seed.Appointment, revision = original.RevisionId, actor, confirmed = before.AddHours(-2).UtcDateTime, entry = before.AddHours(-1).UtcDateTime, berthing = before.UtcDateTime });
        var now = DateTimeOffset.UtcNow;
        var immediate = await Success(client, Url(other, "draft"), Save(other) with { PlannedBerthingAt = Iso(now.AddMinutes(-1)), PlannedUnberthingAt = Iso(now.AddHours(1)) });
        using var occupied = await Send(client, Url(other, "confirm"), Confirm(immediate)); await Error(occupied, "BERTH_ACTUAL_OCCUPIED");
        var future = await Success(client, Url(other, "draft"), Save(other, immediate) with { PlannedBerthingAt = Iso(now.AddDays(2)), PlannedUnberthingAt = Iso(now.AddDays(2).AddHours(2)) });
        var next = await Success(client, Url(other, "confirm"), Confirm(future));
        Assert.Equal("CONFIRMED", next.PlanStatusCode);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.v_port_event WHERE appointment_id=@ap AND event_type_code='BERTHING'", new { ap=seed.Appointment }));
        original = original with { PlanStatusCode = "EXECUTING" };
        using var cancel = await Send(client, Url(seed, "cancel"), new BerthCancelRequest(Guid.NewGuid(), original.RevisionId, original.RevisionId, "不可取消实际记录") { ExpectedPlanStatusCode = original.PlanStatusCode }); await Error(cancel, "BERTH_CANCEL_FORBIDDEN");
        using var move = await Send(client, Url(seed, "adjustments"), Save(seed, original)); await Error(move, "BERTH_EXECUTION_RESTRICTED");
        var delay = await Success(client, Url(seed, "adjustments"), Save(seed, original) with { PlannedBerthingAt = Iso(before), PlannedUnberthingAt = Iso(DateTimeOffset.UtcNow.AddHours(3)), Reason = "执行中延期" });
        var confirmed = await Success(client, Url(seed, "confirm"), Confirm(delay)); Assert.Equal("EXECUTING", confirmed.PlanStatusCode);
        Assert.Equal(original.RevisionId, await db.ExecuteScalarAsync<string>("SELECT CONVERT(varchar(20),executed_revision_id) FROM dbo.v_port_event WHERE appointment_id=@ap AND event_type_code='BERTHING'", new { ap = seed.Appointment }));
        Assert.NotEqual(original.RevisionId, confirmed.CurrentRevisionId);
    }

    [Fact]
    public async Task MinimumPermissionCanUseNewEntryAndCannotUseLegacyBypass()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString); await db.OpenAsync();
        var actor = await db.ExecuteScalarAsync<long>("SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher'");
        var json = await db.QuerySingleAsync<string>("""
            EXECUTE AS USER='portqueue_probe';
            EXEC dbo.usp_operate_berth_plan 'SAVE_DRAFT',@ap,@key,NULL,NULL,@actor,@berth,@start,@finish,N'最小权限草稿';
            REVERT;
            """, new { ap = seed.Appointment, key = Guid.NewGuid(), actor, berth = seed.Berth, start = Start.UtcDateTime, finish = Start.AddHours(3).UtcDateTime });
        Assert.Equal("DRAFT", JsonSerializer.Deserialize<BerthOperationResult>(json)!.PlanStatusCode);
        var failure = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync("""
            EXECUTE AS USER='portqueue_probe';
            BEGIN TRY EXEC dbo.usp_create_berth_plan_revision @ap,@berth,@start,@finish,N'禁止旁路',@actor; REVERT; END TRY
            BEGIN CATCH REVERT; THROW; END CATCH;
            """, new { ap = seed.Appointment, actor, berth = seed.Berth, start = Start.UtcDateTime, finish = Start.AddHours(3).UtcDateTime }));
        Assert.Equal(229, failure.Number);
    }

    [Fact]
    public async Task ConfirmationRechecksResourceChangedAfterDraftAndRollbackKeepsDraft()
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, _) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        var draft = await Success(client, Url(seed, "draft"), Save(seed)); await using var db = new SqlConnection(fixture.ConnectionString);
        await db.ExecuteAsync("UPDATE dbo.berth SET status_code='MAINTENANCE' WHERE berth_id=@id", new { id = seed.Berth });
        using var response = await Send(client, Url(seed, "confirm"), Confirm(draft)); await Error(response, "BERTH_INCOMPATIBLE");
        Assert.Null(await db.ExecuteScalarAsync<DateTime?>("SELECT confirmed_at FROM dbo.berth_plan_revision WHERE revision_id=@id", new { id = draft.RevisionId }));
        Assert.Equal("DRAFT", await db.ExecuteScalarAsync<string>("SELECT plan_status_code FROM dbo.berth_plan WHERE berth_plan_id=@id", new { id = draft.BerthPlanId }));
    }

    [Fact]
    public async Task FailureInFinalAuditRollsBackPlanRevisionAndAllAuditRows()
    {
        var seed = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString); await db.OpenAsync();
        var actor = await db.ExecuteScalarAsync<long>("SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher'");
        var key = Guid.NewGuid();
        // 只在本测试独立库注入事务尾部失败，证明没有提前返回成功及半完成记录。
        await db.ExecuteAsync("""
            CREATE OR ALTER TRIGGER dbo.tr_test_berth_receipt_failure ON dbo.audit_log AFTER INSERT AS
            BEGIN
                IF EXISTS(SELECT 1 FROM inserted WHERE JSON_VALUE(new_data_json,'$.operation_action')='SAVE_DRAFT')
                    THROW 53998,'Injected receipt failure.',1;
            END;
            """);
        var audits = await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log");
        try
        {
            var failure = await Assert.ThrowsAsync<SqlException>(() => db.QuerySingleAsync<string>("""
                EXEC dbo.usp_operate_berth_plan 'SAVE_DRAFT',@ap,@key,NULL,NULL,@actor,@berth,@start,@finish,N'事务尾部失败';
                """, new { ap = seed.Appointment, key, actor, berth = seed.Berth, start = Start.UtcDateTime, finish = Start.AddHours(3).UtcDateTime }));
            Assert.Equal(53998, failure.Number);
            Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.berth_plan WHERE appointment_id=@id", new { id = seed.Appointment }));
            Assert.Equal(audits, await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log"));
            Assert.Null(await db.QuerySingleOrDefaultAsync<string>("EXEC dbo.usp_get_berth_request @key,@actor", new { key, actor }));
        }
        finally { await db.ExecuteAsync("DROP TRIGGER dbo.tr_test_berth_receipt_failure;"); }
    }

    [Fact]
    public async Task CancelledVisitCannotCreateDraftAndBodyCannotForgeOperator()
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, actor) = await Login(factory, "ADMIN"); using var loggedIn = client;
        using var forged = await Send(client, Url(seed, "draft"), new { requestKey = Guid.NewGuid(), expectedCurrentRevisionId = (string?)null,
            expectedLatestRevisionId = (string?)null, berthId = seed.Berth.ToString(CultureInfo.InvariantCulture), plannedBerthingAt = Iso(Start),
            plannedUnberthingAt = Iso(Start.AddHours(3)), reason = "伪造操作者", operatorId = actor.ToString(CultureInfo.InvariantCulture) });
        Assert.Equal(HttpStatusCode.BadRequest, forged.StatusCode);
        await using var db = new SqlConnection(fixture.ConnectionString);
        await db.ExecuteAsync("UPDATE dbo.port_call SET call_status_code='CANCELLED' WHERE port_call_id=(SELECT port_call_id FROM dbo.arrival_appointment WHERE appointment_id=@id)", new { id = seed.Appointment });
        using var cancelled = await Send(client, Url(seed, "draft"), Save(seed)); await Error(cancelled, "BERTH_VISIT_UNAVAILABLE");
    }

    [Fact]
    public async Task MigrationIsRepeatableWithoutChangingSavedBusinessOrRequests()
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, _) = await Login(factory, "ADMIN"); using var loggedIn = client;
        var request = Save(seed); var original = await Success(client, Url(seed, "draft"), request);
        await using var db = new SqlConnection(fixture.ConnectionString); var audits = await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log");
        await fixture.ApplyScriptAsync("19_berth_operations.sql"); await fixture.ApplyScriptAsync("19_berth_operations.sql");
        Assert.Equal(audits, await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log"));
        var replay = await Success(client, Url(seed, "draft"), request); Assert.Equal(original.RevisionId, replay.RevisionId); Assert.True(replay.Replayed);
        Assert.Equal(21, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped=0"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task RequestLookupWaitsForInFlightWriteAndDoesNotWrite(bool commit)
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (client, actor) = await Login(factory, "DISPATCHER"); using var loggedIn = client;
        var key = Guid.NewGuid(); await using var gate = new SqlConnection(fixture.ConnectionString); await gate.OpenAsync();
        var before = await gate.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log");
        using var transaction = gate.BeginTransaction();
        // 外层事务模拟原写入已完成业务处理但仍未提交，核对不得提前用404断言失败。
        var savedJson = await gate.QuerySingleAsync<string>("""
            EXEC dbo.usp_operate_berth_plan 'SAVE_DRAFT',@ap,@key,NULL,NULL,@actor,@berth,@start,@finish,N'等待事务核对';
            """, new { ap = seed.Appointment, key, actor, berth = seed.Berth, start = Start.UtcDateTime, finish = Start.AddHours(3).UtcDateTime }, transaction);
        var saved = JsonSerializer.Deserialize<BerthOperationResult>(savedJson)!;
        var afterWrite = await gate.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log", transaction: transaction);
        var lookup = client.GetAsync($"/api/berths/requests/{key}");
        await Task.Delay(200); Assert.False(lookup.IsCompleted);
        if (commit) transaction.Commit(); else transaction.Rollback();
        using var response = await lookup;
        Assert.Equal(commit ? HttpStatusCode.OK : HttpStatusCode.NotFound, response.StatusCode);
        if (commit)
        {
            var read = (await response.Content.ReadFromJsonAsync<BerthOperationResult>())!;
            Assert.Equal(saved.RevisionId, read.RevisionId); Assert.True(read.Replayed);
        }
        Assert.Equal(commit ? afterWrite : before, await gate.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log"));
        Assert.Equal(commit ? 1 : 0, await gate.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.berth_plan WHERE appointment_id=@id", new { id = seed.Appointment }));
    }

    [Theory]
    [InlineData("missing-zone")]
    [InlineData("fraction")]
    [InlineData("blank-reason")]
    [InlineData("empty-key")]
    [InlineData("overflow-version")]
    public async Task InvalidInputIsRejectedBeforeSql(string kind)
    {
        var seed = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); var (client, _) = await Login(factory, "ADMIN"); using var loggedIn = client;
        var body = Save(seed); body = kind switch
        {
            "missing-zone" => body with { PlannedBerthingAt = "2032-05-01T08:00:00" },
            "fraction" => body with { PlannedBerthingAt = "2032-05-01T08:00:00.123Z" },
            "blank-reason" => body with { Reason = "　\t " },
            "empty-key" => body with { RequestKey = Guid.Empty },
            _ => body with { ExpectedCurrentRevisionId = "9223372036854775808" }
        };
        using var response = await Send(client, Url(seed, "draft"), body); Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    private static string Url(SeedData seed, string operation) => $"/api/berths/visits/{seed.Appointment}/{operation}";
    private static string Iso(DateTimeOffset time) => time.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
    private static BerthSaveRequest Save(SeedData seed, BerthOperationResult? version = null) => new(Guid.NewGuid(), version?.CurrentRevisionId, version?.RevisionId,
        seed.Berth.ToString(CultureInfo.InvariantCulture), Iso(Start), Iso(Start.AddHours(3)), "调度编制") { ExpectedPlanStatusCode = version?.PlanStatusCode };
    private static BerthConfirmRequest Confirm(BerthOperationResult version) => new(Guid.NewGuid(), version.CurrentRevisionId, version.RevisionId, version.RevisionId) { ExpectedPlanStatusCode = version.PlanStatusCode };
    private static async Task<long> CountAudit(SqlConnection db, string plan) => await db.ExecuteScalarAsync<long>("SELECT COUNT_BIG(*) FROM dbo.audit_log WHERE table_name='berth_plan' AND record_id=@plan", new { plan });
    private static async Task Error(HttpResponseMessage response, string code)
    {
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Contains(code, await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }
    private static async Task<BerthOperationResult> Success(HttpClient client, string url, object body)
    {
        using var response = await Send(client, url, body);
        Assert.True(response.StatusCode == HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<BerthOperationResult>())!;
    }
    private static async Task<HttpResponseMessage> Send(HttpClient client, string url, object body, bool csrf = true)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = JsonContent.Create(body) };
        if (csrf) request.Headers.Add("X-CSRF-TOKEN", (await client.GetFromJsonAsync<SessionResponse>("/api/session"))!.CsrfToken);
        return await client.SendAsync(request);
    }
    private static async Task<(HttpClient Client, long Actor)> Login(WebApplicationFactory<Program> factory, string role)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        using var scope = factory.Services.CreateScope(); var username = "berth." + Guid.NewGuid().ToString("N"); var password = Guid.NewGuid().ToString("N");
        var hash = Encoding.UTF8.GetBytes(scope.ServiceProvider.GetRequiredService<IPasswordHasher<Account>>().HashPassword(new Account(), password));
        var actor = await scope.ServiceProvider.GetRequiredService<IAccountStore>().ManageAsync("create", username, "泊位操作测试", role, hash, CancellationToken.None);
        using var response = await Send(client, "/api/session/login", new { username, password }); Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (client, actor);
    }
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
                SET @berth=SCOPE_IDENTITY();
                INSERT dbo.berth_ship_type(berth_id,ship_type_item_id,relation_status) VALUES(@berth,@type,'ENABLED');
            END;
            DECLARE @company bigint=(SELECT TOP(1) company_id FROM dbo.shipping_company);
            INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,deadweight_t,shipping_company_id,status_code)
            VALUES(LEFT(@tag,7),LEFT(@tag,9),@tag,@type,180,25,10,30000,@company,'ACTIVE');
            DECLARE @ship bigint=SCOPE_IDENTITY();
            INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,planned_departure_at,call_status_code)
            VALUES(@tag,@ship,'2032-05-01','2032-05-03','PLANNED');
            DECLARE @call bigint=SCOPE_IDENTITY();
            INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,estimated_operation_hours,
                declared_draft_m,priority_level,appointment_status_code,submitted_at,reviewed_by,reviewed_at)
            VALUES(@tag,@call,'2032-05-01','2032-05-03',3,8,1,'APPROVED',DATEADD(day,-3,SYSUTCDATETIME()),@actor,DATEADD(day,-2,SYSUTCDATETIME()));
            SELECT CONVERT(bigint,SCOPE_IDENTITY()) AS Appointment,@berth AS Berth,@ship AS Ship;
            """, new { tag = Guid.NewGuid().ToString("N")[..25], berth });
    }
    private sealed record SeedData(long Appointment, long Berth, long Ship);
}
