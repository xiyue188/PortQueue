// 通过受控 SQL 读取认证记录与维护账号，避免在控制器中直接操作凭据列。
using Dapper;
using PortQueue.Application.Accounts;
using PortQueue.Infrastructure.Database;

namespace PortQueue.Infrastructure.Accounts;

/// <summary>认证读取包含审计撤销版本；旧本机命令保留，Web维护走独立的受控资料事务。</summary>
public sealed class SqlAccountStore(ISqlConnectionFactory connections) : IAccountStore
{
    private static readonly string ReadSql = ReadResource("Account");
    private static readonly string ManageSql = ReadResource("ManageAccount");
    public async Task<Account?> FindAsync(string? username, long? userId, CancellationToken cancellationToken)
    {
        await using var connection = connections.Create();
        return await connection.QuerySingleOrDefaultAsync<Account>(new CommandDefinition(ReadSql,
            new { Username = username, UserId = userId }, commandTimeout: 8, cancellationToken: cancellationToken));
    }
    public async Task<long> ManageAsync(string action, string username, string? displayName, string? roleCode,
        byte[]? passwordHash, CancellationToken cancellationToken)
    {
        await using var connection = connections.Create();
        return await connection.QuerySingleAsync<long>(new CommandDefinition(ManageSql,
            new { Action = action, Username = username, DisplayName = displayName, RoleCode = roleCode, PasswordHash = passwordHash },
            commandTimeout: 8, cancellationToken: cancellationToken));
    }
    private static string ReadResource(string name)
    {
        using var stream = typeof(SqlAccountStore).Assembly.GetManifestResourceStream($"PortQueue.Queries.{name}.sql")
            ?? throw new InvalidOperationException("Account SQL resource missing.");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }
}
