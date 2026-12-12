// 验证泊位演示数据的版本关系和重复装载行为。
using System.Globalization;
using Dapper;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Data.SqlClient;
using PortQueue.Api.Tests.Appointments;
using PortQueue.Application.Berths;

namespace PortQueue.Api.Tests.Berths;

[Trait("Category", "Database")]
public sealed class BerthScenarioTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    private static readonly string[] BerthNames = ["集装箱1号泊位", "集装箱2号泊位", "综合泊位"];
    private static readonly string[] PlanStatuses = ["COMPLETED", "CONFIRMED", "DRAFT", "EXECUTING"];

    [Fact]
    public async Task SeedsFourCoherentBerthScenariosAndPreservesLaterEdits()
    {
        await fixture.ApplyScriptAsync("13_seed_port_scenarios.sql");
        await fixture.ApplyScriptAsync("15_yangshan_reference.sql");
        await fixture.ApplyScriptAsync("20_business_numbers.sql");
        await using var db = new SqlConnection(fixture.ConnectionString);
        const string audits = """
            SELECT CONCAT(audit_id,':',old_data_json,':',new_data_json) FROM dbo.audit_log ORDER BY audit_id
            """;
        var previous = (await db.QueryAsync<string>(audits)).ToArray();
        const string script = "21_berth_scenarios.sql";
        await fixture.ApplyScriptAsync(script);
        Assert.Equal(previous, (await db.QueryAsync<string>(audits)).Take(previous.Length));
        Assert.Equal(BerthNames,
            await db.QueryAsync<string>("""
                SELECT berth_name FROM dbo.berth WHERE berth_code IN ('B-01','PQ-C01','PQ-DEMO-B') ORDER BY berth_code
                """));
        var facts = (await db.QueryAsync<Scenario>("""
            SELECT a.appointment_id AS AppointmentId,a.submitted_at AS Submitted,a.reviewed_at AS Reviewed,
                p.plan_status_code AS PlanStatus,r.revised_at AS Revised,r.confirmed_at AS Confirmed,
                r.revision_id AS RevisionId,events.Entered,events.Berthed,events.Unberthed,
                events.ExecutedRevision,r.planned_berthing_at AS PlannedStart,r.berth_id AS BerthId,
                candidate.berth_id AS CandidateBerth,candidate.revised_at AS CandidateRevised,
                candidate.planned_berthing_at AS CandidateStart
            FROM dbo.audit_log source
            JOIN dbo.arrival_appointment a ON a.appointment_id=TRY_CONVERT(bigint,source.record_id)
            JOIN dbo.berth_plan p ON p.appointment_id=a.appointment_id
            JOIN dbo.berth_plan_revision r ON r.berth_plan_id=p.berth_plan_id AND r.is_current=1
            OUTER APPLY (
                SELECT TOP(1) c.* FROM dbo.berth_plan_revision c WHERE c.berth_plan_id=p.berth_plan_id
                    AND c.is_current=0 AND c.confirmed_at IS NULL AND c.version_no>r.version_no ORDER BY c.version_no DESC
            ) candidate
            OUTER APPLY (
                SELECT MAX(CASE WHEN e.event_type_code='PORT_ENTER' THEN e.event_time END) AS Entered,
                    MAX(CASE WHEN e.event_type_code='BERTHING' THEN e.event_time END) AS Berthed,
                    MAX(CASE WHEN e.event_type_code='UNBERTHING' THEN e.event_time END) AS Unberthed,
                    MAX(e.executed_revision_id) AS ExecutedRevision
                FROM dbo.v_port_event e WHERE e.appointment_id=a.appointment_id
            ) events
            WHERE source.table_name='arrival_appointment' AND source.operation_type='INSERT'
                AND JSON_VALUE(source.new_data_json,'$.seed_source')='stage5-berth-scenarios-v1'
            ORDER BY p.plan_status_code
            """)).ToArray();
        Assert.Equal(PlanStatuses, facts.Select(x => x.PlanStatus));
        Assert.All(facts, x => Assert.True(x.Submitted < x.Reviewed && x.Reviewed < x.Revised));
        Assert.True(facts[1].Confirmed < facts[1].PlannedStart);
        Assert.True(facts[1].CandidateRevised < facts[1].CandidateStart);
        Assert.True(facts[2].Revised < facts[2].PlannedStart);
        Assert.Equal(facts[1].BerthId, facts[1].CandidateBerth);
        Assert.NotNull(facts[3].CandidateBerth);
        Assert.NotEqual(facts[3].BerthId, facts[3].CandidateBerth);
        Assert.NotEqual(facts[3].PlannedStart, facts[3].CandidateStart);
        Assert.True(facts[3].Confirmed < facts[3].CandidateRevised && facts[3].CandidateRevised < facts[3].Entered);
        Assert.Null(facts[2].Confirmed);
        Assert.Null(facts[3].Unberthed);
        foreach (var scenario in new[] { facts[0], facts[3] })
        {
            Assert.True(scenario.Revised < scenario.Confirmed && scenario.Confirmed < scenario.Entered);
            Assert.True(scenario.Entered < scenario.Berthed && scenario.Berthed <= DateTime.UtcNow);
            Assert.Equal(scenario.RevisionId, scenario.ExecutedRevision);
        }
        Assert.True(facts[0].Berthed < facts[0].Unberthed && facts[0].Unberthed <= DateTime.UtcNow);

        using var scope = fixture.Factory.Services.CreateScope();
        var queries = scope.ServiceProvider.GetRequiredService<IBerthQueries>();
        var from = new DateTimeOffset(facts.Min(x => x.PlannedStart).AddHours(-1), TimeSpan.Zero);
        var schedule = await queries.GetScheduleAsync(from, from.AddDays(1), CancellationToken.None);
        Assert.NotNull(schedule);
        var seededIds = facts.Select(x => x.AppointmentId.ToString(CultureInfo.InvariantCulture)).ToArray();
        var revisions = schedule.Revisions.Where(x => seededIds.Contains(x.AppointmentId)).ToArray();
        Assert.Equal(PlanStatuses, revisions.Select(x => x.PlanStatusCode).Distinct().Order(StringComparer.Ordinal));
        var executing = Assert.Single(revisions, x => x.AppointmentId == seededIds[3]);
        Assert.True(executing.IsCurrent);
        Assert.Equal(executing.RevisionId, Assert.Single(schedule.Occupancies, x => x.AppointmentId == seededIds[3]).ExecutedRevisionId);
        Assert.Equal(2, revisions.Count(x => x.AppointmentId == seededIds[1]));
        var detail = await queries.GetVisitAsync(facts[3].AppointmentId, CancellationToken.None);
        Assert.NotNull(detail);
        Assert.Equal(2, detail.Versions.Count);

        await db.ExecuteAsync("""
            UPDATE dbo.arrival_appointment SET appointment_no='USER-RENAMED-S5' WHERE appointment_id=@AppointmentId;
            UPDATE dbo.berth SET berth_name=N'人工修订泊位' WHERE berth_code='B-01';
            """, new { facts[2].AppointmentId });
        var beforeRerun = (await db.QueryAsync<string>(audits)).ToArray();
        await fixture.ApplyScriptAsync(script);
        Assert.Equal(beforeRerun, await db.QueryAsync<string>(audits));
        Assert.Equal("USER-RENAMED-S5", await db.QuerySingleAsync<string>(
            "SELECT appointment_no FROM dbo.arrival_appointment WHERE appointment_id=@AppointmentId", new { facts[2].AppointmentId }));
        Assert.Equal("人工修订泊位", await db.QuerySingleAsync<string>("SELECT berth_name FROM dbo.berth WHERE berth_code='B-01'"));
    }

    private sealed record Scenario(long AppointmentId, DateTime Submitted, DateTime Reviewed, string PlanStatus,
        DateTime Revised, DateTime? Confirmed, long RevisionId, DateTime? Entered, DateTime? Berthed,
        DateTime? Unberthed, long? ExecutedRevision, DateTime PlannedStart, long BerthId,
        long? CandidateBerth, DateTime? CandidateRevised, DateTime? CandidateStart);
}
