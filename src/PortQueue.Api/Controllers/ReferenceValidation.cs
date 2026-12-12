// 按资料类别校验输入字段，避免把其他表单的属性带入当前维护操作。
using System.Globalization;
using System.Text.RegularExpressions;

namespace PortQueue.Api.Controllers;

/// <summary>HTTP拒绝模型外字段和静默精度截断；SQL仍独立校验引用、值域及业务影响。</summary>
internal static class ReferenceValidation
{
    public static readonly string[] Kinds = ["companies", "ships", "ports", "terminals", "anchorages", "berths", "ship-types", "accounts"];
    private static readonly IReadOnlyDictionary<string, string[]> Fields = new Dictionary<string, string[]>
    {
        ["companies"] = ["contactName", "contactPhone"],
        ["ships"] = ["imoNo", "mmsi", "shipTypeItemId", "lengthM", "breadthM", "maxDraftM", "grossTonnage", "deadweightT", "shippingCompanyId"],
        ["ports"] = ["countryCode", "timezone", "longitude", "latitude"],
        ["terminals"] = ["portId", "terminalTypeCode", "contactPhone"],
        ["anchorages"] = ["portId", "anchorageTypeCode", "capacityVesselCount", "longitude", "latitude"],
        ["berths"] = ["terminalId", "berthTypeCode", "lengthM", "maxDraftM", "maxDwt", "remark", "supportedShipTypeIds"],
        ["ship-types"] = ["sortNo", "description"], ["accounts"] = ["roleCode", "phone"]
    };
    private static readonly Dictionary<string, int> Lengths = new()
    { ["contactName"] = 50, ["contactPhone"] = 30, ["phone"] = 30, ["timezone"] = 40, ["terminalTypeCode"] = 30, ["anchorageTypeCode"] = 30, ["berthTypeCode"] = 30, ["remark"] = 500, ["description"] = 300, ["roleCode"] = 30 };
    private static readonly Dictionary<string, string[]> RequiredFields = new()
    {
        ["companies"] = [], ["ships"] = ["imoNo", "mmsi", "shipTypeItemId", "shippingCompanyId", "lengthM", "breadthM", "maxDraftM"],
        ["ports"] = ["countryCode", "timezone"], ["terminals"] = ["portId"], ["anchorages"] = ["portId", "anchorageTypeCode"],
        ["berths"] = ["terminalId", "lengthM", "maxDraftM"], ["ship-types"] = ["sortNo"], ["accounts"] = ["roleCode"]
    };
    public static bool Id(string? value, bool optional) => value is null ? optional : long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var id) && id > 0;
    public static IEnumerable<(string Key, string Message)> Validate(string kind, ReferenceRequest request)
    {
        if (request.Action is not ("CREATE" or "UPDATE" or "SET_STATUS" or "RESET_PASSWORD")) yield return ("action", "请选择有效的资料操作。");
        if (request.RequestKey == Guid.Empty) yield return ("requestKey", "请求标识不能为空。");
        if (!Id(request.Id, request.Action == "CREATE") || request.Action == "CREATE" && request.Id is not null) yield return ("id", "资料标识无效。");
        if (request.Action != "CREATE" && (request.ExpectedSnapshot is null || !Match(request.ExpectedSnapshot, "^[0-9A-Fa-f]{64}$"))) yield return ("expectedSnapshot", "请先读取最新资料后核对。");
        var secretAction = kind == "accounts" && request.Action is "CREATE" or "RESET_PASSWORD";
        if (secretAction && string.IsNullOrWhiteSpace(request.Password)) yield return ("password", "请填写6—128字符的新密码。");
        if (!secretAction && request.Password is not null) yield return ("password", "此操作不能附带密码，请使用独立密码重置。");
        if (kind != "accounts" && request.Action == "RESET_PASSWORD") yield return ("action", "只有账号可以重置密码。");
        if (string.IsNullOrWhiteSpace(request.Reason)) yield return ("reason", "请填写本次办理的原因。");
        if (request.Data is null)
        {
            if (request.Action != "RESET_PASSWORD") yield return ("data", "请填写完整资料。");
            yield break;
        }
        if (request.Action == "RESET_PASSWORD") { yield return ("data", "密码重置不修改其他资料。"); yield break; }
        var input = request.Data;
        if (input.Fields is null) { yield return ("data.fields", "资料字段不能为空。"); yield break; }
        foreach (var key in RequiredFields[kind])
            if (!input.Fields.TryGetValue(key, out var required) || string.IsNullOrWhiteSpace(required)) yield return ("data.fields." + key, "请填写或选择此必填资料。");
        var maxName = kind == "companies" ? 150 : kind == "accounts" ? 50 : 100;
        if (string.IsNullOrWhiteSpace(input.Name) || input.Name.Length > maxName) yield return ("data.name", $"名称不能为空且不超过{maxName}个字符。");
        var maxCode = kind == "accounts" ? 50 : kind == "ports" ? 10 : kind == "ships" ? 7 : 30;
        if (!Match(input.Code ?? "", $"^[A-Za-z0-9._-]{{1,{maxCode}}}$")) yield return ("data.code", $"标识须使用{maxCode}位以内的字母、数字、点、短横线或下划线。");
        var statuses = kind is "ships" or "companies" ? new[] { "ACTIVE", "DISABLED" } : kind == "anchorages" ? ["AVAILABLE", "RESTRICTED", "DISABLED"]
            : kind is "terminals" or "berths" ? ["AVAILABLE", "MAINTENANCE", "DISABLED"] : kind == "accounts" ? ["ENABLED", "LOCKED", "DISABLED"] : ["ENABLED", "DISABLED"];
        if (!statuses.Contains(input.Status)) yield return ("data.status", "资料状态无效。");
        foreach (var (key, raw) in input.Fields)
        {
            var value = raw?.Trim(); var path = "data.fields." + key;
            if (!Fields[kind].Contains(key)) { yield return (path, "此资料类型不支持该字段。"); continue; }
            if (value is null or "") continue;
            if (Lengths.TryGetValue(key, out var max) && value.Length > max) yield return (path, $"最多{max}个字符。");
            if (key.EndsWith("Id", StringComparison.Ordinal) && !Id(value, false)) yield return (path, "请选择有效关联资料。");
            if (key is "lengthM" or "breadthM" or "maxDraftM" or "grossTonnage" or "deadweightT" or "maxDwt")
            {
                var maximum = key == "maxDraftM" ? 9999.99m : key is "lengthM" or "breadthM" ? 99999.99m : 9999999999.99m;
                if (value.Length > 32 || !Match(value, "^[0-9]+(?:\\.[0-9]{1,2})?$") || !decimal.TryParse(value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var number) || number > maximum || number < 0 || (key != "grossTonnage" && number == 0))
                    yield return (path, "请输入范围内的数值，最多两位小数；除总吨外须大于0。");
            }
            if (key is "longitude" or "latitude" && (value.Length > 32 || !Match(value, "^-?[0-9]+(?:\\.[0-9]{1,6})?$") || !decimal.TryParse(value, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var angle) || Math.Abs(angle) > (key == "longitude" ? 180 : 90))) yield return (path, "经纬度超出范围或超过六位小数。");
            if (key is "capacityVesselCount" or "sortNo" && (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var count) || count < 0)) yield return (path, "请输入非负整数。");
            if (key == "countryCode" && !Match(value, "^[A-Z]{2}$")) yield return (path, "国家代码应为两位大写字母。");
            if (key == "imoNo" && !Match(value, "^[0-9]{7}$")) yield return (path, "IMO须为7位数字。");
            if (key == "mmsi" && !Match(value, "^[0-9]{9}$")) yield return (path, "MMSI须为9位数字。");
            if (key == "roleCode" && !Security.SessionSecurity.Roles.Contains(value)) yield return (path, "请选择系统已有角色。");
            if (key == "supportedShipTypeIds" && (value.Length > 4000 || value.Split(',').Any(v => !Id(v, false)))) yield return (path, "支持船型须使用有效的关联标识。");
        }
    }
    private static bool Match(string text, string pattern) => Regex.IsMatch(text, pattern, RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
}
