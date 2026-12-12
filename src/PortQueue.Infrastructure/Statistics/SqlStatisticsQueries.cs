// 从统计过程读取指标与对应样本，避免前端将分页明细重复汇总。
using System.Data;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using PortQueue.Application.Statistics;
using PortQueue.Infrastructure.Database;

namespace PortQueue.Infrastructure.Statistics;

/// <summary>只执行数据库维护的统计过程；摘要绑定原始JSON及观察时刻，供导出一致性核对。</summary>
public sealed class SqlStatisticsQueries(ISqlConnectionFactory connections, IConfiguration configuration) : IStatisticsQueries
{
    public async Task<StatisticsReport> GetAsync(StatisticsQuery query, DateTimeOffset? asOf, CancellationToken cancellationToken)
    {
        await using var connection = connections.Create();
        try
        {
            await connection.OpenAsync(cancellationToken);
            var json = await connection.QuerySingleAsync<string>(new CommandDefinition("dbo.usp_query_statistics", new
            {
                from = query.From.ToDateTime(TimeOnly.MinValue), to = query.To.ToDateTime(TimeOnly.MinValue),
                ship_id = query.ShipId, berth_id = query.BerthId, status = query.Status,
                home_port_code = configuration["Port:Code"] ?? "SH-YS", as_of = asOf?.UtcDateTime
            }, commandType: CommandType.StoredProcedure, commandTimeout: 30, cancellationToken: cancellationToken));
            var report = JsonSerializer.Deserialize<StatisticsReport>(json) ?? throw new InvalidOperationException("Statistics report is missing.");
            return report with { Snapshot = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(json))) };
        }
        catch (SqlException error) when (error.Number == 52601)
        { throw new StatisticsException("INVALID_STATISTICS_QUERY", error.Message, 400); }
        catch (SqlException error) when (error.Number == 52602)
        { throw new StatisticsException("STATISTICS_BUSY", "调度记录正在更新，请稍后重新查询。", 503); }
    }
}
