// 检查数据库运行选项，避免连接空闲后反复关库拖慢首次读取。
using Dapper;
using Microsoft.Data.SqlClient;

namespace PortQueue.Api.Tests.Appointments;

/// <summary>真实初始化脚本必须覆盖LocalDB的自动关闭默认值，避免每次空闲后重新打开业务库。</summary>
[Trait("Category", "Database")]
public sealed class DatabaseRuntimeOptionsTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    [Fact]
    public async Task InitializedDatabaseKeepsCacheAndSnapshotReadsAcrossIdleConnections()
    {
        await using var connection = new SqlConnection(fixture.ConnectionString);
        var options = await connection.QuerySingleAsync<(bool AutoClose, bool Snapshot)>(
            "SELECT is_auto_close_on,is_read_committed_snapshot_on FROM sys.databases WHERE database_id=DB_ID();");
        Assert.False(options.AutoClose);
        Assert.True(options.Snapshot);
    }
}
