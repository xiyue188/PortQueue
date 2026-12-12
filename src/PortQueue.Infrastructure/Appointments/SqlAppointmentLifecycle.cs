// 调用预约变更过程并返回关联影响，避免应用层逐表撤销造成部分成功。
using System.Data;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using PortQueue.Application.Appointments;
using PortQueue.Infrastructure.Database;

namespace PortQueue.Infrastructure.Appointments;

// 只负责参数映射与业务错误翻译；关联队列、计划及审计由SQL一次提交。
public sealed class SqlAppointmentLifecycle(ISqlConnectionFactory connections) : IAppointmentLifecycle
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<AppointmentLifecycleImpact?> GetImpactAsync(long id, CancellationToken cancellationToken)
    {
        await using var connection = connections.Create();
        return await connection.QuerySingleOrDefaultAsync<AppointmentLifecycleImpact>(new CommandDefinition("""
            SELECT * FROM dbo.fn_appointment_lifecycle_impact(@id);
            """, new { id }, cancellationToken: cancellationToken));
    }

    public async Task<RegistrationResult?> GetReceiptAsync(long id, long actor, Guid key, CancellationToken cancellationToken)
    {
        await using var connection = connections.Create();
        try
        {
            return await connection.QuerySingleOrDefaultAsync<RegistrationResult>(new CommandDefinition(
                "dbo.usp_get_appointment_lifecycle_receipt", new { appointment_id = id, operator_id = actor, request_key = key },
                commandType: CommandType.StoredProcedure, cancellationToken: cancellationToken));
        }
        catch (SqlException ex) when (ex.Number is 52103 or 52109)
        {
            throw SqlAppointmentRegistration.TranslateError(ex.Number, "RECEIPT");
        }
    }

    public async Task<RegistrationResult> OperateAsync(string action, long id, long actor, long version, Guid key,
        string reason, AppointmentRegistration? data, CancellationToken cancellationToken)
    {
        await using var connection = connections.Create();
        try
        {
            return await connection.QuerySingleAsync<RegistrationResult>(new CommandDefinition(
                "dbo.usp_operate_appointment_lifecycle", new
                {
                    action,
                    appointment_id = id,
                    operator_id = actor,
                    expected_version = version,
                    request_key = key,
                    reason,
                    payload = data is null ? null : JsonSerializer.Serialize(data, Json)
                }, commandType: CommandType.StoredProcedure, commandTimeout: 20, cancellationToken: cancellationToken));
        }
        catch (SqlException ex) when (ex.Number is >= 52100 and <= 52115)
        {
            throw SqlAppointmentRegistration.TranslateError(ex.Number, action);
        }
    }
}
