using System.Text.Json;
using System.Text.Json.Nodes;
using System.Globalization;
using Dapper;
using Microsoft.Data.SqlClient;
using PortQueue.Api.Tests.Appointments;

namespace PortQueue.Api.Tests.ReferenceData;

[Trait("Category", "Database")]
public sealed class ReferenceDataSqlTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    [Fact]
    public async Task CompanyCommandHasAuditedReplayAndFullSnapshotConflict()
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        var actor = await Admin(db);
        var key = Guid.NewGuid();
        var code = "R" + Guid.NewGuid().ToString("N")[..12];
        var payload = JsonSerializer.Serialize(new { code, name = "测试公司", status = "ACTIVE", fields = new { contactName = "联系人", contactPhone = "021-1234" } });
        using var created = await Operate(db, actor, "companies", "CREATE", key, data: payload);
        var id = created.RootElement.GetProperty("id").GetString()!;
        using var repeated = await Operate(db, actor, "companies", "CREATE", key, data: payload);
        Assert.True(repeated.RootElement.GetProperty("replayed").GetBoolean());
        Assert.Equal(id, repeated.RootElement.GetProperty("id").GetString());
        using var detail = await Read(db, actor, "companies", id);
        Assert.Single(detail.RootElement.GetProperty("history").EnumerateArray());
        var snapshot = detail.RootElement.GetProperty("snapshot").GetString();
        await db.ExecuteAsync("UPDATE dbo.shipping_company SET contact_name=N'外部更正' WHERE company_id=@id;", new { id });
        await Error(52705, () => Operate(db, actor, "companies", "UPDATE", Guid.NewGuid(), id, snapshot, payload));
        await Error(52708, () => Operate(db, actor, "companies", "CREATE", key, data: payload.Replace(code, code + "X")));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.audit_log WHERE table_name='shipping_company' AND record_id=@id;", new { id }));
    }

    [Fact]
    public async Task ShipReferencesPrecisionStableIdentifiersAndBusinessProtection()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var (company, _) = await NewCompany(db, actor);
        var type = await db.ExecuteScalarAsync<string>("SELECT CONVERT(varchar(20),dictionary_item_id) FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE' AND item_code='CONTAINER';");
        var imo = Random.Shared.Next(1000000, 9999999).ToString(CultureInfo.InvariantCulture);
        var input = new JsonObject { ["code"] = imo, ["name"] = "资料测试船", ["status"] = "ACTIVE", ["fields"] = new JsonObject {
            ["imoNo"] = imo, ["mmsi"] = "9" + imo + "1", ["shipTypeItemId"] = type, ["shippingCompanyId"] = company,
            ["lengthM"] = "200.25", ["breadthM"] = "32.50", ["maxDraftM"] = "12.50", ["grossTonnage"] = "0", ["deadweightT"] = "40000.75" } };
        input["fields"]!["lengthM"] = "200.251";
        await Error(52703, () => Operate(db, actor, "ships", "CREATE", Guid.NewGuid(), data: input.ToJsonString()));
        input["fields"]!["lengthM"] = "200.25";
        using var created = await Operate(db, actor, "ships", "CREATE", Guid.NewGuid(), data: input.ToJsonString());
        var ship = created.RootElement.GetProperty("id").GetString()!;
        using var companyDetail = await Read(db, actor, "companies", company);
        await Error(52706, () => Operate(db, actor, "companies", "SET_STATUS", Guid.NewGuid(), company, Snap(companyDetail), Input(companyDetail, "DISABLED")));
        using var shipDetail = await Read(db, actor, "ships", ship);
        input["fields"]!["mmsi"] = "999999999";
        await Error(52709, () => Operate(db, actor, "ships", "UPDATE", Guid.NewGuid(), ship, Snap(shipDetail), input.ToJsonString()));
        input["fields"]!["mmsi"] = "9" + imo + "1";
        await db.ExecuteAsync("""
            INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,call_status_code) VALUES(CONCAT('REF-',NEWID()),@ship,'2035-01-01','PLANNED');
            DECLARE @call bigint=SCOPE_IDENTITY();
            INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,estimated_operation_hours,declared_draft_m,priority_level,appointment_status_code)
            VALUES(CONCAT('REF-',NEWID()),@call,'2035-01-01','2035-01-02',3,10,1,'DRAFT');
            """, new { ship });
        await Error(52705, () => Operate(db, actor, "ships", "UPDATE", Guid.NewGuid(), ship, Snap(shipDetail), input.ToJsonString()));
        using var current = await Read(db, actor, "ships", ship);
        Assert.Single(current.RootElement.GetProperty("impacts").EnumerateArray());
        await Error(52706, () => Operate(db, actor, "ships", "SET_STATUS", Guid.NewGuid(), ship, Snap(current), Input(current, "DISABLED")));
        input["name"] = "名称更正";
        using var renamed = await Operate(db, actor, "ships", "UPDATE", Guid.NewGuid(), ship, Snap(current), input.ToJsonString());
    }

    [Fact]
    public async Task AdministratorAndApplicationDatabaseBoundariesAreReal()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var dispatcher = await db.ExecuteScalarAsync<long>("SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher';");
        await Error(52702, () => Read(db, dispatcher, "companies"));
        await Error(52702, () => Operate(db, dispatcher, "companies", "CREATE", Guid.NewGuid(), data: CompanyInput("NOAUTH")));
        var (company, _) = await NewCompany(db, actor);
        await db.OpenAsync();
        await db.ExecuteAsync("EXECUTE AS USER='portqueue_probe';");
        try
        {
            using var allowed = await Read(db, actor, "companies", company);
            Assert.Equal(company, allowed.RootElement.GetProperty("record").GetProperty("id").GetString());
            var denied = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync("UPDATE dbo.shipping_company SET company_name=N'越权' WHERE company_id=@company;", new { company }));
            Assert.Equal(229, denied.Number);
            denied = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync("EXEC dbo.usp_reference_rows 'accounts';")); Assert.Equal(229, denied.Number);
        }
        finally { await db.ExecuteAsync("REVERT;"); }
    }

    [Fact]
    public async Task LiteralSearchFullPaginationAndReceiptOwnership()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var key = Guid.NewGuid(); var code = "P" + Guid.NewGuid().ToString("N")[..8];
        using var created = await Operate(db, actor, "companies", "CREATE", key, data: CompanyInput(code, "含%_[字面公司"));
        using var page = await Read(db, actor, "companies", keyword: "%_[", size: 1);
        Assert.Equal(1, page.RootElement.GetProperty("totalCount").GetInt32()); Assert.Single(page.RootElement.GetProperty("items").EnumerateArray());
        using var receipt = JsonDocument.Parse(await db.QuerySingleAsync<string>("EXEC dbo.usp_get_reference_receipt @key,@actor;", new { key, actor }));
        Assert.Equal(created.RootElement.GetProperty("id").GetString(), receipt.RootElement.GetProperty("id").GetString());
        var another = await Admin(db);
        await Error(52704, async () => JsonDocument.Parse(await db.QuerySingleAsync<string>("EXEC dbo.usp_get_reference_receipt @key,@actor;", new { key, actor = another })));
        using var last = await Read(db, actor, "companies", keyword: "%_[", page: 2, size: 1);
        Assert.Empty(last.RootElement.GetProperty("items").EnumerateArray());
    }

    [Fact]
    public async Task TwoConnectionsCannotOverwriteTheSameSnapshot()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var (company, _) = await NewCompany(db, actor); using var detail = await Read(db, actor, "companies", company);
        async Task<int> Write(string suffix)
        {
            await using var second = new SqlConnection(fixture.ConnectionString);
            var input = JsonNode.Parse(Input(detail))!; input["name"] = "并发公司" + suffix;
            try { using var result = await Operate(second, actor, "companies", "UPDATE", Guid.NewGuid(), company, Snap(detail), input.ToJsonString()); return 0; }
            catch (SqlException ex) { return ex.Number; }
        }
        var results = await Task.WhenAll(Write("A"), Write("B"));
        Assert.Equal(1, results.Count(value => value == 0)); Assert.Equal(1, results.Count(value => value == 52705));
    }

    [Fact]
    public async Task AuditFailureRollsBackReferenceMutation()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db); var code = "ROLLBACK" + Guid.NewGuid().ToString("N")[..8];
        await db.ExecuteAsync("CREATE TRIGGER dbo.TR_ref_test_audit ON dbo.audit_log AFTER INSERT AS IF EXISTS(SELECT 1 FROM inserted WHERE JSON_VALUE(new_data_json,'$.referenceKind') IS NOT NULL) THROW 53991,'Test audit failure.',1;");
        try { await Error(53991, () => Operate(db, actor, "companies", "CREATE", Guid.NewGuid(), data: CompanyInput(code))); }
        finally { await db.ExecuteAsync("DROP TRIGGER dbo.TR_ref_test_audit;"); }
        Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.shipping_company WHERE company_code=@code;", new { code }));
    }

    private static string CompanyInput(string code, string name = "测试公司") => JsonSerializer.Serialize(new { code, name, status = "ACTIVE", fields = new { contactName = "联系人", contactPhone = "021-1234" } });
    private static string Snap(JsonDocument detail) => detail.RootElement.GetProperty("snapshot").GetString()!;
    private static string Input(JsonDocument detail, string? status = null)
    {
        var input = JsonNode.Parse(detail.RootElement.GetProperty("record").GetRawText())!.AsObject(); input.Remove("id");
        foreach (var name in new[] { "shipTypeName", "shippingCompanyName", "portName", "terminalName", "supportedShipTypeNames", "roleName" }) input["fields"]!.AsObject().Remove(name);
        if (status is not null) input["status"] = status; return input.ToJsonString();
    }
    private static async Task<(string Id, string Input)> NewCompany(SqlConnection db, long actor)
    {
        var input = CompanyInput("C" + Guid.NewGuid().ToString("N")[..12]);
        using var result = await Operate(db, actor, "companies", "CREATE", Guid.NewGuid(), data: input);
        return (result.RootElement.GetProperty("id").GetString()!, input);
    }

    private static async Task<long> Admin(SqlConnection db) => await db.ExecuteScalarAsync<long>("""
        DECLARE @id bigint;
        INSERT dbo.user_account(username,display_name,role_code,password_hash,status_code)
        VALUES(CONCAT('r-admin-',NEWID()),N'资料测试管理员','ADMIN',CRYPT_GEN_RANDOM(32),'ENABLED');
        SELECT CONVERT(bigint,SCOPE_IDENTITY());
        """);

    private static async Task<JsonDocument> Read(SqlConnection db, long actor, string kind, string? id = null,
        string keyword = "", string status = "", long? parent = null, int page = 1, int size = 20) => JsonDocument.Parse(
        await db.QuerySingleAsync<string>("EXEC dbo.usp_query_reference_data @kind,@id,@keyword,@status,@parent,@page,@size,@actor;", new { kind, id, keyword, status, parent, page, size, actor }));

    private static async Task<JsonDocument> Operate(SqlConnection db, long actor, string kind, string action,
        Guid key, string? id = null, string? snapshot = null, string? data = null, byte[]? hash = null) => JsonDocument.Parse(
        await db.QuerySingleAsync<string>("EXEC dbo.usp_operate_reference_data @kind,@action,@actor,@key,@id,@snapshot,@data,N'测试维护',@hash;", new { kind, action, actor, key, id, snapshot, data, hash }));

    private static async Task Error(int expected, Func<Task<JsonDocument>> action)
    {
        var error = await Assert.ThrowsAsync<SqlException>(action);
        Assert.Equal(expected, error.Number);
    }
}
