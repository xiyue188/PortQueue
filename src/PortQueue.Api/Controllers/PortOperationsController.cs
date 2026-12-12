// 读取待办和到访事实；登记、更正及回执核对遵循各自的授权条件。
using System.ComponentModel.DataAnnotations;
using System.Globalization;
using System.Security.Claims;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using PortQueue.Application.Operations;

namespace PortQueue.Api.Controllers;

[ApiController, Route("api/operations"), Authorize(Roles = "ADMIN,DISPATCHER,REVIEWER,RECORDER")]
public sealed class PortOperationsController(IPortOperations operations, IAntiforgery antiforgery) : ControllerBase
{
    [HttpGet("visits")]
    public Task<IActionResult> Visits([FromQuery, StringLength(100)] string? keyword = null,
        [FromQuery, RegularExpression("^(ANCHORAGE_LEAVE|PORT_ENTER|BERTHING|UNBERTHING|COMPLETED|NEEDS_PLAN|CLOSED)$")] string? task = null,
        [FromQuery, Range(1, 1_000_000)] int page = 1, [FromQuery, Range(1, 100)] int pageSize = 20, CancellationToken cancellationToken = default) =>
        Read(async () => await operations.ListAsync(keyword?.Trim() ?? "", task ?? "", page, pageSize, cancellationToken));

    [HttpGet("visits/{appointmentId}")]
    public Task<IActionResult> Visit([Range(typeof(long), "1", "9223372036854775807")] long appointmentId, CancellationToken cancellationToken) =>
        Read(async () => await operations.DetailAsync(appointmentId, cancellationToken));

    [HttpGet("resources")]
    public Task<IActionResult> Resources(CancellationToken cancellationToken) => Read(async () => await operations.ResourcesAsync(cancellationToken));

    [HttpGet("requests/{requestKey:guid}"), Authorize(Roles = "ADMIN,DISPATCHER,RECORDER")]
    public Task<IActionResult> Receipt(Guid requestKey, CancellationToken cancellationToken) =>
        Read(async () => await operations.ReceiptAsync(requestKey, Actor, cancellationToken));

    [HttpPost("visits/{appointmentId}/commands"), Authorize(Roles = "ADMIN,DISPATCHER,RECORDER")]
    public async Task<IActionResult> Execute([Range(typeof(long), "1", "9223372036854775807")] long appointmentId,
        PortOperationRequest request, CancellationToken cancellationToken)
    {
        try { await antiforgery.ValidateRequestAsync(HttpContext); }
        catch (AntiforgeryValidationException) { return Error(400, "会话已变化，请刷新会话后重试。", "INVALID_CSRF_TOKEN"); }
        return await Read(async () => await operations.ExecuteAsync(new OperationCommand(appointmentId, request.RequestKey,
            request.ExpectedSnapshot.ToUpperInvariant(), request.Action, AnchorageTime.Parse(request.EventTime), request.Reason?.Trim() ?? "",
            Id(request.EventId), Id(request.ExecutedRevisionId)), Actor, cancellationToken));
    }

    private long Actor => long.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!, CultureInfo.InvariantCulture);
    private static long? Id(string? value) => value is null ? null : long.Parse(value, CultureInfo.InvariantCulture);
    private async Task<IActionResult> Read(Func<Task<object?>> action)
    {
        try { var result = await action(); return result is null ? Error(404, "未找到当前记录或当前账号的已提交请求。", "OPERATION_NOT_FOUND") : Ok(result); }
        catch (PortOperationException ex) { return Error(ex.Status, ex.Message, ex.Code); }
    }
    private static ObjectResult Error(int status, string title, string code) => new(new ProblemDetails
    { Status = status, Title = title, Extensions = { ["code"] = code } }) { StatusCode = status };
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record PortOperationRequest(Guid RequestKey,
    [Required, RegularExpression("^[0-9A-Fa-f]{64}$")] string ExpectedSnapshot,
    [Required, RegularExpression("^(PORT_ENTER|BERTHING|UNBERTHING|CORRECT_TIME)$")] string Action,
    [Required] string EventTime, [StringLength(500)] string? Reason = null,
    string? EventId = null, string? ExecutedRevisionId = null) : IValidatableObject
{
    public IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        if (RequestKey == Guid.Empty) yield return new ValidationResult("请求标识不能为空。", [nameof(RequestKey)]);
        foreach (var result in AnchorageTime.Validate(EventTime, nameof(EventTime))) yield return result;
        if (Action == "CORRECT_TIME" && string.IsNullOrWhiteSpace(Reason)) yield return new ValidationResult("请填写更正原因。", [nameof(Reason)]);
        foreach (var pair in new[] { (EventId, nameof(EventId)), (ExecutedRevisionId, nameof(ExecutedRevisionId)) })
            if (pair.Item1 is not null && (!long.TryParse(pair.Item1, NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id <= 0))
                yield return new ValidationResult("标识必须为正整数文本。", [pair.Item2]);
        if ((Action == "CORRECT_TIME") != (EventId is not null)) yield return new ValidationResult("更正须指定实际事件，登记不能指定旧事件。", [nameof(EventId)]);
        if ((Action is "BERTHING" or "UNBERTHING") != (ExecutedRevisionId is not null)) yield return new ValidationResult("靠离泊须指定执行版本。", [nameof(ExecutedRevisionId)]);
    }
}
