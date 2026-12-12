// 调用泊位事务和请求核对过程，保留权限、排期冲突与实际占用的不同错误语义。
using System.Data;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using PortQueue.Application.Berths;
using PortQueue.Infrastructure.Database;

namespace PortQueue.Infrastructure.Berths;

public sealed class SqlBerthOperations(ISqlConnectionFactory connections, IConfiguration configuration) : IBerthOperations
{
    private string HomePortCode => configuration["Port:Code"] ?? "SH-YS";
    public async Task<BerthOperationResult> ExecuteAsync(BerthOperation command, long actor, CancellationToken cancellationToken) =>
        await ExecuteAsync("dbo.usp_operate_berth_plan", new
        {
            action = command.Action, appointment_id = command.AppointmentId, request_key = command.RequestKey,
            expected_current_revision_id = command.ExpectedCurrentRevisionId, expected_latest_revision_id = command.ExpectedLatestRevisionId,
            expected_plan_status_code = command.ExpectedPlanStatusCode, operator_id = actor, berth_id = command.BerthId, planned_berthing_at = command.PlannedBerthingAt?.UtcDateTime,
            planned_unberthing_at = command.PlannedUnberthingAt?.UtcDateTime, reason = command.Reason,
            revision_id = command.RevisionId, home_port_code = HomePortCode
        }, cancellationToken) ?? throw new InvalidOperationException("Berth operation result is missing.");

    // 响应丢失时按原请求查回执，不再发起一次确认。
    public Task<BerthOperationResult?> FindRequestAsync(Guid requestKey, long actor, CancellationToken cancellationToken) =>
        ExecuteAsync("dbo.usp_get_berth_request", new { request_key = requestKey, operator_id = actor, home_port_code = HomePortCode }, cancellationToken);

    private async Task<BerthOperationResult?> ExecuteAsync(string procedure, object parameters, CancellationToken cancellationToken)
    {
        await using var connection = connections.Create();
        try
        {
            await connection.OpenAsync(cancellationToken);
            var json = await connection.QuerySingleOrDefaultAsync<string>(new CommandDefinition(procedure, parameters,
                commandType: CommandType.StoredProcedure, commandTimeout: 20, cancellationToken: cancellationToken));
            return json is null ? null : JsonSerializer.Deserialize<BerthOperationResult>(json)
                ?? throw new InvalidOperationException("Berth operation result is invalid.");
        }
        catch (SqlException ex) when (ex.Number is >= 52401 and <= 52416)
        {
            var (code, message, status) = ex.Number switch
            {
                52401 => ("BERTH_BUSY", "泊位正在办理其他操作，请读取最新安排后重试。", 409),
                52402 => ("BERTH_FORBIDDEN", "当前账号没有泊位办理权限或已停用。", 403),
                52403 => ("INVALID_BERTH_REQUEST", "请检查请求标识和版本信息。", 400),
                52404 => ("BERTH_REASON_REQUIRED", "请填写原因，最多500字。", 400),
                52405 => ("BERTH_REQUEST_MISMATCH", "请求标识已用于其他内容或操作者，请先核对原请求。", 409),
                52406 => ("PORT_UNAVAILABLE", "本港资料已停用，不能办理泊位计划。", 409),
                52407 => ("BERTH_VISIT_UNAVAILABLE", "预约尚未获批或到访已结束，请读取最新记录。", 409),
                52408 => ("BERTH_PLAN_NOT_FOUND", "本港泊位计划不存在。", 404),
                52409 => ("BERTH_VERSION_CHANGED", "计划状态、当前版本或最新候选已变化，本次未保存，请读取最新版本后核对。", 409),
                52410 => ("BERTH_STATE_CHANGED", "该计划当前不能执行此操作，请读取最新计划及候选。", 409),
                52411 => ("INVALID_BERTH_TIME", "计划时间须精确到秒，且离泊晚于靠泊。", 400),
                52412 => ("BERTH_INCOMPATIBLE", "泊位已停用、受限或船型、船长、吃水、载重吨不满足要求。", 409),
                52413 => ("BERTH_EXECUTION_RESTRICTED", "执行中只可延长未来的计划离泊时间，不能改变泊位或计划靠泊。", 409),
                52414 => ("BERTH_PLAN_CONFLICT", ex.Message, 409),
                52415 => ("BERTH_ACTUAL_OCCUPIED", ex.Message, 409),
                _ => ("BERTH_CANCEL_FORBIDDEN", "仅未实际靠泊的草稿或已确认计划可取消。", 409)
            };
            throw new BerthOperationException(code, message, status);
        }
    }
}
