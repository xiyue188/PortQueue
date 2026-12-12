// 在应用边界固定页码、状态和关键词，让读取实现无需解析 HTTP 参数。
namespace PortQueue.Application.Appointments;

/// <summary>已由入口校验并归一化的预约筛选条件；不接收任意 SQL 排序字段。</summary>
public sealed record AppointmentQuery(int Page, int PageSize, string? Status, string? Keyword);
