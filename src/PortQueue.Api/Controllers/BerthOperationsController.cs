// 统一受理编制、调整、确认和取消，核对身份与版本参数后交给泊位服务。
using System.ComponentModel.DataAnnotations;
using System.Globalization;
using System.Security.Claims;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using PortQueue.Application.Berths;

namespace PortQueue.Api.Controllers;

[ApiController, Authorize(Roles = "ADMIN,DISPATCHER")]
public sealed class BerthOperationsController(IBerthOperations operations, IAntiforgery antiforgery) : ControllerBase
{
    [HttpPost("api/berths/visits/{appointmentId}/draft")]
    public Task<IActionResult> Draft([Range(typeof(long), "1", "9223372036854775807")] long appointmentId,
        BerthSaveRequest request, CancellationToken cancellationToken) => Save("SAVE_DRAFT", appointmentId, request, cancellationToken);

    [HttpPost("api/berths/visits/{appointmentId}/adjustments")]
    public Task<IActionResult> Adjust([Range(typeof(long), "1", "9223372036854775807")] long appointmentId,
        BerthSaveRequest request, CancellationToken cancellationToken) => Save("SAVE_ADJUSTMENT", appointmentId, request, cancellationToken);

    private Task<IActionResult> Save(string action, long appointmentId, BerthSaveRequest request, CancellationToken cancellationToken) =>
        Write(new BerthOperation(action, appointmentId, request.RequestKey, Id(request.ExpectedCurrentRevisionId), Id(request.ExpectedLatestRevisionId),
            Id(request.BerthId), AnchorageTime.Parse(request.PlannedBerthingAt), AnchorageTime.Parse(request.PlannedUnberthingAt), request.Reason.Trim(), ExpectedPlanStatusCode: request.ExpectedPlanStatusCode), cancellationToken);

    [HttpPost("api/berths/visits/{appointmentId}/confirm")]
    public Task<IActionResult> Confirm([Range(typeof(long), "1", "9223372036854775807")] long appointmentId,
        BerthConfirmRequest request, CancellationToken cancellationToken) => Write(new BerthOperation("CONFIRM", appointmentId,
            request.RequestKey, Id(request.ExpectedCurrentRevisionId), Id(request.ExpectedLatestRevisionId), RevisionId: Id(request.RevisionId), ExpectedPlanStatusCode: request.ExpectedPlanStatusCode), cancellationToken);

    [HttpPost("api/berths/visits/{appointmentId}/cancel")]
    public Task<IActionResult> Cancel([Range(typeof(long), "1", "9223372036854775807")] long appointmentId,
        BerthCancelRequest request, CancellationToken cancellationToken) => Write(new BerthOperation("CANCEL", appointmentId,
            request.RequestKey, Id(request.ExpectedCurrentRevisionId), Id(request.ExpectedLatestRevisionId), Reason: request.Reason.Trim(), ExpectedPlanStatusCode: request.ExpectedPlanStatusCode), cancellationToken);

    [HttpGet("api/berths/requests/{requestKey:guid}")]
    public async Task<IActionResult> FindRequest(Guid requestKey, CancellationToken cancellationToken)
    {
        try
        {
            var result = await operations.FindRequestAsync(requestKey, Actor, cancellationToken);
            return result is null ? Error(404, "未找到当前账号的已提交请求。", "BERTH_REQUEST_NOT_FOUND") : Ok(result);
        }
        catch (BerthOperationException ex) { return Error(ex.Status, ex.Message, ex.Code); }
    }

    private long Actor => long.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier)!, CultureInfo.InvariantCulture);
    private static long? Id(string? value) => value is null ? null : long.Parse(value, CultureInfo.InvariantCulture);
    private async Task<IActionResult> Write(BerthOperation command, CancellationToken cancellationToken)
    {
        try { await antiforgery.ValidateRequestAsync(HttpContext); }
        catch (AntiforgeryValidationException) { return Error(400, "会话已变化，请刷新会话后重试。", "INVALID_CSRF_TOKEN"); }
        try { return Ok(await operations.ExecuteAsync(command, Actor, cancellationToken)); }
        catch (BerthOperationException ex) { return Error(ex.Status, ex.Message, ex.Code); }
    }

    private static ObjectResult Error(int status, string title, string code) => new(new ProblemDetails
    { Status = status, Title = title, Extensions = { ["code"] = code } }) { StatusCode = status };
}

public abstract record BerthWriteRequest(Guid RequestKey, string? ExpectedCurrentRevisionId, string? ExpectedLatestRevisionId) : IValidatableObject
{
    [RegularExpression("^(DRAFT|CONFIRMED|EXECUTING|COMPLETED|CANCELLED)$")]
    public string? ExpectedPlanStatusCode { get; init; }

    public virtual IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        if (RequestKey == Guid.Empty) yield return new ValidationResult("请求标识不能为空。", [nameof(RequestKey)]);
        foreach (var pair in new[] { (ExpectedCurrentRevisionId, nameof(ExpectedCurrentRevisionId)), (ExpectedLatestRevisionId, nameof(ExpectedLatestRevisionId)) })
            if (pair.Item1 is not null && (!long.TryParse(pair.Item1, NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id <= 0))
                yield return new ValidationResult("版本标识必须为正整数文本。", [pair.Item2]);
    }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BerthSaveRequest(Guid RequestKey, string? ExpectedCurrentRevisionId, string? ExpectedLatestRevisionId,
    [Required, RegularExpression(@"^[1-9]\d{0,18}$"), Range(typeof(long), "1", "9223372036854775807")] string BerthId,
    [Required] string PlannedBerthingAt, [Required] string PlannedUnberthingAt, [Required, StringLength(500)] string Reason)
    : BerthWriteRequest(RequestKey, ExpectedCurrentRevisionId, ExpectedLatestRevisionId)
{
    public override IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        foreach (var result in base.Validate(validationContext)) yield return result;
        foreach (var result in AnchorageTime.Validate(PlannedBerthingAt, nameof(PlannedBerthingAt))) yield return result;
        foreach (var result in AnchorageTime.Validate(PlannedUnberthingAt, nameof(PlannedUnberthingAt))) yield return result;
        if (string.IsNullOrWhiteSpace(Reason)) yield return new ValidationResult("请填写原因。", [nameof(Reason)]);
    }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BerthConfirmRequest(Guid RequestKey, string? ExpectedCurrentRevisionId, string? ExpectedLatestRevisionId,
    [Required, RegularExpression(@"^[1-9]\d{0,18}$"), Range(typeof(long), "1", "9223372036854775807")] string RevisionId)
    : BerthWriteRequest(RequestKey, ExpectedCurrentRevisionId, ExpectedLatestRevisionId);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BerthCancelRequest(Guid RequestKey, string? ExpectedCurrentRevisionId, string? ExpectedLatestRevisionId,
    [Required, StringLength(500)] string Reason) : BerthWriteRequest(RequestKey, ExpectedCurrentRevisionId, ExpectedLatestRevisionId)
{
    public override IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        foreach (var result in base.Validate(validationContext)) yield return result;
        if (string.IsNullOrWhiteSpace(Reason)) yield return new ValidationResult("请填写取消原因。", [nameof(Reason)]);
    }
}
