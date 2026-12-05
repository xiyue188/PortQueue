// 管理接口是显式对象白名单；数字标识和 decimal 始终以文本通过 HTTP 边界。
import { referenceKinds, type ReferenceAction, type ReferenceCommand, type ReferenceDetail, type ReferenceKind, type ReferencePage, type ReferenceQuery, type ReferenceReceipt, type ReferenceRecord } from '../types/referenceData'
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const id = (v: unknown) => typeof v === 'string' && /^[1-9]\d*$/.test(v)
const nullable = (v: unknown) => v === null || typeof v === 'string'
const actions = new Set<ReferenceAction>(['CREATE', 'UPDATE', 'SET_STATUS', 'RESET_PASSWORD'])
function record(v: unknown): v is ReferenceRecord {
  return object(v) && id(v.id) && ['code', 'name', 'status'].every(k => typeof v[k] === 'string')
    && object(v.fields) && Object.values(v.fields).every(nullable)
    && !Object.keys(v.fields).some(k => /password|hash|stamp/i.test(k))
}
function receipt(v: unknown): v is ReferenceReceipt {
  return object(v) && referenceKinds.includes(v.kind as ReferenceKind) && id(v.id)
    && actions.has(v.action as ReferenceAction) && typeof v.replayed === 'boolean'
}
export class ReferenceError extends Error {
  constructor(message: string, readonly status: number, readonly code = '') { super(message) }
}
async function request<T>(path: string, signal: AbortSignal, valid: (v: unknown) => boolean, command?: ReferenceCommand, csrf?: string): Promise<T> {
  const response = await fetch(`/api/reference-data/${path}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), credentials: 'same-origin',
    method: command ? 'POST' : 'GET', headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-CSRF-TOKEN': csrf ?? '' } : {}) },
    body: command ? JSON.stringify(command) : undefined })
  let value: unknown
  try { value = await response.json() } catch { if (response.ok) throw new ReferenceError('服务响应未能核实，请核对办理结果。', 0) }
  if (!response.ok) {
    const problem = object(value) ? value : {}
    const fieldErrors = object(problem.errors) ? Object.values(problem.errors).flat().filter((error): error is string => typeof error === 'string').slice(0, 3).join('；') : ''
    throw new ReferenceError(response.status === 401 ? '登录已过期，请重新登录。' : response.status === 403 ? '当前账号无基础资料管理权限。'
      : fieldErrors || (typeof problem.detail === 'string' ? problem.detail : typeof problem.title === 'string' ? problem.title : '资料暂时无法读取，请重试。'), response.status, typeof problem.code === 'string' ? problem.code : '')
  }
  if (!valid(value)) throw new ReferenceError('资料响应格式异常，请重新读取。', command ? 0 : 502)
  return value as T
}
export const fetchReferencePage = (kind: ReferenceKind, query: ReferenceQuery, signal: AbortSignal) => request<ReferencePage>(
  `${kind}?${new URLSearchParams({ ...query, page: String(query.page), pageSize: String(query.pageSize) })}`, signal,
  v => object(v) && v.kind === kind && v.page === query.page && v.pageSize === query.pageSize && Number.isSafeInteger(v.totalCount) && Number(v.totalCount) >= 0 && Array.isArray(v.items) && v.items.every(record))
export const fetchReferenceDetail = (kind: ReferenceKind, recordId: string, signal: AbortSignal) => request<ReferenceDetail>(`${kind}/${encodeURIComponent(recordId)}`, signal,
  v => object(v) && record(v.record) && v.record.id === recordId && typeof v.snapshot === 'string' && /^[a-f0-9]{64}$/i.test(v.snapshot)
    && Array.isArray(v.impacts) && v.impacts.every(i => object(i) && typeof i.id === 'string' && typeof i.label === 'string' && typeof i.detail === 'string' && (i.appointmentId === null || id(i.appointmentId)))
    && Array.isArray(v.history) && v.history.every(h => object(h) && typeof h.id === 'string' && ['action', 'actorName', 'recordedAt', 'reason'].every(k => typeof h[k] === 'string')
      && /(?:Z|[+-]\d{2}:\d{2})$/.test(h.recordedAt as string) && Number.isFinite(Date.parse(h.recordedAt as string))
      && Array.isArray(h.changes) && h.changes.every(c => object(c) && typeof c.field === 'string' && !/password|hash|stamp/i.test(c.field) && nullable(c.before) && nullable(c.after))))
export const operateReference = (kind: ReferenceKind, command: ReferenceCommand, csrf: string, signal: AbortSignal) => request<ReferenceReceipt>(`${kind}/commands`, signal, receipt, command, csrf)
export const fetchReferenceReceipt = (key: string, signal: AbortSignal) => request<ReferenceReceipt>(`requests/${encodeURIComponent(key)}`, signal, receipt)
