// 描述现场待办、实际事件与更正请求；已发生的事实不由计划时间推导。
namespace PortQueue.Application.Operations;

public interface IPortOperations
{
    Task<OperationVisitPage> ListAsync(string keyword, string task, int page, int pageSize, CancellationToken ct);
    Task<OperationVisitDetail?> DetailAsync(long appointmentId, CancellationToken ct);
    Task<IReadOnlyList<OperationResource>> ResourcesAsync(CancellationToken ct);
    Task<OperationReceipt> ExecuteAsync(OperationCommand command, long actor, CancellationToken ct);
    Task<OperationReceipt?> ReceiptAsync(Guid requestKey, long actor, CancellationToken ct);
}
public sealed record OperationVisitPage(int Page, int PageSize, long TotalCount, IReadOnlyList<OperationVisit> Items);
public sealed record OperationVisit(string AppointmentId, string AppointmentNo, string PortCallId, string CallNo,
    string ShipId, string ShipName, string AppointmentStatusCode, string TaskCode, DateTimeOffset RequestedArrivalAt,
    string? PlanStatusCode, string? BerthPlanId, string? CurrentRevisionId, string? ExecutedRevisionId,
    string? BerthId, string? BerthName, DateTimeOffset? PlannedBerthingAt, DateTimeOffset? PlannedUnberthingAt,
    DateTimeOffset? PortEnteredAt, DateTimeOffset? BerthedAt, DateTimeOffset? UnberthedAt,
    string? QueueEntryId, string? AnchorageName);
public sealed record OperationVisitDetail(OperationVisit Visit, string Snapshot, string? LatestRevisionId,
    IReadOnlyList<OperationEvent> Events, IReadOnlyList<OperationTimelineItem> Timeline,
    IReadOnlyList<OperationCorrection> Corrections, IReadOnlyList<OperationImpactedPlan> ImpactedPlans);
public sealed record OperationEvent(string EventId, string EventTypeCode, DateTimeOffset EventTime,
    string? QueueEntryId, string? ExecutedRevisionId, string? RecordedByName, string? Remark);
public sealed record OperationTimelineItem(string Key, string Kind, DateTimeOffset Time, string Label,
    string? EventId, string? QueueEntryId, string? RevisionId, string? ActorName);
public sealed record OperationCorrection(string AuditId, string EventId, string EventTypeCode,
    DateTimeOffset BeforeTime, DateTimeOffset AfterTime, string Reason, string ActorName, DateTimeOffset CorrectedAt);
public sealed record OperationImpactedPlan(string AppointmentId, string ShipName, string BerthName,
    DateTimeOffset PlannedBerthingAt, DateTimeOffset PlannedUnberthingAt);
public sealed record OperationResource(string BerthId, string BerthName, string StatusCode,
    string? AppointmentId, string? ShipName, DateTimeOffset? BerthedAt, DateTimeOffset? PlannedUnberthingAt);
public sealed record OperationCommand(long AppointmentId, Guid RequestKey, string ExpectedSnapshot, string Action,
    DateTimeOffset EventTime, string Reason, long? EventId = null, long? ExecutedRevisionId = null);
public sealed record OperationReceipt(string AppointmentId, string EventId, string EventTypeCode,
    DateTimeOffset EventTime, string Action, bool Replayed);
public sealed class PortOperationException(string code, string message, int status) : Exception(message)
{
    public string Code { get; } = code;
    public int Status { get; } = status;
}
