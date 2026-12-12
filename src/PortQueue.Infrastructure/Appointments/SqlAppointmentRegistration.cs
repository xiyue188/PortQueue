// 将到访和申请材料一起交给登记过程，按请求键处理重复提交。
using System.Data;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using PortQueue.Application.Appointments;
using PortQueue.Infrastructure.Database;

namespace PortQueue.Infrastructure.Appointments;

/// <summary>所有变更通过登记过程，JSON按固定属性顺序序列化以稳定创建指纹。</summary>
public sealed class SqlAppointmentRegistration(ISqlConnectionFactory connections) : IAppointmentRegistration
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public async Task<RegistrationResult> SaveAsync(string action, long actor, AppointmentRegistration? data, Guid? key,
        long? id, long? version, bool submit, CancellationToken cancellationToken)
    {
        await using var connection = connections.Create();
        try
        {
            return await connection.QuerySingleAsync<RegistrationResult>(new CommandDefinition("dbo.usp_save_appointment", new
            {
                action,
                operator_id = actor,
                payload = data is null ? null : JsonSerializer.Serialize(data, Json),
                request_key = key,
                appointment_id = id,
                expected_version = version,
                submit
            }, commandType: CommandType.StoredProcedure,
                commandTimeout: 20, cancellationToken: cancellationToken));
        }
        catch (SqlException ex) when (ex.Number is >= 52100 and <= 52112)
        {
            throw TranslateError(ex.Number, action);
        }
    }

    internal static RegistrationException TranslateError(int number, string action)
    {
        var (code, message, status) = number switch
            {
                52101 => ("APPOINTMENT_NOT_FOUND", "预约不存在。", 404),
                52102 => ("DRAFT_STATE_CHANGED", "预约已提交或航次已开始，不能再修改草稿。", 409),
                52103 => ("REGISTER_FORBIDDEN", "当前账号没有登记权限或已停用。", 403),
                52104 => ("REQUEST_KEY_CONFLICT", "此登记请求已经使用，请先查看原预约。", 409),
                52105 when action == "RESUBMIT" => ("RESUBMISSION_VERSION_CHANGED", "预约内容已更新，请读取最新内容后重新确认。", 409),
                52105 => ("DRAFT_VERSION_CHANGED", "草稿已被其他窗口修改，请读取最新内容后再保存。", 409),
                52106 => ("INVALID_OPERATION_WINDOW", "请检查申请到港是否已过期、作业时长是否超过申请窗口，或申报吃水是否超过船舶上限。", 400),
                52107 => ("REFERENCE_UNAVAILABLE", "船舶、船型或港口已停用，请重新选择。", 400),
                52109 => ("REGISTRATION_BUSY", "预约正在处理中，请稍后重试。", 409),
                52110 => ("RESUBMISSION_STATE_CHANGED", "仅可重新申报尚未实际办理的已驳回预约。", 409),
                52111 => ("RESUBMISSION_SHIP_CHANGED", "重新申报必须保留原船舶。", 400),
                52112 => ("RESUBMISSION_NO_CHANGES", "更正至少一项申报内容后再重新申报。", 400),
                52113 => ("LIFECYCLE_VERSION_CHANGED", "预约或关联安排已变化，请重新读取影响后确认。", 409),
                52114 => ("LIFECYCLE_STATE_CHANGED", "当前业务状态已不允许撤销或变更重审。", 409),
                52115 => ("LIFECYCLE_RESOURCE_CONFLICT", "关联资源状态无法完成操作，请刷新后核对。", 409),
                _ => ("INVALID_REGISTRATION", "登记内容无效，请检查时间、小数精度和字段范围。", 400)
            };
        return new RegistrationException(code, message, status);
    }
}
