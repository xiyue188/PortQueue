// 检查资料写入的 SQL 约束与历史引用，避免停用操作改写原有语义。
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
        using (var beforeStatus = await Read(db, actor, "ships", ship))
        {
            input["status"] = "DISABLED";
            using var disabled = await Operate(db, actor, "ships", "SET_STATUS", Guid.NewGuid(), ship, Snap(beforeStatus), input.ToJsonString());
            using var disabledDetail = await Read(db, actor, "ships", ship);
            input["status"] = "ACTIVE";
            using var enabled = await Operate(db, actor, "ships", "SET_STATUS", Guid.NewGuid(), ship, Snap(disabledDetail), input.ToJsonString());
        }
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

    [Fact]
    public async Task FacilityHierarchySupportsCapabilitiesAndProtectsMainPort()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var code = "P" + Guid.NewGuid().ToString("N")[..6];
        using var port = await Operate(db, actor, "ports", "CREATE", Guid.NewGuid(), data: JsonSerializer.Serialize(new { code, name = "测试港", status = "ENABLED", fields = new { countryCode = "CN", timezone = "Asia/Shanghai", longitude = "121.123456", latitude = "30.123456" } }));
        var portId = port.RootElement.GetProperty("id").GetString()!;
        using var terminal = await Operate(db, actor, "terminals", "CREATE", Guid.NewGuid(), data: JsonSerializer.Serialize(new { code = "T1", name = "测试码头", status = "AVAILABLE", fields = new { portId, terminalTypeCode = "CONTAINER", contactPhone = "123" } }));
        var terminalId = terminal.RootElement.GetProperty("id").GetString()!;
        var type = await db.ExecuteScalarAsync<string>("SELECT CONVERT(varchar(20),dictionary_item_id) FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE' AND item_code='CONTAINER';");
        using var berth = await Operate(db, actor, "berths", "CREATE", Guid.NewGuid(), data: JsonSerializer.Serialize(new { code = "B1", name = "测试泊位", status = "AVAILABLE", fields = new { terminalId, berthTypeCode = "CONTAINER", lengthM = "350.50", maxDraftM = "15.25", maxDwt = "100000", remark = "能力测试", supportedShipTypeIds = type } }));
        var berthId = berth.RootElement.GetProperty("id").GetString()!; using var detail = await Read(db, actor, "berths", berthId);
        Assert.Equal(type, detail.RootElement.GetProperty("record").GetProperty("fields").GetProperty("supportedShipTypeIds").GetString());
        using var parent = await Read(db, actor, "terminals", terminalId);
        await Error(52706, () => Operate(db, actor, "terminals", "SET_STATUS", Guid.NewGuid(), terminalId, Snap(parent), Input(parent, "DISABLED")));
        var mainId = await db.ExecuteScalarAsync<string>("SELECT CONVERT(varchar(20),port_id) FROM dbo.port WHERE port_code='SH-YS';");
        using var main = await Read(db, actor, "ports", mainId);
        await Error(52709, () => Operate(db, actor, "ports", "SET_STATUS", Guid.NewGuid(), mainId, Snap(main), Input(main, "DISABLED")));
        var changed = JsonNode.Parse(Input(main))!; changed["fields"]!["timezone"] = "UTC";
        await Error(52709, () => Operate(db, actor, "ports", "UPDATE", Guid.NewGuid(), mainId, Snap(main), changed.ToJsonString()));
    }

    [Fact]
    public async Task InUseFacilitiesUseActualPresenceAndKeepHistoricalSupportRows()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        // 隔离库明确构造已批准历史到访及一次真实入锚，不通过维护入口制造业务事实。
        var seed = await db.QuerySingleAsync<(long Anchorage, long Berth)>("""
            DECLARE @port bigint=(SELECT port_id FROM dbo.port WHERE port_code='SH-YS'),@terminal bigint=(SELECT TOP(1) terminal_id FROM dbo.terminal ORDER BY terminal_id);
            INSERT dbo.anchorage(port_id,anchorage_code,anchorage_name,anchorage_type_code,capacity_vessel_count,status_code) VALUES(@port,LEFT(CONVERT(varchar(36),NEWID()),26),N'容量测试锚地','OUTER',2,'AVAILABLE');
            DECLARE @anchorage bigint=SCOPE_IDENTITY(),@ship bigint=(SELECT ship_id FROM dbo.ship WHERE imo_no='9999001');
            INSERT dbo.port_call(call_no,ship_id,planned_arrival_at,planned_departure_at,call_status_code) VALUES(LEFT(CONVERT(varchar(36),NEWID()),26),@ship,'2025-01-02','2025-01-03','IN_PROGRESS');
            DECLARE @call bigint=SCOPE_IDENTITY();
            INSERT dbo.arrival_appointment(appointment_no,port_call_id,requested_arrival_at,requested_departure_at,estimated_operation_hours,declared_draft_m,priority_level,appointment_status_code,submitted_at,reviewed_by,reviewed_at)
            VALUES(LEFT(CONVERT(varchar(36),NEWID()),26),@call,'2025-01-02','2025-01-03',3,9,1,'APPROVED','2025-01-01',@actor,'2025-01-01');
            DECLARE @appointment bigint=SCOPE_IDENTITY();
            INSERT dbo.anchorage_queue_entry(appointment_id,anchorage_id,queue_position,priority_level,queue_status_code) VALUES(@appointment,@anchorage,1,1,'WAITING');
            DECLARE @queue bigint=SCOPE_IDENTITY();
            INSERT dbo.port_event(event_type_code,event_time,event_source_code,recorded_by) VALUES('ANCHORAGE_ENTER','2025-01-02','MANUAL',@actor);
            DECLARE @event bigint=SCOPE_IDENTITY();
            INSERT dbo.anchorage_event_link(event_id,queue_entry_id) VALUES(@event,@queue);
            INSERT dbo.berth(terminal_id,berth_code,berth_name,length_m,max_draft_m,status_code) VALUES(@terminal,LEFT(CONVERT(varchar(36),NEWID()),26),N'能力测试泊位',350,15,'AVAILABLE');
            DECLARE @berth bigint=SCOPE_IDENTITY(),@type bigint=(SELECT ship_type_item_id FROM dbo.ship WHERE ship_id=@ship);
            INSERT dbo.berth_ship_type VALUES(@berth,@type,'ENABLED');
            INSERT dbo.berth_plan(appointment_id,plan_status_code) VALUES(@appointment,'CONFIRMED');
            DECLARE @plan bigint=SCOPE_IDENTITY();
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,revised_at,confirmed_by,confirmed_at,is_current)
            VALUES(@plan,1,@berth,'2025-01-02T03:00:00','2025-01-02T05:00:00',N'测试',@actor,'2025-01-01',@actor,'2025-01-01',1);
            SELECT @anchorage Anchorage,@berth Berth;
            """, new { actor });
        var anchorage = seed.Anchorage.ToString(CultureInfo.InvariantCulture); using var detail = await Read(db, actor, "anchorages", anchorage);
        var input = JsonNode.Parse(Input(detail))!; input["fields"]!["capacityVesselCount"] = "0";
        await Error(52706, () => Operate(db, actor, "anchorages", "UPDATE", Guid.NewGuid(), anchorage, Snap(detail), input.ToJsonString()));
        await Error(52706, () => Operate(db, actor, "anchorages", "SET_STATUS", Guid.NewGuid(), anchorage, Snap(detail), Input(detail, "DISABLED")));
        input["fields"]!["capacityVesselCount"] = "1";
        using var reduced = await Operate(db, actor, "anchorages", "UPDATE", Guid.NewGuid(), anchorage, Snap(detail), input.ToJsonString());
        var berth = seed.Berth.ToString(CultureInfo.InvariantCulture); using var berthDetail = await Read(db, actor, "berths", berth);
        input = JsonNode.Parse(Input(berthDetail))!; input["fields"]!["lengthM"] = "100";
        await Error(52706, () => Operate(db, actor, "berths", "UPDATE", Guid.NewGuid(), berth, Snap(berthDetail), input.ToJsonString()));
        input = JsonNode.Parse(Input(berthDetail))!; input["fields"]!["supportedShipTypeIds"] = null;
        await Error(52706, () => Operate(db, actor, "berths", "UPDATE", Guid.NewGuid(), berth, Snap(berthDetail), input.ToJsonString()));
        await db.ExecuteAsync("UPDATE bp SET plan_status_code='CANCELLED',cancelled_at=SYSUTCDATETIME(),cancel_reason=N'隔离测试终止' FROM dbo.berth_plan bp JOIN dbo.berth_plan_revision br ON br.berth_plan_id=bp.berth_plan_id WHERE br.berth_id=@berth;", new { berth });
        using var ended = await Read(db, actor, "berths", berth);
        using var removed = await Operate(db, actor, "berths", "UPDATE", Guid.NewGuid(), berth, Snap(ended), input.ToJsonString());
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.berth_ship_type WHERE berth_id=@berth AND relation_status='DISABLED';", new { berth }));
    }

    [Fact]
    public async Task AccountResetReplayDoesNotRewriteHashAndAuditVersionRevokesOldSessions()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var code = "ref-" + Guid.NewGuid().ToString("N");
        var input = JsonSerializer.Serialize(new { code, name = "测试记录员", status = "ENABLED", fields = new { roleCode = "RECORDER", phone = "1234" } });
        var firstHash = new byte[] { 1, 2, 3, 4 }; var resetHash = new byte[] { 5, 6, 7, 8 };
        using var created = await Operate(db, actor, "accounts", "CREATE", Guid.NewGuid(), data: input, hash: firstHash);
        var account = created.RootElement.GetProperty("id").GetString()!;
        using var detail = await Read(db, actor, "accounts", account);
        var key = Guid.NewGuid();
        using var reset = await Operate(db, actor, "accounts", "RESET_PASSWORD", key, account, Snap(detail), hash: resetHash);
        using var replay = await Operate(db, actor, "accounts", "RESET_PASSWORD", key, account, Snap(detail), hash: new byte[] { 9, 10, 11, 12 });
        Assert.True(replay.RootElement.GetProperty("replayed").GetBoolean());
        Assert.Equal(resetHash, await db.ExecuteScalarAsync<byte[]>("SELECT password_hash FROM dbo.user_account WHERE user_id=@account;", new { account }));
        using var updated = await Read(db, actor, "accounts", account);
        Assert.DoesNotContain("passwordDigest", updated.RootElement.GetRawText(), StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("passwordHash", updated.RootElement.GetRawText(), StringComparison.OrdinalIgnoreCase);
        var version = await db.QuerySingleAsync<dynamic>("EXEC dbo.usp_read_account @UserId=@account;", new { account });
        Assert.True((long)version.SecurityVersion > 0);
        var modified = JsonNode.Parse(Input(updated))!; modified["fields"]!["roleCode"] = "DISPATCHER";
        using var roleChange = await Operate(db, actor, "accounts", "UPDATE", Guid.NewGuid(), account, Snap(updated), modified.ToJsonString());
        var nextVersion = await db.QuerySingleAsync<dynamic>("EXEC dbo.usp_read_account @UserId=@account;", new { account });
        Assert.True((long)nextVersion.SecurityVersion > (long)version.SecurityVersion);
        using var changed = await Read(db, actor, "accounts", account);
        var roleChangeEntry = Assert.Single(changed.RootElement.GetProperty("history")[0].GetProperty("changes").EnumerateArray(), value => value.GetProperty("field").GetString() == "fields.roleCode");
        Assert.Equal(changed.RootElement.GetProperty("record").GetProperty("fields").GetProperty("roleName").GetString(), roleChangeEntry.GetProperty("after").GetString());
        Assert.DoesNotContain(changed.RootElement.GetProperty("history")[0].GetProperty("changes").EnumerateArray(), value => value.GetProperty("field").GetString() == "fields.roleName");
        using var self = await Read(db, actor, "accounts", actor.ToString(CultureInfo.InvariantCulture));
        await Error(52709, () => Operate(db, actor, "accounts", "SET_STATUS", Guid.NewGuid(), actor.ToString(CultureInfo.InvariantCulture), Snap(self), Input(self, "DISABLED")));
    }

    [Fact]
    public async Task ShipTypeOnlyMaintainsStableShipTypeCodesAndBlocksActiveReferences()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var input = JsonSerializer.Serialize(new { code = "R" + Guid.NewGuid().ToString("N")[..8], name = "测试船型", status = "ENABLED", fields = new { sortNo = "99", description = "类型测试" } });
        using var created = await Operate(db, actor, "ship-types", "CREATE", Guid.NewGuid(), data: input);
        var type = created.RootElement.GetProperty("id").GetString()!;
        var berth = await db.ExecuteScalarAsync<long>("SELECT TOP(1) berth_id FROM dbo.berth ORDER BY berth_id;");
        await db.ExecuteAsync("INSERT dbo.berth_ship_type(berth_id,ship_type_item_id,relation_status) VALUES(@berth,@type,'ENABLED');", new { berth, type });
        using var detail = await Read(db, actor, "ship-types", type);
        await Error(52706, () => Operate(db, actor, "ship-types", "SET_STATUS", Guid.NewGuid(), type, Snap(detail), Input(detail, "DISABLED")));
        await db.ExecuteAsync("UPDATE dbo.berth_ship_type SET relation_status='DISABLED' WHERE berth_id=@berth AND ship_type_item_id=@type;", new { berth, type });
        using var refreshed = await Read(db, actor, "ship-types", type);
        using var disabled = await Operate(db, actor, "ship-types", "SET_STATUS", Guid.NewGuid(), type, Snap(refreshed), Input(refreshed, "DISABLED"));
        var changed = JsonNode.Parse(Input(refreshed))!; changed["code"] = "REINTERPRET";
        using var current = await Read(db, actor, "ship-types", type);
        await Error(52709, () => Operate(db, actor, "ship-types", "UPDATE", Guid.NewGuid(), type, Snap(current), changed.ToJsonString()));
        var foreignType = await db.ExecuteScalarAsync<string>("SELECT TOP(1) CONVERT(varchar(20),dictionary_item_id) FROM dbo.dictionary_item WHERE dictionary_type<>'SHIP_TYPE';");
        await Error(52704, () => Read(db, actor, "ship-types", foreignType));
    }

    [Fact]
    public async Task DirectSqlRejectsMissingIdentifiersAndUnrepresentableDecimalText()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var ship = await db.ExecuteScalarAsync<string>("SELECT CONVERT(varchar(20),ship_id) FROM dbo.ship WHERE imo_no='9999001';");
        using var detail = await Read(db, actor, "ships", ship);
        var input = JsonNode.Parse(Input(detail))!;
        input["fields"]!.AsObject().Remove("imoNo");
        await Error(52703, () => Operate(db, actor, "ships", "CREATE", Guid.NewGuid(), data: input.ToJsonString()));
        input = JsonNode.Parse(Input(detail))!; input["fields"]!["mmsi"] = null;
        await Error(52703, () => Operate(db, actor, "ships", "CREATE", Guid.NewGuid(), data: input.ToJsonString()));
        input = JsonNode.Parse(Input(detail))!; input["fields"]!["grossTonnage"] = "0.00000000001";
        await Error(52703, () => Operate(db, actor, "ships", "CREATE", Guid.NewGuid(), data: input.ToJsonString()));
        input = JsonNode.Parse(Input(detail))!; input["fields"]!["lengthM"] = "180.0000000000000000001";
        await Error(52703, () => Operate(db, actor, "ships", "CREATE", Guid.NewGuid(), data: input.ToJsonString()));
        var companyInput = JsonNode.Parse(CompanyInput("LONG"))!; companyInput["fields"]!["contactName"] = new string('x', 4001);
        await Error(52703, () => Operate(db, actor, "companies", "CREATE", Guid.NewGuid(), data: companyInput.ToJsonString()));
        companyInput = JsonNode.Parse(CompanyInput("LOWER"))!; companyInput["status"] = "active";
        await Error(52703, () => Operate(db, actor, "companies", "CREATE", Guid.NewGuid(), data: companyInput.ToJsonString()));
        foreach (var role in new[] { "DISPATCHER", "REVIEWER", "RECORDER" })
        {
            var deniedActor = await Admin(db, role);
            await Error(52702, () => Read(db, deniedActor, "companies"));
            await Error(52702, () => Operate(db, deniedActor, "companies", "CREATE", Guid.NewGuid(), data: CompanyInput("NO-" + role)));
        }
    }

    [Fact]
    public async Task TwoAdministratorsCannotDisableEachOtherLeavingNoUsableAdministrator()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var first = await Admin(db); var second = await Admin(db);
        await db.ExecuteAsync("UPDATE dbo.user_account SET status_code='DISABLED' WHERE role_code='ADMIN' AND user_id NOT IN (@first,@second);", new { first, second });
        using var firstDetail = await Read(db, first, "accounts", first.ToString(CultureInfo.InvariantCulture));
        using var secondDetail = await Read(db, first, "accounts", second.ToString(CultureInfo.InvariantCulture));
        async Task<int> Disable(long actor, long target, JsonDocument detail)
        {
            await using var connection = new SqlConnection(fixture.ConnectionString);
            try { using var result = await Operate(connection, actor, "accounts", "SET_STATUS", Guid.NewGuid(), target.ToString(CultureInfo.InvariantCulture), Snap(detail), Input(detail, "DISABLED")); return 0; }
            catch (SqlException ex) { return ex.Number; }
        }
        var results = await Task.WhenAll(Disable(first, second, secondDetail), Disable(second, first, firstDetail));
        Assert.Equal(1, results.Count(value => value == 0)); Assert.Equal(1, results.Count(value => value == 52702));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dbo.user_account WHERE role_code='ADMIN' AND status_code='ENABLED';"));
    }

    [Fact]
    public async Task EmptyReferencesAndHistoryAreArraysForExistingUnauditedShip()
    {
        await using var db = new SqlConnection(fixture.ConnectionString); var actor = await Admin(db);
        var imo = Random.Shared.Next(1000000, 9999999).ToString(CultureInfo.InvariantCulture);
        var ship = await db.ExecuteScalarAsync<string>("""
            INSERT dbo.ship(imo_no,mmsi,ship_name,ship_type_item_id,length_m,breadth_m,max_draft_m,shipping_company_id,status_code)
            SELECT @imo,CONCAT('8',@imo,'1'),N'无引用船',ship_type_item_id,180,25,10,shipping_company_id,'ACTIVE' FROM dbo.ship WHERE imo_no='9999001';
            SELECT CONVERT(varchar(20),SCOPE_IDENTITY());
            """, new { imo });
        using var detail = await Read(db, actor, "ships", ship);
        Assert.Equal(JsonValueKind.Array, detail.RootElement.GetProperty("impacts").ValueKind);
        Assert.Empty(detail.RootElement.GetProperty("impacts").EnumerateArray());
        Assert.Equal(JsonValueKind.Array, detail.RootElement.GetProperty("history").ValueKind);
        Assert.Empty(detail.RootElement.GetProperty("history").EnumerateArray());
        using var self = await Read(db, actor, "accounts", actor.ToString(CultureInfo.InvariantCulture));
        using var reset = await Operate(db, actor, "accounts", "RESET_PASSWORD", Guid.NewGuid(), actor.ToString(CultureInfo.InvariantCulture), Snap(self), hash: new byte[] { 1, 2, 3, 4 });
        using var history = await Read(db, actor, "accounts", actor.ToString(CultureInfo.InvariantCulture));
        Assert.Empty(history.RootElement.GetProperty("history")[0].GetProperty("changes").EnumerateArray());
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

    private static async Task<long> Admin(SqlConnection db, string role = "ADMIN") => await db.ExecuteScalarAsync<long>("""
        DECLARE @id bigint;
        INSERT dbo.user_account(username,display_name,role_code,password_hash,status_code)
        VALUES(CONCAT('r-admin-',NEWID()),N'资料测试管理员',@role,CRYPT_GEN_RANDOM(32),'ENABLED');
        SELECT CONVERT(bigint,SCOPE_IDENTITY());
        """, new { role });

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
