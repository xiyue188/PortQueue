// 验证统计查询与导出的 HTTP 契约，确保两条入口采用相同筛选条件。
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using Dapper;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.DependencyInjection;
using PortQueue.Api.Controllers;
using PortQueue.Api.Tests.Appointments;
using PortQueue.Application.Accounts;
using PortQueue.Application.Statistics;

namespace PortQueue.Api.Tests.Statistics;

/// <summary>通过真实HTTP、会话和随机SQL库验证同口径查询、只读授权、导出及数据变化防护。</summary>
[Trait("Category", "Database")]
public sealed class StatisticsApiTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    [Fact]
    public async Task AnonymousQueriesAndExportsRequireRealSession()
    {
        using var client = fixture.Factory.CreateClient();
        foreach (var path in new[] { "/api/statistics", "/api/statistics/export" })
        { using var response = await client.GetAsync(path); Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode); }
    }

    [Theory]
    [InlineData("ADMIN")]
    [InlineData("DISPATCHER")]
    [InlineData("REVIEWER")]
    [InlineData("RECORDER")]
    public async Task FourRolesReadRealAggregatesWithTextIdentifiersAndServerClock(string role)
    {
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); using var client = await Login(factory, role);
        var sample = await Seed(); var before = DateTimeOffset.UtcNow;
        var report = await Get(client, Query(sample));
        Assert.Equal(1, report.Summary.BerthedCalls); Assert.Equal(1, report.Summary.OnTimeCalls);
        Assert.Equal(-15m, Assert.Single(report.Deviations).Minutes); Assert.Equal(100m, report.Summary.OnTimePercent);
        Assert.Equal(sample.Appointment.ToString(CultureInfo.InvariantCulture), Assert.Single(report.Deviations).AppointmentId);
        Assert.Equal(sample.Ship.ToString(CultureInfo.InvariantCulture), Assert.Single(report.Deviations).ShipId);
        Assert.Equal(64, report.Snapshot.Length); Assert.InRange(report.AsOf, before.AddSeconds(-1), DateTimeOffset.UtcNow);
        Assert.NotNull(report.CompletedStays); Assert.NotNull(report.CompletedVisits); Assert.NotNull(report.CurrentStays);
        using var forgedClock = await client.GetAsync(Query(sample) + "&asOf=2000-01-01T00:00:00Z");
        var now = (await forgedClock.Content.ReadFromJsonAsync<StatisticsReport>())!; Assert.True(now.AsOf > before.AddSeconds(-1));
    }

    [Theory]
    [InlineData("from=2030-01-01&to=2020-01-01")]
    [InlineData("from=2020-01-01&to=2021-01-02")]
    [InlineData("shipId=0")]
    [InlineData("shipId=9223372036854775808")]
    [InlineData("berthId=-1")]
    [InlineData("status=UNKNOWN")]
    [InlineData("from=not-a-date")]
    [InlineData("from=9999-12-30&to=9999-12-31")]
    public async Task InvalidQueriesReturnRecoverableInputErrors(string query)
    {
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); using var client = await Login(factory, "REVIEWER");
        using var response = await client.GetAsync("/api/statistics?" + query);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.DoesNotContain("SqlException", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ExportUsesEntireSelectedReportAndRfcCsvWithoutTurningNegativeNumbersIntoText()
    {
        var sample = await Seed("=SUM(1,2)\r\n船\"名");
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); using var client = await Login(factory, "RECORDER");
        var report = await Get(client, Query(sample));
        using var response = await client.GetAsync(ExportQuery(sample, report));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode); Assert.Equal("text/csv", response.Content.Headers.ContentType!.MediaType);
        var bytes = await response.Content.ReadAsByteArrayAsync(); Assert.True(bytes.AsSpan().StartsWith(Encoding.UTF8.GetPreamble()));
        var csv = Encoding.UTF8.GetString(bytes);
        Assert.Contains("\"'=SUM(1,2)\r\n船\"\"名\"", csv, StringComparison.Ordinal);
        Assert.Contains(",-15,", csv, StringComparison.Ordinal); Assert.DoesNotContain("'-15", csv, StringComparison.Ordinal);
        Assert.Contains("V1", csv, StringComparison.Ordinal); Assert.Contains(sample.Tag, csv, StringComparison.Ordinal);
        using var bySample = await client.GetAsync(ExportQuery(sample, report) + "&drill=sample&value=" + Uri.EscapeDataString(report.Deviations[0].SampleKey));
        Assert.Equal(HttpStatusCode.OK, bySample.StatusCode);
        using var invalidBin = await client.GetAsync(ExportQuery(sample, report) + "&drill=bin&value=not-a-bin");
        Assert.Equal(HttpStatusCode.BadRequest, invalidBin.StatusCode);
    }

    [Fact]
    public async Task ChangedFactsCannotSilentlyExportNewRowsForAnOldGraph()
    {
        var sample = await Seed();
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); using var client = await Login(factory, "ADMIN");
        var report = await Get(client, Query(sample));
        await using var db = new SqlConnection(fixture.ConnectionString);
        // Isolated owner edit simulates another committed factual correction while the chart is open.
        await db.ExecuteAsync("UPDATE dbo.port_event SET event_time=DATEADD(minute,1,event_time) WHERE event_id=@id", new { id = sample.BerthingEvent });
        using var changed = await client.GetAsync(ExportQuery(sample, report));
        Assert.Equal(HttpStatusCode.Conflict, changed.StatusCode); Assert.Contains("STATISTICS_CHANGED", await changed.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        var fresh = await Get(client, Query(sample)); Assert.Equal(-14m, Assert.Single(fresh.Deviations).Minutes);
        using var freshExport = await client.GetAsync(ExportQuery(sample, fresh)); Assert.Equal(HttpStatusCode.OK, freshExport.StatusCode);
    }

    [Fact]
    public async Task ExportsValidateSnapshotClockAndSelectionEvenForEmptyData()
    {
        var sample = await Seed(); await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); using var client = await Login(factory, "DISPATCHER");
        var report = await Get(client, Query(sample));
        using var missing = await client.GetAsync(Query(sample).Replace("/api/statistics?", "/api/statistics/export?", StringComparison.Ordinal) + "&kind=stay");
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        using var expired = await client.GetAsync(ExportQuery(sample, report, DateTimeOffset.UtcNow.AddMinutes(-31)));
        Assert.Equal(HttpStatusCode.Conflict, expired.StatusCode); Assert.Contains("EXPIRED", await expired.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        using var future = await client.GetAsync(ExportQuery(sample, report, DateTimeOffset.UtcNow.AddHours(1)));
        Assert.Equal(HttpStatusCode.BadRequest, future.StatusCode);
        using var invalidKind = await client.GetAsync(ExportQuery(sample, report).Replace("kind=deviation", "kind=unknown", StringComparison.Ordinal));
        Assert.Equal(HttpStatusCode.BadRequest, invalidKind.StatusCode);
        using var invalidDrill = await client.GetAsync(ExportQuery(sample, report).Replace("kind=deviation", "kind=stay", StringComparison.Ordinal) + "&drill=bin&value=long");
        Assert.Equal(HttpStatusCode.BadRequest, invalidDrill.StatusCode);
    }

    [Fact]
    public async Task QueryAndExportAreReadOnlyAndStatusFilterIsExplicit()
    {
        var sample = await Seed(); await using var db = new SqlConnection(fixture.ConnectionString);
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); using var client = await Login(factory, "REVIEWER");
        var before = await db.QuerySingleAsync<(long Events,long Audit)>("SELECT (SELECT COUNT_BIG(*) FROM dbo.port_event),(SELECT COUNT_BIG(*) FROM dbo.audit_log)");
        var report = await Get(client, Query(sample));
        using var export = await client.GetAsync(ExportQuery(sample, report)); Assert.Equal(HttpStatusCode.OK, export.StatusCode);
        var wrongStatus = await Get(client, Query(sample) + "&status=REJECTED"); Assert.Empty(wrongStatus.Deviations); Assert.Null(wrongStatus.Summary.AverageDeviationMinutes);
        var after = await db.QuerySingleAsync<(long Events,long Audit)>("SELECT (SELECT COUNT_BIG(*) FROM dbo.port_event),(SELECT COUNT_BIG(*) FROM dbo.audit_log)");
        Assert.Equal(before, after);
        using var post = await client.PostAsJsonAsync("/api/statistics", new { sample.Appointment }); Assert.Equal(HttpStatusCode.MethodNotAllowed, post.StatusCode);
    }

    [Fact]
    public async Task ExportIncludesEveryMatchingSampleBeyondTheFirstPage()
    {
        SeedData? sample = null;
        for (var i = 0; i < 12; i++) sample = await Seed();
        await using var factory = fixture.Factory.WithWebHostBuilder(_ => { }); using var client = await Login(factory, "REVIEWER");
        var query = $"/api/statistics?from={sample!.At:yyyy-MM-dd}&to={sample.At.AddDays(1):yyyy-MM-dd}";
        var report = await Get(client, query); Assert.True(report.Deviations.Count >= 12);
        var export = query.Replace("/api/statistics?", "/api/statistics/export?", StringComparison.Ordinal) +
            "&asOf=" + Uri.EscapeDataString(report.AsOf.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture)) +
            "&snapshot=" + report.Snapshot + "&kind=deviation";
        using var response = await client.GetAsync(export); Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var csv = Encoding.UTF8.GetString(await response.Content.ReadAsByteArrayAsync()).TrimStart('\ufeff');
        using var parser = new Microsoft.VisualBasic.FileIO.TextFieldParser(new StringReader(csv))
        { TextFieldType = Microsoft.VisualBasic.FileIO.FieldType.Delimited, HasFieldsEnclosedInQuotes = true };
        parser.SetDelimiters(","); Assert.NotNull(parser.ReadFields());
        var actual = new List<string[]>(); while (!parser.EndOfData) actual.Add(parser.ReadFields()!);
        Assert.Equal(report.Deviations.Count, actual.Count); Assert.All(actual, fields => Assert.Equal(11, fields.Length));
        Assert.Equal(report.Deviations.Select(row => row.SampleKey).Order(), actual.Select(row => row[2]).Order());
    }

    private async Task<SeedData> Seed(string? name = null)
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        var at = DateTimeOffset.UtcNow.AddDays(-2); at = new DateTimeOffset(at.Year, at.Month, at.Day, 10, 0, 0, TimeSpan.Zero);
        return await db.QuerySingleAsync<SeedData>("""
            SET QUOTED_IDENTIFIER ON;
            DECLARE @port bigint=(SELECT port_id FROM dbo.port WHERE port_code='SH-YS'),@actor bigint=(SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher');
            DECLARE @type bigint=(SELECT dictionary_item_id FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE' AND item_code='CONTAINER');
            DECLARE @terminal bigint=(SELECT TOP(1) terminal_id FROM dbo.terminal WHERE port_id=@port);
            INSERT dbo.berth(terminal_id,berth_code,berth_name,length_m,max_draft_m,max_dwt,status_code) VALUES(@terminal,@tag,@tag,400,20,200000,'AVAILABLE');
            DECLARE @berth bigint=SCOPE_IDENTITY();
            INSERT dbo.berth_ship_type(berth_id,ship_type_item_id,relation_status) VALUES(@berth,@type,'ENABLED');
            INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,deadweight_t,shipping_company_id,status_code)
            SELECT LEFT(@tag,7),LEFT(@tag,9),@name,@type,180,25,10,30000,MIN(company_id),'ACTIVE' FROM dbo.shipping_company;
            DECLARE @ship bigint=SCOPE_IDENTITY();
            INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,planned_departure_at,call_status_code) VALUES(@tag,@ship,@at,DATEADD(day,1,@at),'PLANNED');
            DECLARE @call bigint=SCOPE_IDENTITY();
            INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,estimated_operation_hours,declared_draft_m,priority_level,appointment_status_code,submitted_at,reviewed_by,reviewed_at)
            VALUES(@tag,@call,@at,DATEADD(day,1,@at),3,8,1,'APPROVED',DATEADD(day,-3,@at),@actor,DATEADD(day,-2,@at));
            DECLARE @ap bigint=SCOPE_IDENTITY();
            INSERT dbo.berth_plan(appointment_id,plan_status_code) VALUES(@ap,'CONFIRMED');
            DECLARE @plan bigint=SCOPE_IDENTITY();
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,revised_at,confirmed_by,confirmed_at,is_current)
            VALUES(@plan,1,@berth,DATEADD(minute,75,@at),DATEADD(hour,4,@at),N'统计隔离样本',@actor,DATEADD(day,-1,@at),@actor,DATEADD(hour,-1,@at),1);
            DECLARE @revision bigint=SCOPE_IDENTITY();
            EXEC dbo.usp_record_port_entry @ap,@at,@actor,@return_result=0;
            DECLARE @berth_at datetime2(0)=DATEADD(hour,1,@at),@leave_at datetime2(0)=DATEADD(hour,3,@at);
            EXEC dbo.usp_record_berth_event @ap,'BERTHING',@berth_at,@revision,@actor,@return_result=0;
            DECLARE @event bigint=(SELECT event_id FROM dbo.v_port_event WHERE appointment_id=@ap AND event_type_code='BERTHING');
            EXEC dbo.usp_record_berth_event @ap,'UNBERTHING',@leave_at,@revision,@actor,@return_result=0;
            SELECT @ap Appointment,@ship Ship,@berth Berth,@event BerthingEvent,@tag Tag,@at At;
            """, new { tag = Guid.NewGuid().ToString("N")[..25], name = name ?? "统计API测试船", at = at.UtcDateTime });
    }
    private static string Query(SeedData sample) => $"/api/statistics?from={sample.At:yyyy-MM-dd}&to={sample.At.AddDays(1):yyyy-MM-dd}&shipId={sample.Ship}";
    private static string ExportQuery(SeedData sample, StatisticsReport report, DateTimeOffset? clock = null) =>
        Query(sample).Replace("/api/statistics?", "/api/statistics/export?", StringComparison.Ordinal) +
        "&asOf=" + Uri.EscapeDataString((clock ?? report.AsOf).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture)) +
        "&snapshot=" + report.Snapshot + "&kind=deviation";
    private static async Task<StatisticsReport> Get(HttpClient client, string query)
    { using var response = await client.GetAsync(query); Assert.True(response.StatusCode == HttpStatusCode.OK, await response.Content.ReadAsStringAsync()); return (await response.Content.ReadFromJsonAsync<StatisticsReport>())!; }
    private static async Task<HttpClient> Login(WebApplicationFactory<Program> factory, string role)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        using var scope = factory.Services.CreateScope(); var password = Guid.NewGuid().ToString("N"); var username = "stats." + password;
        var hash = Encoding.UTF8.GetBytes(scope.ServiceProvider.GetRequiredService<IPasswordHasher<Account>>().HashPassword(new Account(), password));
        await scope.ServiceProvider.GetRequiredService<IAccountStore>().ManageAsync("create", username, "统计测试", role, hash, CancellationToken.None);
        var session = (await client.GetFromJsonAsync<SessionResponse>("/api/session"))!;
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/session/login") { Content = JsonContent.Create(new { username, password }) };
        request.Headers.Add("X-CSRF-TOKEN", session.CsrfToken); using var response = await client.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode); return client;
    }
    private sealed record SeedData(long Appointment, long Ship, long Berth, long BerthingEvent, string Tag, DateTime At);
}
