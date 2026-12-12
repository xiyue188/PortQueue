// 调用现场查询、登记及回执过程，把事实冲突与可重试的读取失败分开。
using System.Data;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using PortQueue.Application.Operations;
using PortQueue.Infrastructure.Database;

namespace PortQueue.Infrastructure.Operations;

public sealed class SqlPortOperations(ISqlConnectionFactory connections, IConfiguration configuration) : IPortOperations
{
    private string HomePort => configuration["Port:Code"] ?? "SH-YS";
    public async Task<OperationVisitPage> ListAsync(string keyword, string task, int page, int pageSize, CancellationToken ct) =>
        await Run<OperationVisitPage>("dbo.usp_query_operations", new { mode = "list", home_port_code = HomePort, keyword, task, page, page_size = pageSize }, ct)
        ?? throw new InvalidOperationException("Operation page is missing.");
    public Task<OperationVisitDetail?> DetailAsync(long appointmentId, CancellationToken ct) =>
        Run<OperationVisitDetail>("dbo.usp_query_operations", new { mode = "detail", home_port_code = HomePort, appointment_id = appointmentId }, ct);
    public async Task<IReadOnlyList<OperationResource>> ResourcesAsync(CancellationToken ct) =>
        await Run<OperationResource[]>("dbo.usp_query_operations", new { mode = "resources", home_port_code = HomePort }, ct) ?? [];
    public async Task<OperationReceipt> ExecuteAsync(OperationCommand command, long actor, CancellationToken ct) =>
        await Run<OperationReceipt>("dbo.usp_operate_port_event", new
        {
            appointment_id = command.AppointmentId, operator_id = actor, request_key = command.RequestKey,
            expected_snapshot = command.ExpectedSnapshot, action = command.Action, event_time = command.EventTime.UtcDateTime,
            reason = command.Reason, event_id = command.EventId, executed_revision_id = command.ExecutedRevisionId, home_port_code = HomePort
        }, ct) ?? throw new InvalidOperationException("Operation receipt is missing.");
    public Task<OperationReceipt?> ReceiptAsync(Guid requestKey, long actor, CancellationToken ct) =>
        Run<OperationReceipt>("dbo.usp_get_operation_receipt", new { request_key = requestKey, operator_id = actor, home_port_code = HomePort }, ct);

    private async Task<T?> Run<T>(string procedure, object args, CancellationToken ct) where T : class
    {
        await using var connection = connections.Create();
        try
        {
            await connection.OpenAsync(ct);
            var json = await connection.QuerySingleOrDefaultAsync<string>(new CommandDefinition(procedure, args,
                commandType: CommandType.StoredProcedure, commandTimeout: 20, cancellationToken: ct));
            return json is null ? null : JsonSerializer.Deserialize<T>(json) ?? throw new InvalidOperationException("Operation payload is invalid.");
        }
        catch (SqlException ex) when (ex.Number is >= 52501 and <= 52512)
        {
            var code = ex.Number switch
            {
                52501 => "OPERATION_BUSY", 52502 => "OPERATION_FORBIDDEN", 52503 => "INVALID_OPERATION_REQUEST",
                52504 => "OPERATION_REQUEST_MISMATCH", 52505 => "OPERATION_NOT_FOUND", 52506 => "OPERATION_SNAPSHOT_CHANGED",
                52507 => "OPERATION_TIME_INVALID", 52508 => "OPERATION_EXECUTION_BASELINE_CHANGED",
                52509 => "OPERATION_BERTH_OCCUPIED", 52510 => "OPERATION_SHIP_OCCUPIED", 52511 => "OPERATION_ANCHORAGE_CAPACITY",
                _ => "OPERATION_PREREQUISITE_CHANGED"
            };
            throw new PortOperationException(code, ex.Message, ex.Number switch { 52502 => 403, 52503 => 400, 52505 => 404, _ => 409 });
        }
        catch (SqlException ex) when (ex.Number is >= 52030 and <= 52043 or 52090 or 52091 or 52092)
        {
            throw new PortOperationException("OPERATION_PREREQUISITE_CHANGED", ex.Number switch
            {
                52036 => "靠泊时间必须对应当时最后确认的执行版本。",
                52037 => "已有晚于该实际时间确认的调整，请先核对执行安排。",
                52034 => "离泊须沿用原靠泊执行版本。",
                52092 => "实际时间不能为空或在未来。",
                _ => "实际记录的前序或执行依据已变化，请读取最新到访后核对。"
            }, 409);
        }
    }
}
