// 规定可维护的资料、版本快照和变更回执，跨类别共用受控操作契约。
namespace PortQueue.Application.ReferenceData;

/// <summary>固定八类基础资料契约；fields只承载各类白名单字段，不接受表名或SQL片段。</summary>
public interface IReferenceData
{
    Task<ReferencePage> ListAsync(string kind, string keyword, string status, long? parentId, int page, int pageSize, long actor, CancellationToken ct);
    Task<ReferenceDetail?> DetailAsync(string kind, long id, long actor, CancellationToken ct);
    Task<ReferenceReceipt?> ReceiptAsync(Guid requestKey, long actor, CancellationToken ct);
    Task<ReferenceReceipt> ExecuteAsync(ReferenceCommand command, long actor, CancellationToken ct);
}
public sealed record ReferenceRecord(string Id, string Code, string Name, string Status, Dictionary<string, string?> Fields);
public sealed record ReferenceInput(string Code, string Name, string Status, Dictionary<string, string?> Fields);
public sealed record ReferencePage(string Kind, int Page, int PageSize, long TotalCount, IReadOnlyList<ReferenceRecord> Items);
public sealed record ReferenceDetail(ReferenceRecord Record, string Snapshot, IReadOnlyList<ReferenceImpact> Impacts, IReadOnlyList<ReferenceHistory> History);
public sealed record ReferenceImpact(string Id, string Label, string Detail, string? AppointmentId);
public sealed record ReferenceHistory(string Id, string Action, string ActorName, DateTimeOffset RecordedAt, string Reason, IReadOnlyList<ReferenceChange> Changes);
public sealed record ReferenceChange(string Field, string? Before, string? After);
public sealed record ReferenceReceipt(string Kind, string Id, string Action, bool Replayed);
// PasswordHash只在可信服务与SQL之间传递；禁止序列化为HTTP或审计内容。
public sealed record ReferenceCommand(string Kind, string Action, Guid RequestKey, long? Id,
    string? ExpectedSnapshot, ReferenceInput? Data, string Reason, byte[]? PasswordHash);
public sealed class ReferenceDataException(string code, string message, int status) : Exception(message)
{
    public string Code { get; } = code;
    public int Status { get; } = status;
}
