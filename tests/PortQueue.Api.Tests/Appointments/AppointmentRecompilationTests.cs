// 变更后的预约须重新获批，才能为取消的计划重新编排。
using System.Net;
using System.Net.Http.Json;
using Dapper;
using PortQueue.Api.Controllers;
using PortQueue.Application.Appointments;
using PortQueue.Application.Berths;

namespace PortQueue.Api.Tests.Appointments;

public sealed partial class AppointmentRegistrationTests
{
    [Fact]
    public async Task CancelledBerthPlanCanBeRecompiledOnlyAfterAmendmentApproval()
    {
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { });
        var (loggedIn, _) = await Login(factory, "ADMIN");
        using var client = loggedIn;
        var input = await Input();
        using var created = await Send(client, "/api/appointments", new CreateAppointmentRequest(Guid.NewGuid(), input, true));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var submitted = (await created.Content.ReadFromJsonAsync<RegistrationResult>())!;
        var appointment = $"/api/appointments/{submitted.AppointmentId}";
        var berthPath = $"/api/berths/visits/{submitted.AppointmentId}";
        using var approval = await Send(client, appointment + "/review", new { decision = "APPROVED", expectedVersion = submitted.EditVersion });
        Assert.Equal(HttpStatusCode.OK, approval.StatusCode);

        await using var db = await Connection();
        var berth = await db.ExecuteScalarAsync<string>("""
            SELECT TOP(1) CONVERT(varchar(20),b.berth_id) FROM dbo.berth b
            JOIN dbo.berth_ship_type t ON t.berth_id=b.berth_id
            JOIN dbo.ship s ON s.ship_id=@ship AND s.ship_type_item_id=t.ship_type_item_id
            WHERE b.status_code='AVAILABLE' AND t.relation_status='ENABLED'
                AND b.length_m>=s.length_m AND b.max_draft_m>=8 AND b.max_dwt>=s.deadweight_t
            ORDER BY b.berth_id;
            """, new { ship = input.ShipId });
        var draftBody = new BerthSaveRequest(Guid.NewGuid(), null, null, berth!, "2032-01-01T11:00:00Z",
            "2032-01-01T17:00:00Z", "初次排期");
        var originalDraft = await SaveBerth(client, berthPath + "/draft", draftBody);
        var original = await SaveBerth(client, berthPath + "/confirm", ConfirmBerth(originalDraft));
        var cancelled = await SaveBerth(client, berthPath + "/cancel",
            new BerthCancelRequest(Guid.NewGuid(), original.CurrentRevisionId, original.RevisionId, "取消原安排")
                { ExpectedPlanStatusCode = original.PlanStatusCode });
        var replacement = draftBody with
        {
            RequestKey = Guid.NewGuid(),
            ExpectedCurrentRevisionId = cancelled.CurrentRevisionId,
            ExpectedLatestRevisionId = cancelled.RevisionId,
            ExpectedPlanStatusCode = cancelled.PlanStatusCode
        };
        Assert.False((await client.GetFromJsonAsync<BerthVisitDetail>(berthPath))!.CanRecompile);
        using var ordinaryCancel = await Send(client, berthPath + "/draft", replacement);
        Assert.Equal(HttpStatusCode.Conflict, ordinaryCancel.StatusCode);

        var impact = (await client.GetFromJsonAsync<AppointmentLifecycleImpact>(appointment + "/lifecycle-impact"))!;
        using var amended = await Send(client, appointment + "/request-reapproval",
            new { impact.OperationVersion, requestKey = Guid.NewGuid(), reason = "货量调整", data = input with { CargoTeu = 145 } });
        Assert.True(amended.StatusCode == HttpStatusCode.OK, await amended.Content.ReadAsStringAsync());
        var awaitingApproval = (await amended.Content.ReadFromJsonAsync<RegistrationResult>())!;
        Assert.False((await client.GetFromJsonAsync<BerthVisitDetail>(berthPath))!.CanRecompile);
        using var pendingApproval = await Send(client, berthPath + "/draft", replacement);
        Assert.Equal(HttpStatusCode.Conflict, pendingApproval.StatusCode);

        using var reapproved = await Send(client, appointment + "/review", new { decision = "APPROVED", expectedVersion = awaitingApproval.EditVersion });
        Assert.Equal(HttpStatusCode.OK, reapproved.StatusCode);
        Assert.True((await client.GetFromJsonAsync<BerthVisitDetail>(berthPath))!.CanRecompile);
        var newDraft = await SaveBerth(client, berthPath + "/draft", replacement);
        Assert.Equal(original.BerthPlanId, newDraft.BerthPlanId);
        Assert.NotEqual(original.RevisionId, newDraft.RevisionId);
        var newPlan = await SaveBerth(client, berthPath + "/confirm", ConfirmBerth(newDraft));
        Assert.Equal(newDraft.RevisionId, newPlan.CurrentRevisionId);
        var detail = (await client.GetFromJsonAsync<BerthVisitDetail>(berthPath))!;
        Assert.Equal("CONFIRMED", detail.PlanStatusCode);
        Assert.Null(detail.CancelledAt);
        Assert.Equal(2, detail.Versions.Count);
        var history = Assert.Single(detail.Versions, revision => revision.RevisionId == original.RevisionId);
        Assert.False(history.IsCurrent);
        Assert.NotNull(history.ConfirmedAt);
    }

    private static BerthConfirmRequest ConfirmBerth(BerthOperationResult result) =>
        new(Guid.NewGuid(), result.CurrentRevisionId, result.RevisionId, result.RevisionId)
        { ExpectedPlanStatusCode = result.PlanStatusCode };

    private static async Task<BerthOperationResult> SaveBerth(HttpClient client, string path, object body)
    {
        using var response = await Send(client, path, body);
        Assert.True(response.StatusCode == HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<BerthOperationResult>())!;
    }
}
