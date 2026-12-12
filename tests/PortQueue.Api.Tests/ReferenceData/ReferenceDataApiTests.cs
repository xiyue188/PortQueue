// 从 HTTP 边界检查资料维护的身份限制和请求格式。
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using PortQueue.Api.Tests.Appointments;
using PortQueue.Application.Accounts;

namespace PortQueue.Api.Tests.ReferenceData;

/// <summary>通过真实Cookie/CSRF和随机SQL库核对维护边界；不接触开发库。</summary>
public sealed class ReferenceDataApiTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>, IAsyncDisposable
{
    // 每项HTTP任务独立host，仍经真实认证，避免套件共用登录限流窗口而相互影响。
    private readonly WebApplicationFactory<Program> _factory = fixture.Factory.WithWebHostBuilder(_ => { });
    public ValueTask DisposeAsync() => _factory.DisposeAsync();
    [Fact]
    public async Task AnonymousCannotReadManagementData()
    {
        using var client = _factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/reference-data/accounts")).StatusCode);
    }

    [Theory]
    [InlineData("DISPATCHER")]
    [InlineData("REVIEWER")]
    [InlineData("RECORDER")]
    public async Task NonAdministratorsCannotReadOrWriteManagementData(string role)
    {
        using var client = await Login(role);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/reference-data/companies")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync("/api/reference-data/companies/commands", CompanyCommand())).StatusCode);
    }

    [Fact]
    public async Task CompanyCreateReadEditReceiptAndConflictUseRealDatabase()
    {
        using var client = await Login("ADMIN");
        var command = CompanyCommand(); var receipt = await Post(client, "companies", command);
        var id = receipt.GetProperty("id").GetString()!;
        var replay = await Post(client, "companies", command); Assert.True(replay.GetProperty("replayed").GetBoolean());
        var saved = await Json(client, $"/api/reference-data/requests/{command.RequestKey}"); Assert.Equal(id, saved.GetProperty("id").GetString());
        var detail = await Json(client, $"/api/reference-data/companies/{id}");
        var snapshot = detail.GetProperty("snapshot").GetString(); Assert.Equal(64, snapshot!.Length);
        Assert.Equal(command.Data.Name, detail.GetProperty("record").GetProperty("name").GetString());
        var input = command.Data with { Name = "已更正船公司" };
        await Post(client, "companies", new { action = "UPDATE", requestKey = Guid.NewGuid(), id, expectedSnapshot = snapshot, data = input, reason = "更正公司名称" });
        using var stale = await Send(client, "companies", new { action = "UPDATE", requestKey = Guid.NewGuid(), id, expectedSnapshot = snapshot, data = input with { Name = "旧窗口" }, reason = "旧窗口提交" });
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        var latest = await Json(client, $"/api/reference-data/companies/{id}"); Assert.Equal("已更正船公司", latest.GetProperty("record").GetProperty("name").GetString());
        Assert.True(latest.GetProperty("history").GetArrayLength() >= 2);
    }

    [Fact]
    public async Task MissingCsrfAndUnknownFieldsAreRejectedBeforeWriting()
    {
        using var client = await Login("ADMIN");
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/api/reference-data/companies/commands", CompanyCommand())).StatusCode);
        using var extra = await Send(client, "companies", new { action = "CREATE", requestKey = Guid.NewGuid(), data = CompanyCommand().Data, reason = "测试", operatorId = "1" });
        Assert.Equal(HttpStatusCode.BadRequest, extra.StatusCode);
        using var unknownField = await Send(client, "companies", new { action = "CREATE", requestKey = Guid.NewGuid(), data = new { code = "INVALID", name = "无效资料", status = "ACTIVE", fields = new { tableName = "user_account" } }, reason = "测试" });
        Assert.Equal(HttpStatusCode.BadRequest, unknownField.StatusCode);
    }

    [Theory]
    [InlineData("unknown")]
    [InlineData("companies?page=0")]
    [InlineData("ships?pageSize=101")]
    [InlineData("berths?parentId=-1")]
    public async Task InvalidQueriesAreRecoverable(string route)
    {
        using var client = await Login("ADMIN"); Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/reference-data/" + route)).StatusCode);
    }

    [Fact]
    public async Task ManagementReadHasNoPasswordAndNoStore()
    {
        using var client = await Login("ADMIN");
        using var response = await client.GetAsync("/api/reference-data/accounts"); Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        var text = await response.Content.ReadAsStringAsync(); Assert.DoesNotContain("password", text, StringComparison.OrdinalIgnoreCase); Assert.DoesNotContain("stamp", text, StringComparison.OrdinalIgnoreCase);
        var json = JsonDocument.Parse(text).RootElement; Assert.True(json.GetProperty("totalCount").GetInt64() > 0);
    }

    [Fact]
    public async Task AllEightKindsHaveReadableLists()
    {
        using var client = await Login("ADMIN");
        foreach (var kind in new[] { "companies", "ships", "ports", "terminals", "anchorages", "berths", "ship-types", "accounts" })
        {
            var page = await Json(client, "/api/reference-data/" + kind); Assert.Equal(kind, page.GetProperty("kind").GetString()); Assert.Equal(JsonValueKind.Array, page.GetProperty("items").ValueKind);
        }
    }

    [Fact]
    public async Task NewCompanyAndShipBecomeRealAppointmentOptionsAndStopAfterDisable()
    {
        using var client = await Login("ADMIN");
        var company = await Post(client, "companies", CompanyCommand());
        var types = await Json(client, "/api/reference-data/ship-types?status=ENABLED");
        var type = types.GetProperty("items")[0].GetProperty("id").GetString();
        var tag = Random.Shared.Next(1000000, 9999999).ToString(System.Globalization.CultureInfo.InvariantCulture);
        var input = new Input(tag, "HTTP建档船" + tag, "ACTIVE", new()
        {
            ["imoNo"] = tag, ["mmsi"] = "41" + tag, ["shipTypeItemId"] = type,
            ["shippingCompanyId"] = company.GetProperty("id").GetString(), ["lengthM"] = "180", ["breadthM"] = "28", ["maxDraftM"] = "10", ["grossTonnage"] = "0", ["deadweightT"] = null
        });
        var ship = await Post(client, "ships", new { action = "CREATE", requestKey = Guid.NewGuid(), data = input, reason = "新船建档" });
        var options = await Json(client, "/api/ships?keyword=" + tag);
        Assert.Contains(ship.GetProperty("id").GetString()!, options.ToString());
        var detail = await Json(client, "/api/reference-data/ships/" + ship.GetProperty("id").GetString());
        await Post(client, "ships", new { action = "SET_STATUS", requestKey = Guid.NewGuid(), id = ship.GetProperty("id").GetString(), expectedSnapshot = detail.GetProperty("snapshot").GetString(), data = input with { Status = "DISABLED" }, reason = "退出后续选择" });
        var disabledOptions = await Json(client, "/api/ships?keyword=" + tag);
        Assert.Empty(disabledOptions.GetProperty("items").EnumerateArray());
        var retained = await Json(client, "/api/reference-data/ships/" + ship.GetProperty("id").GetString());
        Assert.Equal("DISABLED", retained.GetProperty("record").GetProperty("status").GetString());
    }

    [Fact]
    public async Task FacilityApiPreservesHierarchyCapabilitiesAndParentProtection()
    {
        using var admin = await Login("ADMIN"); var tag = Guid.NewGuid().ToString("N")[..7];
        var port = await Post(admin, "ports", new { action = "CREATE", requestKey = Guid.NewGuid(), data = new Input("P" + tag, "接口验证港", "ENABLED", new() { ["countryCode"] = "CN", ["timezone"] = "Asia/Shanghai", ["longitude"] = "121.1", ["latitude"] = "30.1" }), reason = "登记港口" });
        var portId = port.GetProperty("id").GetString();
        var terminalInput = new Input("T" + tag, "接口验证码头", "AVAILABLE", new() { ["portId"] = portId, ["terminalTypeCode"] = "CONTAINER", ["contactPhone"] = null });
        var terminal = await Post(admin, "terminals", new { action = "CREATE", requestKey = Guid.NewGuid(), data = terminalInput, reason = "登记码头" }); var terminalId = terminal.GetProperty("id").GetString();
        var types = await Json(admin, "/api/reference-data/ship-types?status=ENABLED"); var typeId = types.GetProperty("items")[0].GetProperty("id").GetString();
        var berth = await Post(admin, "berths", new { action = "CREATE", requestKey = Guid.NewGuid(), data = new Input("B" + tag, "接口验证泊位", "AVAILABLE", new() { ["terminalId"] = terminalId, ["lengthM"] = "300.5", ["maxDraftM"] = "15.2", ["maxDwt"] = null, ["supportedShipTypeIds"] = typeId, ["remark"] = "隔离验收" }), reason = "登记泊位" });
        var berthDetail = await Json(admin, "/api/reference-data/berths/" + berth.GetProperty("id").GetString());
        Assert.Equal("300.50", berthDetail.GetProperty("record").GetProperty("fields").GetProperty("lengthM").GetString());
        Assert.False(string.IsNullOrWhiteSpace(berthDetail.GetProperty("record").GetProperty("fields").GetProperty("supportedShipTypeNames").GetString()));
        var terminalDetail = await Json(admin, "/api/reference-data/terminals/" + terminalId);
        using var blocked = await Send(admin, "terminals", new { action = "SET_STATUS", requestKey = Guid.NewGuid(), id = terminalId, expectedSnapshot = terminalDetail.GetProperty("snapshot").GetString(), data = terminalInput with { Status = "DISABLED" }, reason = "核验父级保护" });
        Assert.Equal(HttpStatusCode.Conflict, blocked.StatusCode);
        var children = await Json(admin, "/api/reference-data/berths?parentId=" + terminalId); Assert.Single(children.GetProperty("items").EnumerateArray());
    }

    [Fact]
    public async Task AccountPasswordResetAndRoleChangeInvalidateActualCookiesWithoutLeakingSecrets()
    {
        using var admin = await Login("ADMIN");
        var username = "new." + Guid.NewGuid().ToString("N"); const string originalPassword = "temporary123", nextPassword = "changed456";
        var input = new Input(username, "新建账号", "ENABLED", new() { ["roleCode"] = "RECORDER", ["phone"] = null });
        var receipt = await Post(admin, "accounts", new { action = "CREATE", requestKey = Guid.NewGuid(), data = input, password = originalPassword, reason = "账号登记" });
        var id = receipt.GetProperty("id").GetString();
        using var target = _factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await SignIn(target, username, originalPassword);
        var detail = await Json(admin, "/api/reference-data/accounts/" + id);
        var before = detail.ToString(); Assert.DoesNotContain(originalPassword, before); Assert.DoesNotContain("password", before, StringComparison.OrdinalIgnoreCase);
        var resetKey = Guid.NewGuid();
        await Post(admin, "accounts", new { action = "RESET_PASSWORD", requestKey = resetKey, id, expectedSnapshot = detail.GetProperty("snapshot").GetString(), password = nextPassword, reason = "账号密码重置" });
        Assert.Equal(JsonValueKind.Null, (await Json(target, "/api/session")).GetProperty("user").ValueKind);
        await SignIn(target, username, nextPassword);
        var latest = await Json(admin, "/api/reference-data/accounts/" + id);
        await Post(admin, "accounts", new { action = "UPDATE", requestKey = Guid.NewGuid(), id, expectedSnapshot = latest.GetProperty("snapshot").GetString(), data = input with { Fields = new() { ["roleCode"] = "DISPATCHER", ["phone"] = null } }, reason = "调整岗位" });
        Assert.Equal(JsonValueKind.Null, (await Json(target, "/api/session")).GetProperty("user").ValueKind);
        var audit = (await Json(admin, "/api/reference-data/accounts/" + id)).ToString();
        Assert.DoesNotContain(originalPassword, audit); Assert.DoesNotContain(nextPassword, audit);
        Assert.DoesNotContain("\"password\":", audit, StringComparison.OrdinalIgnoreCase); Assert.DoesNotContain("passwordHash", audit, StringComparison.OrdinalIgnoreCase); Assert.DoesNotContain("passwordDigest", audit, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task RevertingRoleOrReenablingAccountDoesNotReviveAnUnobservedOldCookie()
    {
        using var admin = await Login("ADMIN"); var username = "revoke." + Guid.NewGuid().ToString("N"); const string password = "revocation123";
        var input = new Input(username, "撤销校验账号", "ENABLED", new() { ["roleCode"] = "RECORDER", ["phone"] = null });
        var receipt = await Post(admin, "accounts", new { action = "CREATE", requestKey = Guid.NewGuid(), data = input, password, reason = "建立撤销测试账号" });
        var id = receipt.GetProperty("id").GetString();
        using var target = _factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await SignIn(target, username, password);
        // 目标浏览器在中间态完全不请求；不能依靠一次401清Cookie才实现撤销。
        foreach (var role in new[] { "REVIEWER", "RECORDER" })
        {
            var detail = await Json(admin, "/api/reference-data/accounts/" + id);
            await Post(admin, "accounts", new { action = "UPDATE", requestKey = Guid.NewGuid(), id, expectedSnapshot = detail.GetProperty("snapshot").GetString(), data = input with { Fields = new() { ["roleCode"] = role, ["phone"] = null } }, reason = "变更并恢复岗位" });
        }
        Assert.Equal(JsonValueKind.Null, (await Json(target, "/api/session")).GetProperty("user").ValueKind);
        await SignIn(target, username, password);
        foreach (var status in new[] { "DISABLED", "ENABLED" })
        {
            var detail = await Json(admin, "/api/reference-data/accounts/" + id);
            await Post(admin, "accounts", new { action = "SET_STATUS", requestKey = Guid.NewGuid(), id, expectedSnapshot = detail.GetProperty("snapshot").GetString(), data = input with { Status = status }, reason = "停用并重新启用" });
        }
        Assert.Equal(JsonValueKind.Null, (await Json(target, "/api/session")).GetProperty("user").ValueKind);
    }

    [Theory]
    [InlineData("ships", "lengthM", "180.001")]
    [InlineData("ships", "grossTonnage", "0.00000000000000000000000000000001")]
    [InlineData("ports", "longitude", "181")]
    [InlineData("ports", "latitude", "0.1234567")]
    [InlineData("anchorages", "capacityVesselCount", "2.5")]
    public async Task InvalidPrecisionIsRejectedWithoutSilentRounding(string kind, string field, string value)
    {
        using var client = await Login("ADMIN");
        using var response = await Send(client, kind, new { action = "CREATE", requestKey = Guid.NewGuid(), data = new Input("T123456", "精度测试", kind == "ships" ? "ACTIVE" : kind == "ports" ? "ENABLED" : "AVAILABLE", new() { [field] = value }), reason = "精度核验" });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task MissingRequiredShipFieldsReturnsInputErrors()
    {
        using var client = await Login("ADMIN");
        using var response = await Send(client, "ships", new { action = "CREATE", requestKey = Guid.NewGuid(), data = new Input("9411222", "不完整船舶", "ACTIVE", []), reason = "核验缺失字段" });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode); Assert.Contains("data.fields.imoNo", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    private sealed record Input(string Code, string Name, string Status, Dictionary<string, string?> Fields);
    private sealed record Command(string Action, Guid RequestKey, Input Data, string Reason);
    private static Command CompanyCommand() => new("CREATE", Guid.NewGuid(), new("T" + Guid.NewGuid().ToString("N")[..20], "接口新增船公司", "ACTIVE", new() { ["contactName"] = "测试联系人", ["contactPhone"] = "021-55580000" }), "登记公司");
    private async Task<HttpClient> Login(string role)
    {
        var client = _factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        using var scope = _factory.Services.CreateScope(); var password = Guid.NewGuid().ToString("N"); var username = "ref." + password;
        var hash = Encoding.UTF8.GetBytes(scope.ServiceProvider.GetRequiredService<IPasswordHasher<Account>>().HashPassword(new Account(), password));
        await scope.ServiceProvider.GetRequiredService<IAccountStore>().ManageAsync("create", username, "资料测试", role, hash, CancellationToken.None);
        await SignIn(client, username, password); return client;
    }
    private static async Task SignIn(HttpClient client, string username, string password)
    {
        var session = await Json(client, "/api/session");
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/session/login") { Content = JsonContent.Create(new { username, password }) };
        request.Headers.Add("X-CSRF-TOKEN", session.GetProperty("csrfToken").GetString()); using var response = await client.SendAsync(request); Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }
    private static async Task<JsonElement> Json(HttpClient client, string url)
    { using var response = await client.GetAsync(url); Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync()); return (await response.Content.ReadFromJsonAsync<JsonElement>()).Clone(); }
    private static async Task<HttpResponseMessage> Send(HttpClient client, string kind, object body)
    {
        var session = await Json(client, "/api/session"); var request = new HttpRequestMessage(HttpMethod.Post, $"/api/reference-data/{kind}/commands") { Content = JsonContent.Create(body) };
        request.Headers.Add("X-CSRF-TOKEN", session.GetProperty("csrfToken").GetString()); return await client.SendAsync(request);
    }
    private static async Task<JsonElement> Post(HttpClient client, string kind, object body)
    { using var response = await Send(client, kind, body); Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync()); return (await response.Content.ReadFromJsonAsync<JsonElement>()).Clone(); }
}
