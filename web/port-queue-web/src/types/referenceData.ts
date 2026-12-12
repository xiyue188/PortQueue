// 列出受支持的资料类别及其字段契约，供目录与编辑表单共用。
export const referenceKinds = ['companies', 'ships', 'ports', 'terminals', 'anchorages', 'berths', 'ship-types', 'accounts'] as const
export type ReferenceKind = typeof referenceKinds[number]
export interface ReferenceRecord { id: string; code: string; name: string; status: string; fields: Record<string, string | null> }
export interface ReferenceInput { code: string; name: string; status: string; fields: Record<string, string | null> }
export interface ReferenceQuery { keyword: string; status: string; parentId: string; page: number; pageSize: number }
export interface ReferencePage { kind: ReferenceKind; page: number; pageSize: number; totalCount: number; items: ReferenceRecord[] }
export interface ReferenceImpact { id: string; label: string; detail: string; appointmentId: string | null }
export interface ReferenceChange { field: string; before: string | null; after: string | null }
export interface ReferenceHistory { id: string; action: string; actorName: string; recordedAt: string; reason: string; changes: ReferenceChange[] }
export interface ReferenceDetail { record: ReferenceRecord; snapshot: string; impacts: ReferenceImpact[]; history: ReferenceHistory[] }
export type ReferenceAction = 'CREATE' | 'UPDATE' | 'SET_STATUS' | 'RESET_PASSWORD'
export interface ReferenceCommand { action: ReferenceAction; requestKey: string; id?: string; expectedSnapshot?: string; data?: ReferenceInput; reason: string; password?: string }
export interface ReferenceReceipt { kind: ReferenceKind; id: string; action: ReferenceAction; replayed: boolean }
// 仅保留本会话中已发出请求的定位信息；不保存命令正文或密码。
export interface PendingReferenceReceipt { requestKey: string; kind: ReferenceKind; id?: string; name: string }
export interface ReferenceField { key: string; label: string; required?: boolean; stable?: boolean; numeric?: boolean; maxLength?: number; reference?: ReferenceKind; options?: Array<{ code: string; name: string }>; multiline?: boolean }
export interface ReferenceSchema { label: string; codeLabel: string; keyword: string; statuses: Array<{ code: string; name: string }>; fields: ReferenceField[]; parent?: { kind: ReferenceKind; label: string } }
