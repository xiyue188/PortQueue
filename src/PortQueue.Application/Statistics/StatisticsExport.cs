// 从查询结果构造可下载的数据文件，使导出继续沿用统计页的样本口径。
using System.Globalization;
using System.Text;

namespace PortQueue.Application.Statistics;

/// <summary>导出选取已核准报告中的同一批样本，不维护另一套统计SQL或重新计算指标。</summary>
public static class StatisticsExport
{
    public static IReadOnlyList<StatisticsSample> Select(StatisticsReport report, string kind, string? drill, string? value)
    {
        IEnumerable<StatisticsSample> rows = kind switch
        {
            "stay" => report.CompletedStays, "visit" => report.CompletedVisits,
            "current" => report.CurrentStays, "occupancy" => report.Occupancies,
            "deviation" => report.Deviations, _ => throw Invalid()
        };
        if (string.IsNullOrEmpty(drill))
        {
            if (!string.IsNullOrEmpty(value)) throw Invalid();
        }
        else
        {
            if (string.IsNullOrEmpty(value) || value.Length > 100) throw Invalid();
            rows = drill switch
            {
                "date" when kind is "stay" or "visit" or "deviation"
                    && DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)
                    && day >= report.From && day <= report.To => rows.Where(row => row.GroupDate == day),
                "berth" when kind == "occupancy" && long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var id) && id > 0
                    => rows.Where(row => row.BerthId == value),
                "sample" => rows.Where(row => row.SampleKey == value),
                "bin" when kind == "deviation" => rows.Where(row => InBin(value, row.Minutes)),
                _ => throw Invalid()
            };
            // Validate even an empty report: enumeration must not conceal a bad bin.
            if (drill == "bin" && value is not ("early" or "ontime" or "slight" or "late" or "long")) throw Invalid();
        }
        return rows.OrderByDescending(row => row.EndedAt ?? report.AsOf).ThenBy(row => row.SampleKey, StringComparer.Ordinal).ToArray();
    }

    public static byte[] Csv(StatisticsReport report, IReadOnlyList<StatisticsSample> samples, string kind)
    {
        var type = kind switch { "stay" => "分段等泊", "visit" => "到访累计等泊", "current" => "当前等泊", "occupancy" => "泊位实际占用", _ => "靠泊偏差" };
        var csv = new StringBuilder();
        csv.Append("船名,到访编号,样本编号,统计类型,归组日期,起始或计划时间,结束或实际时间,分钟,泊位,执行版本,观察时刻\r\n");
        foreach (var sample in samples)
        {
            string[] cells = [Text(sample.ShipName), Text(sample.CallNo), Text(sample.SampleKey), Text(type),
                Text(sample.GroupDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)), Text(Time(sample.StartedAt)),
                Text(Time(sample.EndedAt ?? (kind == "current" ? report.AsOf : null))),
                // A legitimate negative decimal remains numeric; formula protection applies to user text.
                sample.Minutes.ToString("0.####", CultureInfo.InvariantCulture), Text(sample.BerthName ?? ""),
                Text(sample.VersionNo is null ? "" : "V" + sample.VersionNo.Value.ToString(CultureInfo.InvariantCulture)), Text(Time(report.AsOf))];
            csv.Append(string.Join(',', cells)).Append("\r\n");
        }
        return Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(csv.ToString())).ToArray();
    }
    private static string Time(DateTimeOffset? time) => time?.ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) ?? "";
    private static string Text(string value)
    {
        var start = value.AsSpan().TrimStart();
        if (start.Length > 0 && start[0] is '=' or '+' or '-' or '@' || value.Length > 0 && value[0] is '\t' or '\r' or '\n') value = "'" + value;
        return "\"" + value.Replace("\"", "\"\"", StringComparison.Ordinal) + "\"";
    }
    private static bool InBin(string bin, decimal value) => bin switch
    {
        "early" => value < -30, "ontime" => value is >= -30 and <= 0, "slight" => value is > 0 and <= 30,
        "late" => value is > 30 and <= 60, "long" => value > 60, _ => throw Invalid()
    };
    private static StatisticsException Invalid() => new("INVALID_STATISTICS_EXPORT", "导出条件无效，请重新选择统计样本。", 400);
}
