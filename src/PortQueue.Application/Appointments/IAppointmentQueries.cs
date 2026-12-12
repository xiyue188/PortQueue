// 隔离预约清单和详情的读取接口，使控制器无需关心表间连接。
namespace PortQueue.Application.Appointments;

/// <summary>预约只读查询边界。写入业务仍由后续阶段的事务入口承担。</summary>
public interface IAppointmentQueries
{
    Task<AppointmentPage> GetPageAsync(AppointmentQuery query, CancellationToken cancellationToken);
    Task<AppointmentDetail?> GetByIdAsync(long appointmentId, CancellationToken cancellationToken);
    Task<IReadOnlyList<AppointmentResubmission>> GetResubmissionsAsync(long appointmentId, CancellationToken cancellationToken);
}
