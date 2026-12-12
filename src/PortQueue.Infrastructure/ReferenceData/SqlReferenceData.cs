// 路由资料查询和维护请求，将版本冲突与资料引用限制映射为业务反馈。
using System.Data;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using PortQueue.Application.ReferenceData;
using PortQueue.Infrastructure.Database;

namespace PortQueue.Infrastructure.ReferenceData;

/// <summary>管理过程唯一数据通道。角色、引用、并发和审计最终由SQL事务再次检查。</summary>
public sealed class SqlReferenceData(ISqlConnectionFactory connections) : IReferenceData
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public async Task<ReferencePage> ListAsync(string kind, string keyword, string status, long? parentId, int page, int pageSize, long actor, CancellationToken ct) =>
        await Run<ReferencePage>("dbo.usp_query_reference_data", new { kind, keyword, status, parent_id = parentId, page, page_size = pageSize, operator_id = actor }, ct)
        ?? throw new InvalidOperationException("Reference page is missing.");
    public Task<ReferenceDetail?> DetailAsync(string kind, long id, long actor, CancellationToken ct) =>
        Run<ReferenceDetail>("dbo.usp_query_reference_data", new { kind, id, operator_id = actor }, ct);
    public Task<ReferenceReceipt?> ReceiptAsync(Guid requestKey, long actor, CancellationToken ct) =>
        Run<ReferenceReceipt>("dbo.usp_get_reference_receipt", new { request_key = requestKey, operator_id = actor }, ct);
    public async Task<ReferenceReceipt> ExecuteAsync(ReferenceCommand command, long actor, CancellationToken ct) =>
        await Run<ReferenceReceipt>("dbo.usp_operate_reference_data", new
        {
            kind = command.Kind, action = command.Action, operator_id = actor, request_key = command.RequestKey,
            id = command.Id, expected_snapshot = command.ExpectedSnapshot, data = command.Data is null ? null : JsonSerializer.Serialize(command.Data, Json),
            reason = command.Reason, password_hash = command.PasswordHash
        }, ct) ?? throw new InvalidOperationException("Reference receipt is missing.");
    private async Task<T?> Run<T>(string procedure, object args, CancellationToken ct) where T : class
    {
        await using var connection = connections.Create();
        try
        {
            await connection.OpenAsync(ct);
            var payload = await connection.QuerySingleOrDefaultAsync<string>(new CommandDefinition(procedure, args, commandType: CommandType.StoredProcedure, commandTimeout: 20, cancellationToken: ct));
            return payload is null ? null : JsonSerializer.Deserialize<T>(payload, Json) ?? throw new InvalidOperationException("Reference response is invalid.");
        }
        catch (SqlException ex) when (ex.Number is >= 52701 and <= 52709)
        {
            throw new ReferenceDataException(ex.Number switch
            {
                52701 => "REFERENCE_BUSY", 52702 => "REFERENCE_FORBIDDEN", 52703 => "INVALID_REFERENCE_INPUT", 52704 => "REFERENCE_NOT_FOUND",
                52705 => "REFERENCE_SNAPSHOT_CHANGED", 52706 => "REFERENCE_IN_USE", 52707 => "REFERENCE_DUPLICATE", 52708 => "REFERENCE_REQUEST_MISMATCH", _ => "REFERENCE_CONFLICT"
            }, ex.Message, ex.Number switch { 52702 => 403, 52703 => 400, 52704 => 404, _ => 409 });
        }
        catch (SqlException ex) when (ex.Number is 2601 or 2627)
        { throw new ReferenceDataException("REFERENCE_DUPLICATE", "标识已存在，请核对资料后重试。", 409); }
    }
}
