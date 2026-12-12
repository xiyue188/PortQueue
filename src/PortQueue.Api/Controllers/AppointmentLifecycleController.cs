// 让撤销和变更重审先展示对队列与计划的影响，再按原操作基准提交。
using System.ComponentModel.DataAnnotations;
using System.Globalization;
using System.Security.Claims;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using PortQueue.Api.Security;
using PortQueue.Application.Appointments;

namespace PortQueue.Api.Controllers;

// 预约撤销与变更共用入口；身份取自会话，写入必须通过防伪验证和数据库事务。
[ApiController, Route("api/appointments"), Authorize(Policy = SessionSecurity.RegisterPolicy)]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class AppointmentLifecycleController(IAppointmentLifecycle lifecycle, IAntiforgery antiforgery) : ControllerBase
{
    [HttpGet("{id}/lifecycle-impact")]
    public async Task<IActionResult> Impact([Range(typeof(long), "1", "9223372036854775807")] long id, CancellationToken token)
    {
        var impact = await lifecycle.GetImpactAsync(id, token);
        return impact is null ? Error(404, "预约不存在。", "APPOINTMENT_NOT_FOUND") : Ok(impact);
    }

    [HttpGet("{id}/lifecycle-receipts/{requestKey}")]
    public async Task<IActionResult> Receipt([Range(typeof(long), "1", "9223372036854775807")] long id,
        Guid requestKey, CancellationToken token)
    {
        if (requestKey == Guid.Empty)
            return Error(400, "操作请求标识无效。", "INVALID_REQUEST_KEY");
        try
        {
            var receipt = await lifecycle.GetReceiptAsync(id, ActorId, requestKey, token);
            return receipt is null ? Error(404, "未找到此操作的回执。", "LIFECYCLE_RECEIPT_NOT_FOUND") : Ok(receipt);
        }
        catch (RegistrationException ex) { return Error(ex.Status, ex.Message, ex.Code); }
    }

    [HttpPost("{id}/cancel")]
    public Task<IActionResult> Cancel([Range(typeof(long), "1", "9223372036854775807")] long id,
        CancelAppointmentRequest request, CancellationToken token) =>
        Execute("CANCEL", id, request.OperationVersion, request.RequestKey, request.Reason, null, token);

    [HttpPost("{id}/request-reapproval")]
    public Task<IActionResult> RequestReapproval([Range(typeof(long), "1", "9223372036854775807")] long id,
        RequestAppointmentReapproval request, CancellationToken token) =>
        Execute("REAPPROVE", id, request.OperationVersion, request.RequestKey, request.Reason, request.Data.ToData(), token);

    private long ActorId => long.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!, CultureInfo.InvariantCulture);

    private async Task<IActionResult> Execute(string action, long id, string version, Guid key, string reason,
        AppointmentRegistration? data, CancellationToken token)
    {
        try { await antiforgery.ValidateRequestAsync(HttpContext); }
        catch (AntiforgeryValidationException) { return Error(400, "会话已变化，请刷新会话后重试。", "INVALID_CSRF_TOKEN"); }
        if (key == Guid.Empty)
            return Error(400, "操作请求标识无效。", "INVALID_REQUEST_KEY");
        try
        {
            return Ok(await lifecycle.OperateAsync(action, id, ActorId, long.Parse(version, CultureInfo.InvariantCulture),
                key, reason.Trim(), data, token));
        }
        catch (RegistrationException ex) { return Error(ex.Status, ex.Message, ex.Code); }
    }

    private static ObjectResult Error(int status, string title, string code) =>
        new(new ProblemDetails { Status = status, Title = title, Extensions = { { "code", code } } }) { StatusCode = status };
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record CancelAppointmentRequest(Guid RequestKey,
    [Required, RegularExpression(@"^(0|[1-9]\d{0,18})$"), Range(typeof(long), "0", "9223372036854775807")] string OperationVersion,
    [Required, StringLength(500)] string Reason);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record RequestAppointmentReapproval(Guid RequestKey,
    [Required, RegularExpression(@"^(0|[1-9]\d{0,18})$"), Range(typeof(long), "0", "9223372036854775807")] string OperationVersion,
    [Required, StringLength(500)] string Reason, [Required] RegistrationInput Data);
