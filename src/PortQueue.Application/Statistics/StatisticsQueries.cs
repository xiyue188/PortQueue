// 定义等待、利用和靠泊偏差的查询条件及样本明细，便于从指标追到到访。
namespace PortQueue.Application.Statistics;

/// <summary>统计值均由同一SQL查询产生；应用只负责授权、样本选择和表示。</summary>
public interface IStatisticsQueries
{
    Task<StatisticsReport> GetAsync(StatisticsQuery query, DateTimeOffset? asOf, CancellationToken cancellationToken);
}
public sealed record StatisticsQuery(DateOnly From, DateOnly To, long? ShipId, long? BerthId, string Status);
public sealed record StatisticsReport(DateOnly From, DateOnly To, DateTimeOffset AsOf, string Snapshot,
    IReadOnlyList<StatisticsShip> Ships, IReadOnlyList<StatisticsBerth> Berths, StatisticsSummary Summary,
    IReadOnlyList<StatisticsDay> DailyStays, IReadOnlyList<StatisticsDay> DailyVisits,
    IReadOnlyList<StatisticsSample> CompletedStays, IReadOnlyList<StatisticsSample> CompletedVisits,
    IReadOnlyList<StatisticsSample> CurrentStays, IReadOnlyList<StatisticsSample> Occupancies,
    IReadOnlyList<StatisticsSample> Deviations, IReadOnlyList<StatisticsBerthUsage> BerthUsage);
public sealed record StatisticsShip(string ShipId, string ShipName);
public sealed record StatisticsBerth(string BerthId, string BerthName, string StatusCode);
public sealed record StatisticsSummary(decimal? AverageStayMinutes, decimal? AverageVisitMinutes,
    int CurrentAnchorageCount, decimal? OccupancyPercent, int BerthedCalls, int OnTimeCalls,
    decimal? OnTimePercent, decimal? AverageDeviationMinutes);
public sealed record StatisticsDay(DateOnly Date, int SampleCount, decimal? AverageMinutes);
public sealed record StatisticsSample(string SampleKey, string AppointmentId, string PortCallId, string CallNo,
    string ShipId, string ShipName, string AppointmentStatusCode, string? BerthId, string? BerthName,
    string? QueueEntryId, string? AnchorageName, DateTimeOffset StartedAt, DateTimeOffset? EndedAt,
    decimal Minutes, string? ExecutedRevisionId, int? VersionNo, DateOnly GroupDate);
public sealed record StatisticsBerthUsage(string BerthId, string BerthName, string StatusCode,
    decimal OccupiedMinutes, decimal? OccupancyPercent, long ObservedSeconds, int CallCount);
public sealed class StatisticsException(string code, string message, int status) : Exception(message)
{
    public string Code { get; } = code;
    public int Status { get; } = status;
}
