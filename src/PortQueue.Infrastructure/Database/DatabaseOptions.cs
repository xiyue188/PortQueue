// 集中约定数据库配置项，连接目标由运行环境选择，不硬编码在业务查询中。
namespace PortQueue.Infrastructure.Database;

/// <summary>
/// SQL Server 连接配置的强类型承载对象。
/// </summary>
public sealed class DatabaseOptions
{
    public const string SectionName = "ConnectionStrings";

    public string PortQueue { get; init; } = string.Empty;
}
