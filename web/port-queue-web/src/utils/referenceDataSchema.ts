// 按资料类别定义表单字段和选项，避免将显示名称作为数据库标识。
import type { ReferenceKind, ReferenceSchema } from '../types/referenceData'
const enabled = [{ code: 'ACTIVE', name: '启用' }, { code: 'DISABLED', name: '停用' }]
export const referenceSchemas: Partial<Record<ReferenceKind, ReferenceSchema>> = {
  companies: { label: '船公司', codeLabel: '公司代码', keyword: '公司名称、代码', statuses: enabled, fields: [
    { key: 'contactName', label: '联系人', maxLength: 50 }, { key: 'contactPhone', label: '联系电话', maxLength: 30 }] },
  ships: { label: '船舶', codeLabel: 'IMO', keyword: '船名、IMO、MMSI', statuses: enabled, parent: { kind: 'companies', label: '船公司' }, fields: [
    { key: 'imoNo', label: 'IMO', required: true, stable: true, maxLength: 7 }, { key: 'mmsi', label: 'MMSI', required: true, stable: true, maxLength: 9 },
    { key: 'shipTypeItemId', label: '船型', reference: 'ship-types', required: true }, { key: 'shippingCompanyId', label: '船公司', reference: 'companies', required: true },
    { key: 'lengthM', label: '船长 (m)', numeric: true, required: true }, { key: 'breadthM', label: '船宽 (m)', numeric: true, required: true },
    { key: 'maxDraftM', label: '最大吃水 (m)', numeric: true, required: true }, { key: 'grossTonnage', label: '总吨 (GT)', numeric: true }, { key: 'deadweightT', label: '载重吨 (t)', numeric: true }] },
  ports: { label: '港口', codeLabel: '港口代码', keyword: '港口名称、代码', statuses: [{ code: 'ENABLED', name: '启用' }, { code: 'DISABLED', name: '停用' }], fields: [
    { key: 'countryCode', label: '国家代码', required: true, maxLength: 2 }, { key: 'timezone', label: '时区', required: true, maxLength: 50 }, { key: 'longitude', label: '经度' }, { key: 'latitude', label: '纬度' }] },
  terminals: { label: '码头', codeLabel: '码头代码', keyword: '码头名称、代码', statuses: [{ code: 'AVAILABLE', name: '可用' }, { code: 'MAINTENANCE', name: '维护' }, { code: 'DISABLED', name: '停用' }], parent: { kind: 'ports', label: '港口' }, fields: [
    { key: 'portId', label: '所属港口', reference: 'ports', stable: true, required: true }, { key: 'terminalTypeCode', label: '码头类型代码', maxLength: 30 }, { key: 'contactPhone', label: '联系电话', maxLength: 30 }] },
  anchorages: { label: '锚地', codeLabel: '锚地代码', keyword: '锚地名称、代码', statuses: [{ code: 'AVAILABLE', name: '可用' }, { code: 'RESTRICTED', name: '受限' }, { code: 'DISABLED', name: '停用' }], parent: { kind: 'ports', label: '港口' }, fields: [
    { key: 'portId', label: '所属港口', reference: 'ports', stable: true, required: true }, { key: 'anchorageTypeCode', label: '锚地类型代码', required: true, maxLength: 30 }, { key: 'capacityVesselCount', label: '容纳艘数', numeric: true }, { key: 'longitude', label: '经度' }, { key: 'latitude', label: '纬度' }] },
  berths: { label: '泊位', codeLabel: '泊位代码', keyword: '泊位名称、代码', statuses: [{ code: 'AVAILABLE', name: '可用' }, { code: 'MAINTENANCE', name: '维护' }, { code: 'DISABLED', name: '停用' }], parent: { kind: 'terminals', label: '码头' }, fields: [
    { key: 'terminalId', label: '所属码头', reference: 'terminals', stable: true, required: true }, { key: 'berthTypeCode', label: '泊位类型代码', maxLength: 30 }, { key: 'lengthM', label: '泊位长度 (m)', numeric: true, required: true }, { key: 'maxDraftM', label: '最大吃水 (m)', numeric: true, required: true }, { key: 'maxDwt', label: '最大载重吨 (t)', numeric: true }, { key: 'supportedShipTypeIds', label: '支持船型', reference: 'ship-types' }, { key: 'remark', label: '备注', multiline: true, maxLength: 500 }] },
  'ship-types': { label: '船型', codeLabel: '船型代码', keyword: '船型名称、代码', statuses: [{ code: 'ENABLED', name: '启用' }, { code: 'DISABLED', name: '停用' }], fields: [
    { key: 'sortNo', label: '排序', numeric: true, required: true }, { key: 'description', label: '说明', multiline: true, maxLength: 200 }] },
  accounts: { label: '账号', codeLabel: '用户名', keyword: '姓名、用户名', statuses: [{ code: 'ENABLED', name: '启用' }, { code: 'LOCKED', name: '锁定' }, { code: 'DISABLED', name: '停用' }], fields: [
    { key: 'roleCode', label: '角色', required: true, options: [{ code: 'ADMIN', name: '管理员' }, { code: 'DISPATCHER', name: '调度员' }, { code: 'REVIEWER', name: '审核员' }, { code: 'RECORDER', name: '记录员' }] }, { key: 'phone', label: '联系电话', maxLength: 30 }] },
}
export const schemaFor = (kind: ReferenceKind) => referenceSchemas[kind]!
export const statusName = (kind: ReferenceKind, status: string) => schemaFor(kind).statuses.find(s => s.code === status)?.name ?? status
export const fieldLabel = (kind: ReferenceKind, source: string) => { const key = source.replace(/^fields\./, ''); return key === 'code' ? schemaFor(kind).codeLabel : key === 'name' ? '名称' : key === 'status' ? '状态' : schemaFor(kind).fields.find(f => f.key === key)?.label ?? ({ shipTypeName: '船型', shippingCompanyName: '船公司' }[key] ?? key) }
