// 主动取消由请求所有者忽略；真正超时/断连则给出可恢复的中文反馈。
export function queryFailure(failure: unknown, fallback: string): string {
  if (failure instanceof Error && failure.name === 'TimeoutError') return '读取超时，请重试。'
  if (failure instanceof TypeError) return '无法连接数据服务，请检查连接后重试。'
  return failure instanceof Error ? failure.message : fallback
}
