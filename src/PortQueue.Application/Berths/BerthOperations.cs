// 描述泊位动作、预览时的版本基准与办理结果；当前版和最新候选可以不同。
namespace PortQueue.Application.Berths;

public interface IBerthOperations
{
    Task<BerthOperationResult> ExecuteAsync(BerthOperation command, long actor, CancellationToken cancellationToken);
    Task<BerthOperationResult?> FindRequestAsync(Guid requestKey, long actor, CancellationToken cancellationToken);
}

public sealed record BerthOperation(string Action, long AppointmentId, Guid RequestKey,
    long? ExpectedCurrentRevisionId, long? ExpectedLatestRevisionId, long? BerthId = null,
    DateTimeOffset? PlannedBerthingAt = null, DateTimeOffset? PlannedUnberthingAt = null,
    string? Reason = null, long? RevisionId = null, string? ExpectedPlanStatusCode = null);

public sealed record BerthOperationResult(string AppointmentId, string BerthPlanId, string RevisionId,
    string CurrentRevisionId, string PlanStatusCode, int VersionNo, bool Replayed, bool Unchanged);

public sealed class BerthOperationException(string code, string message, int status) : Exception(message)
{
    public string Code { get; } = code;
    public int Status { get; } = status;
}
