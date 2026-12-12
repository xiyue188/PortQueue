// 定义撤销、变更重审的影响和执行契约，让关联业务的变化可以在提交前核对。
namespace PortQueue.Application.Appointments;

// 同一到访后续操作的预览、写命令和回执契约；不另建重复业务状态。

public sealed class AppointmentLifecycleImpact
{
    public string AppointmentId { get; init; } = string.Empty;
    public string AppointmentStatusCode { get; init; } = string.Empty;
    public string OperationVersion { get; init; } = "0";
    public bool CanCancel { get; init; }
    public bool CanRequestReapproval { get; init; }
    public bool HasActualPortEntry { get; init; }
    public bool IsAtAnchorage { get; init; }
    public int? QueuePosition { get; init; }
    public string? PlanStatusCode { get; init; }
    public int? CurrentVersionNo { get; init; }
    public string? BerthName { get; init; }
    public DateTimeOffset? PlannedBerthingAt { get; init; }
    public DateTimeOffset? PlannedUnberthingAt { get; init; }
}

public interface IAppointmentLifecycle
{
    Task<AppointmentLifecycleImpact?> GetImpactAsync(long id, CancellationToken cancellationToken);
    Task<RegistrationResult?> GetReceiptAsync(long id, long actor, Guid key, CancellationToken cancellationToken);
    Task<RegistrationResult> OperateAsync(string action, long id, long actor, long version, Guid key,
        string reason, AppointmentRegistration? data, CancellationToken cancellationToken);
}
