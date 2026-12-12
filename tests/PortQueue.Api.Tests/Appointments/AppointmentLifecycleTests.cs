// 检查撤销、变更与重审对预约及关联资源的影响。
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Dapper;
using PortQueue.Api.Controllers;
using PortQueue.Application.Appointments;

namespace PortQueue.Api.Tests.Appointments;

public sealed partial class AppointmentRegistrationTests
{
    [Fact]
    public async Task CancelRequiresRoleAndCsrfAndReceiptIsReadOnly()
    {
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (loggedIn, actor) = await Login(factory);
        using var client = loggedIn;
        var created = await Created(client, await Input());
        var path = $"/api/appointments/{created.AppointmentId}";
        var impact = await client.GetFromJsonAsync<JsonElement>(path + "/lifecycle-impact");
        Assert.True(impact.GetProperty("canCancel").GetBoolean());
        var request = new { operationVersion = impact.GetProperty("operationVersion").GetString(), requestKey = Guid.NewGuid(), reason = "船期取消" };
        var receiptPath = path + $"/lifecycle-receipts/{request.requestKey}";

        using var missing = await client.GetAsync(receiptPath);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        using var withoutCsrf = await Send(client, path + "/cancel", request, csrf: false);
        Assert.Equal(HttpStatusCode.BadRequest, withoutCsrf.StatusCode);
        var (reviewLogin, _) = await Login(factory, "REVIEWER");
        using var reviewer = reviewLogin;
        using var forbidden = await Send(reviewer, path + "/cancel", request);
        Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);

        await using var db = await Connection();
        await db.ExecuteAsync("""
            CREATE TRIGGER dbo.trg_test_lifecycle_audit ON dbo.audit_log AFTER INSERT AS
            IF EXISTS(SELECT 1 FROM inserted WHERE JSON_VALUE(new_data_json,'$.lifecycle_key') IS NOT NULL)
                THROW 52888,'Injected lifecycle audit failure',1;
            """);
        try
        {
            using var failure = await Send(client, path + "/cancel", request);
            Assert.Equal(HttpStatusCode.InternalServerError, failure.StatusCode);
            var unchanged = await client.GetFromJsonAsync<JsonElement>(path + "/lifecycle-impact");
            Assert.Equal("DRAFT", unchanged.GetProperty("appointmentStatusCode").GetString());
            Assert.Equal(request.operationVersion, unchanged.GetProperty("operationVersion").GetString());
        }
        finally { await db.ExecuteAsync("DROP TRIGGER dbo.trg_test_lifecycle_audit;"); }

        using var cancelled = await Send(client, path + "/cancel", request);
        Assert.True(cancelled.StatusCode == HttpStatusCode.OK, await cancelled.Content.ReadAsStringAsync());
        var result = (await cancelled.Content.ReadFromJsonAsync<RegistrationResult>())!;
        Assert.Equal("CANCELLED", result.AppointmentStatusCode);
        Assert.False(result.Replayed);
        Assert.Equal(result with { Replayed = true }, await client.GetFromJsonAsync<RegistrationResult>(receiptPath));
        using var repeat = await Send(client, path + "/cancel", request);
        Assert.Equal(result with { Replayed = true }, await repeat.Content.ReadFromJsonAsync<RegistrationResult>());
        using var collision = await Send(client, path + "/cancel", request with { reason = "另一原因" });
        Assert.Equal(HttpStatusCode.Conflict, collision.StatusCode);
        var (otherLogin, _) = await Login(factory);
        using var other = otherLogin;
        using var otherReceipt = await other.GetAsync(receiptPath);
        Assert.Equal(HttpStatusCode.NotFound, otherReceipt.StatusCode);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("""
            SELECT COUNT(*) FROM dbo.audit_log WHERE table_name='arrival_appointment' AND record_id=@id
                AND JSON_VALUE(new_data_json,'$.lifecycle_key')=@requestKey
            """, new { id = created.AppointmentId, requestKey = request.requestKey.ToString() }));
        await db.ExecuteAsync("UPDATE dbo.user_account SET status_code='DISABLED' WHERE user_id=@actor", new { actor });
        using var disabled = await client.GetAsync(receiptPath);
        Assert.Equal(HttpStatusCode.Unauthorized, disabled.StatusCode);
    }

    [Fact]
    public async Task ApprovedAmendmentPreservesVisitAndReviewHistoryAndRejectsOldPreview()
    {
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (loggedIn, actor) = await Login(factory, "ADMIN");
        using var client = loggedIn;
        var input = await Input();
        using var created = await Send(client, "/api/appointments", new CreateAppointmentRequest(Guid.NewGuid(), input, true));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var pending = (await created.Content.ReadFromJsonAsync<RegistrationResult>())!;
        var path = $"/api/appointments/{pending.AppointmentId}";
        using var approval = await Send(client, path + "/review",
            new { decision = "APPROVED", reviewComment = "原审核意见", expectedVersion = pending.EditVersion });
        Assert.Equal(HttpStatusCode.OK, approval.StatusCode);
        var previous = (await client.GetFromJsonAsync<AppointmentDetail>(path))!;
        await using var db = await Connection();
        var impact = await client.GetFromJsonAsync<JsonElement>(path + "/lifecycle-impact");
        Assert.True(impact.GetProperty("canRequestReapproval").GetBoolean());
        var request = new { operationVersion = impact.GetProperty("operationVersion").GetString(), requestKey = Guid.NewGuid(), reason = "货量更正", data = input with { CargoTeu = 150 } };
        await db.ExecuteAsync("""
            DECLARE @berth bigint=(SELECT TOP(1) b.berth_id FROM dbo.berth b
                JOIN dbo.berth_ship_type t ON t.berth_id=b.berth_id
                JOIN dbo.ship s ON s.ship_id=@ship AND s.ship_type_item_id=t.ship_type_item_id
                WHERE b.status_code='AVAILABLE' AND t.relation_status='ENABLED'
                    AND b.length_m>=s.length_m AND b.max_draft_m>=8 AND b.max_dwt>=s.deadweight_t);
            EXEC dbo.usp_create_berth_plan_revision @id,@berth,'2032-01-01T03:00:00','2032-01-01T09:00:00',N'原排期',@actor;
            DECLARE @plan bigint=(SELECT berth_plan_id FROM dbo.berth_plan WHERE appointment_id=@id);
            DECLARE @revision bigint=(SELECT revision_id FROM dbo.berth_plan_revision WHERE berth_plan_id=@plan AND is_current=1);
            EXEC dbo.usp_confirm_berth_plan @plan,@revision,@actor;
            """, new { id = pending.AppointmentId, ship = input.ShipId, actor });
        using var stale = await Send(client, path + "/request-reapproval", request);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Contains("LIFECYCLE_VERSION_CHANGED", await stale.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        impact = await client.GetFromJsonAsync<JsonElement>(path + "/lifecycle-impact");
        Assert.Equal("CONFIRMED", impact.GetProperty("planStatusCode").GetString());
        using var amendment = await Send(client, path + "/request-reapproval",
            request with { operationVersion = impact.GetProperty("operationVersion").GetString() });
        Assert.True(amendment.StatusCode == HttpStatusCode.OK, await amendment.Content.ReadAsStringAsync());
        var revised = (await client.GetFromJsonAsync<AppointmentDetail>(path))!;
        Assert.Equal("PENDING", revised.AppointmentStatusCode);
        Assert.Equal(150, revised.CargoTeu);
        Assert.Null(revised.ReviewedAt);
        Assert.Equal((previous.AppointmentId, previous.AppointmentNo, previous.CallNo, previous.ShipId),
            (revised.AppointmentId, revised.AppointmentNo, revised.CallNo, revised.ShipId));
        var history = Assert.Single((await client.GetFromJsonAsync<JsonElement>(path + "/resubmissions")).EnumerateArray());
        Assert.Equal("APPROVED", history.GetProperty("previousStatusCode").GetString());
        Assert.Equal("货量更正", history.GetProperty("changeReason").GetString());
        Assert.Equal("原审核意见", history.GetProperty("reviewComment").GetString());
        Assert.True(revised.HasBerthPlan);
        var plan = await db.QuerySingleAsync<(string Status, int Versions, int PriorConfirmed, int CurrentConfirmed)>("""
            SELECT p.plan_status_code,COUNT(*),
                COUNT(CASE WHEN r.is_current=0 AND r.confirmed_at IS NOT NULL THEN 1 END),
                COUNT(CASE WHEN r.is_current=1 AND r.confirmed_at IS NOT NULL THEN 1 END)
            FROM dbo.berth_plan p JOIN dbo.berth_plan_revision r ON r.berth_plan_id=p.berth_plan_id
            WHERE p.appointment_id=@id GROUP BY p.plan_status_code;
            """, new { id = pending.AppointmentId });
        Assert.Equal(("DRAFT", 2, 1, 0), plan);
        using var oldReview = await Send(client, path + "/review",
            new { decision = "APPROVED", expectedVersion = pending.EditVersion });
        Assert.Equal(HttpStatusCode.Conflict, oldReview.StatusCode);
    }

    [Fact]
    public async Task ActualPortEntryBlocksLifecycleOperationsWithoutChangingFacts()
    {
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (loggedIn, actor) = await Login(factory, "ADMIN");
        using var client = loggedIn;
        var input = await Input();
        using var created = await Send(client, "/api/appointments", new CreateAppointmentRequest(Guid.NewGuid(), input, true));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var pending = (await created.Content.ReadFromJsonAsync<RegistrationResult>())!;
        var path = $"/api/appointments/{pending.AppointmentId}";
        using var approval = await Send(client, path + "/review", new { decision = "APPROVED", expectedVersion = pending.EditVersion });
        Assert.Equal(HttpStatusCode.OK, approval.StatusCode);
        await using var db = await Connection();
        await db.ExecuteAsync("""
            DECLARE @entered datetime2(0)=DATEADD(hour,-1,SYSUTCDATETIME());
            EXEC dbo.usp_record_port_entry @id,@entered,@actor;
            """, new { id = pending.AppointmentId, actor });
        var impact = (await client.GetFromJsonAsync<AppointmentLifecycleImpact>(path + "/lifecycle-impact"))!;
        Assert.True(impact.HasActualPortEntry);
        Assert.False(impact.CanCancel);
        Assert.False(impact.CanRequestReapproval);
        var request = new { impact.OperationVersion, requestKey = Guid.NewGuid(), reason = "船期变化" };
        using var cancelled = await Send(client, path + "/cancel", request);
        Assert.Equal(HttpStatusCode.Conflict, cancelled.StatusCode);
        using var amended = await Send(client, path + "/request-reapproval",
            new { impact.OperationVersion, requestKey = Guid.NewGuid(), request.reason, data = input with { CargoTeu = 150 } });
        Assert.Equal(HttpStatusCode.Conflict, amended.StatusCode);
        Assert.Equal(("APPROVED", "IN_PROGRESS", 1), await db.QuerySingleAsync<(string, string, int)>("""
            SELECT a.appointment_status_code,c.call_status_code,
                (SELECT COUNT(*) FROM dbo.v_port_event WHERE appointment_id=a.appointment_id AND event_type_code='PORT_ENTER')
            FROM dbo.arrival_appointment a JOIN dbo.port_call c ON c.port_call_id=a.port_call_id WHERE a.appointment_id=@id;
            """, new { id = pending.AppointmentId }));
    }
}
