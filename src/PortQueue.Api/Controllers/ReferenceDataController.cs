// 限定管理员可办理的资料种类和动作，查询、预览与写入使用同一业务标识。
using System.ComponentModel.DataAnnotations;
using System.Globalization;
using System.Security.Claims;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using PortQueue.Application.Accounts;
using PortQueue.Application.ReferenceData;

namespace PortQueue.Api.Controllers;

/// <summary>基础资料只向管理员开放；密码仅在本边界散列，不进入通用资料、回执或日志。</summary>
[ApiController, Route("api/reference-data"), Authorize(Roles = "ADMIN")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class ReferenceDataController(IReferenceData references, IAntiforgery antiforgery, IPasswordHasher<Account> passwords) : ControllerBase
{
    [HttpGet("{kind}")]
    public Task<IActionResult> List(string kind, [FromQuery, StringLength(150)] string? keyword = null,
        [FromQuery, StringLength(30)] string? status = null, [FromQuery] string? parentId = null,
        [FromQuery, Range(1, 1000000)] int page = 1, [FromQuery, Range(1, 100)] int pageSize = 20, CancellationToken ct = default)
    {
        if (!ReferenceValidation.Kinds.Contains(kind) || !ReferenceValidation.Id(parentId, true)) return Task.FromResult<IActionResult>(Error(400, "资料类型或关联标识无效。", "INVALID_REFERENCE_INPUT"));
        return Read(async () => await references.ListAsync(kind, keyword?.Trim() ?? "", status ?? "", Parse(parentId), page, pageSize, Actor, ct));
    }

    [HttpGet("requests/{requestKey:guid}")]
    public Task<IActionResult> Receipt(Guid requestKey, CancellationToken ct) => Read(async () => await references.ReceiptAsync(requestKey, Actor, ct));

    [HttpGet("{kind}/{id}")]
    public Task<IActionResult> Detail(string kind, string id, CancellationToken ct)
    {
        if (!ReferenceValidation.Kinds.Contains(kind) || !ReferenceValidation.Id(id, false)) return Task.FromResult<IActionResult>(Error(400, "资料类型或标识无效。", "INVALID_REFERENCE_INPUT"));
        return Read(async () => await references.DetailAsync(kind, Parse(id)!.Value, Actor, ct));
    }

    [HttpPost("{kind}/commands")]
    public async Task<IActionResult> Execute(string kind, ReferenceRequest request, CancellationToken ct)
    {
        if (!ReferenceValidation.Kinds.Contains(kind)) return Error(400, "资料类型无效。", "INVALID_REFERENCE_INPUT");
        try { await antiforgery.ValidateRequestAsync(HttpContext); }
        catch (AntiforgeryValidationException) { return Error(400, "会话已变化，请刷新会话后重试。", "INVALID_CSRF_TOKEN"); }
        var failures = ReferenceValidation.Validate(kind, request).ToArray();
        if (failures.Length > 0)
        {
            foreach (var failure in failures) ModelState.AddModelError(failure.Key, failure.Message);
            return BadRequest(new ValidationProblemDetails(ModelState)
            { Status = 400, Title = "资料填写有误，请检查标记字段。", Extensions = { ["code"] = "INVALID_REFERENCE_INPUT" } });
        }
        byte[]? hash = request.Password is null ? null : Encoding.UTF8.GetBytes(passwords.HashPassword(new Account(), request.Password));
        var data = request.Data is null ? null : new ReferenceInput(request.Data.Code.Trim(), request.Data.Name.Trim(), request.Data.Status,
            request.Data.Fields.ToDictionary(p => p.Key, p => string.IsNullOrWhiteSpace(p.Value) ? null : p.Value.Trim(), StringComparer.Ordinal));
        return await Read(async () => await references.ExecuteAsync(new ReferenceCommand(kind, request.Action, request.RequestKey, Parse(request.Id),
            request.ExpectedSnapshot?.ToUpperInvariant(), data, request.Reason?.Trim() ?? "", hash), Actor, ct));
    }

    private long Actor => long.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!, CultureInfo.InvariantCulture);
    private static long? Parse(string? text) => text is null ? null : long.Parse(text, CultureInfo.InvariantCulture);
    private async Task<IActionResult> Read(Func<Task<object?>> action)
    {
        try { var result = await action(); return result is null ? Error(404, "资料或当前账号的请求记录不存在。", "REFERENCE_NOT_FOUND") : Ok(result); }
        catch (ReferenceDataException ex) { return Error(ex.Status, ex.Message, ex.Code); }
    }
    private static ObjectResult Error(int status, string title, string code) => new(new ProblemDetails { Status = status, Title = title, Extensions = { ["code"] = code } }) { StatusCode = status };
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ReferenceRequest([Required] string Action, Guid RequestKey, string? Id = null, string? ExpectedSnapshot = null,
    ReferenceInputRequest? Data = null, [StringLength(500)] string? Reason = null, [StringLength(128, MinimumLength = 6)] string? Password = null);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ReferenceInputRequest([Required, StringLength(50)] string Code, [Required, StringLength(150)] string Name,
    [Required, StringLength(30)] string Status, [Required] Dictionary<string, string?> Fields);
