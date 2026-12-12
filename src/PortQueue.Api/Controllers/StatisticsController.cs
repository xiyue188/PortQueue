// 为图表、样本追溯和文件导出提供一致的统计请求入口。
using System.ComponentModel.DataAnnotations;
using System.Globalization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using PortQueue.Application.Statistics;

namespace PortQueue.Api.Controllers;

/// <summary>四种真实角色共用只读统计；观察时刻来自服务器，CSV须与屏幕报告保持同一数据摘要。</summary>
[ApiController, Route("api/statistics"), Authorize(Roles = "ADMIN,DISPATCHER,REVIEWER,RECORDER")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class StatisticsController(IStatisticsQueries statistics) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] StatisticsRequest request, CancellationToken cancellationToken)
    {
        try { return Ok(await statistics.GetAsync(request.Query(), null, cancellationToken)); }
        catch (StatisticsException error) { return Error(error); }
    }

    [HttpGet("export")]
    public async Task<IActionResult> Export([FromQuery] StatisticsExportRequest request, CancellationToken cancellationToken)
    {
        var asOf = AnchorageTime.Parse(request.AsOf);
        if (asOf > DateTimeOffset.UtcNow) return Error(new StatisticsException("INVALID_STATISTICS_QUERY", "观察时刻不能晚于当前时刻。", 400));
        if (DateTimeOffset.UtcNow - asOf > TimeSpan.FromMinutes(30))
            return Error(new StatisticsException("STATISTICS_SNAPSHOT_EXPIRED", "统计已超过30分钟，请刷新图表后导出。", 409));
        try
        {
            var report = await statistics.GetAsync(request.Query(), asOf, cancellationToken);
            if (!string.Equals(report.Snapshot, request.Snapshot, StringComparison.OrdinalIgnoreCase))
                return Error(new StatisticsException("STATISTICS_CHANGED", "统计数据已变化，请刷新图表后重新导出。", 409));
            var samples = StatisticsExport.Select(report, request.Kind, request.Drill, request.Value);
            var date = request.Kind == "current" ? report.AsOf.ToOffset(TimeSpan.FromHours(8)).ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture)
                : $"{report.From:yyyyMMdd}-{report.To:yyyyMMdd}";
            return File(StatisticsExport.Csv(report, samples, request.Kind), "text/csv; charset=utf-8", $"PortQueue-{request.Kind}-{date}.csv");
        }
        catch (StatisticsException error) { return Error(error); }
    }
    private static ObjectResult Error(StatisticsException error) => new(new ProblemDetails
    { Status = error.Status, Title = error.Message, Extensions = { ["code"] = error.Code } }) { StatusCode = error.Status };
}

public class StatisticsRequest : IValidatableObject
{
    public DateOnly? From { get; init; }
    public DateOnly? To { get; init; }
    public string? ShipId { get; init; }
    public string? BerthId { get; init; }
    [RegularExpression("^(DRAFT|PENDING|APPROVED|REJECTED|CANCELLED|COMPLETED)?$")]
    public string? Status { get; init; }
    public StatisticsQuery Query()
    {
        var today = DateOnly.FromDateTime(DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8)).Date);
        return new StatisticsQuery(From ?? today.AddDays(-6), To ?? today,
            ShipId is null ? null : long.Parse(ShipId, CultureInfo.InvariantCulture),
            BerthId is null ? null : long.Parse(BerthId, CultureInfo.InvariantCulture), Status ?? "");
    }
    public virtual IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        foreach (var (value, field) in new[] { (ShipId, nameof(ShipId)), (BerthId, nameof(BerthId)) })
            if (value is not null && (!long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id <= 0))
                yield return new ValidationResult("船舶和泊位标识必须为正整数文本。", [field]);
        var today = DateOnly.FromDateTime(DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8)).Date);
        var start = From ?? today.AddDays(-6); var end = To ?? today;
        if (start.Year < 1900 || end.Year > 9998 || start > end || end.DayNumber - start.DayNumber > 365 || end > today)
            yield return new ValidationResult("请选择不晚于今天、先后正确且不超过366天的统计日期。", [nameof(From), nameof(To)]);
    }
}

public sealed class StatisticsExportRequest : StatisticsRequest
{
    [Required] public string AsOf { get; init; } = "";
    [Required, RegularExpression("^[0-9A-Fa-f]{64}$")] public string Snapshot { get; init; } = "";
    [Required, RegularExpression("^(stay|visit|current|occupancy|deviation)$")] public string Kind { get; init; } = "";
    [RegularExpression("^(date|berth|bin|sample)$")] public string? Drill { get; init; }
    [StringLength(100)] public string? Value { get; init; }
    public override IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        foreach (var error in base.Validate(validationContext)) yield return error;
        foreach (var error in AnchorageTime.Validate(AsOf, nameof(AsOf))) yield return error;
    }
}
