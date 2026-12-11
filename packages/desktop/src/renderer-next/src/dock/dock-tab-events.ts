// 旧页签名到合并后页签的映射；命令面板、FileLink 和 Agent 的语义命令共用。
export const DOCK_ALIASES: Record<string, string> = {
  trace: 'turn',
  explorer: 'files',
  check: 'accept',
  pr: 'accept',
  ports: 'terminal',
  agents: 'turn',
  worktrees: 'git'
}

// 事件 detail 可能是页签名，也可能是 { tab }；旧调用只传字符串，两种都要接受。
export function requestedDockTab(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null && 'tab' in value) return typeof value.tab === 'string' ? value.tab : null
  return null
}

// 解析别名并校验目标页签；未知页签返回 null，避免打开不存在的面板。
export function resolveDockTab<T extends string>(value: unknown, isTab: (tab: string) => tab is T): T | null {
  const requested = requestedDockTab(value)
  if (!requested) return null
  const resolved = DOCK_ALIASES[requested] ?? requested
  return isTab(resolved) ? resolved : null
}
