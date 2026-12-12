// 保存重新申报前的材料与审核上下文，供回看时区分历次申报。
namespace PortQueue.Application.Appointments;

/// <summary>重新申报及其替换的申报和审核事实。</summary>
public sealed record AppointmentResubmission(
    string AuditId,
    string ResubmissionKey,
    DateTimeOffset ResubmittedAt,
    string ResubmittedBy,
    string? ReviewerName,
    string? PreviousPortName,
    string? NextPortName,
    DateTimeOffset? SubmittedAt,
    DateTimeOffset? ReviewedAt,
    string? ReviewComment,
    DateTimeOffset RequestedArrivalAt,
    DateTimeOffset RequestedDepartureAt,
    DateTimeOffset PlannedArrivalAt,
    DateTimeOffset? PlannedDepartureAt,
    int? CargoTeu,
    decimal? CargoWeightT,
    decimal EstimatedOperationHours,
    decimal DeclaredDraftM,
    byte PriorityLevel,
    bool DangerousGoodsFlag,
    string? SpecialRequirement,
    string PreviousStatusCode,
    string? ChangeReason);
