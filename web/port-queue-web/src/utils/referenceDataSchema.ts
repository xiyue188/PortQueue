import type { ReferenceKind, ReferenceSchema } from '../types/referenceData'
const enabled = [{ code: 'ACTIVE', name: '启用' }, { code: 'DISABLED', name: '停用' }]
export const referenceSchemas: Partial<Record<ReferenceKind, ReferenceSchema>> = {
  companies: { label: '船公司', codeLabel: '公司代码', keyword: '公司名称、代码', statuses: enabled, fields: [
    { key: 'contactName', label: '联系人', maxLength: 50 }, { key: 'contactPhone', label: '联系电话', maxLength: 30 }] },
  ships: { label: '船舶', codeLabel: 'IMO', keyword: '船名、IMO、MMSI', statuses: enabled, parent: { kind: 'companies', label: '船公司' }, fields: [
    { key: 'imoNo', label: 'IMO', required: true, stable: true, maxLength: 7 }, { key: 'mmsi', label: 'MMSI', required: true, stable: true, maxLength: 9 },
    { key: 'shipTypeItemId', label: '船型', reference: 'ship-types', required: true }, { key: 'shippingCompanyId', label: '船公司', reference: 'companies', required: true },
    { key: 'lengthM', label: '船长 (m)', numeric: true, required: true }, { key: 'breadthM', label: '船宽 (m)', numeric: true, required: true },
    { key: 'maxDraftM', label: '最大吃水 (m)', numeric: true, required: true }, { key: 'grossTonnage', label: '总吨 (GT)', numeric: true, required: true }, { key: 'deadweightT', label: '载重吨 (t)', numeric: true, required: true }] },
}
export const schemaFor = (kind: ReferenceKind) => referenceSchemas[kind]!
export const statusName = (kind: ReferenceKind, status: string) => schemaFor(kind).statuses.find(s => s.code === status)?.name ?? status
export const fieldLabel = (kind: ReferenceKind, key: string) => key === 'code' ? schemaFor(kind).codeLabel : key === 'name' ? '名称' : key === 'status' ? '状态' : schemaFor(kind).fields.find(f => f.key === key)?.label ?? ({ shipTypeName: '船型', shippingCompanyName: '船公司' }[key] ?? key)
