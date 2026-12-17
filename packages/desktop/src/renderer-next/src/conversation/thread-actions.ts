import type { ChatItem, ChatReference } from '@antumi/protocol'

type HistoryMessage = {
  kind: 'user'
  id: string
  text: string
  images?: readonly unknown[]
  references?: ChatReference[]
  delivery?: string
}

/** undefined 表示交还方向键，null 表示越过最新一条，恢复空输入框。 */
export function historyEntry(
  items: readonly (HistoryMessage | { kind: Exclude<ChatItem['kind'], 'user'> })[],
  current: string | null,
  text: string,
  direction: -1 | 1
): HistoryMessage | null | undefined {
  if (!current && (text || direction === 1)) return undefined
  let index = items.length
  if (current) {
    index = items.findLastIndex((item) => item.kind === 'user' && item.id === current)
    const previous = items[index]
    if (previous?.kind !== 'user' || previous.text !== text) return undefined
  }
  // 图片必须完整重发，留给原消息的改写入口，不能在召回时只复制正文。
  for (let i = index + direction; i >= 0 && i < items.length; i += direction) {
    const item = items[i]
    if (item?.kind === 'user' && item.delivery !== 'undelivered' && !item.images?.length && item.text.trim()) {
      return item
    }
  }
  return direction === 1 ? null : undefined
}

// 合并 core 的完整用户消息与当前已加载条目：按 id 去重，本地较新的版本覆盖远端。
export function historyItems(
  remote: readonly ChatItem[] | null | undefined,
  local: readonly ChatItem[]
): ChatItem[] {
  const users = new Map<string, ChatItem>()
  for (const item of remote ?? []) if (item.kind === 'user') users.set(item.id, item)
  for (const item of local) if (item.kind === 'user') users.set(item.id, item)
  return [...users.values()].sort((left, right) => left.at - right.at)
}

export type RecalledPrompt = {
  text: string
  references: ChatReference[]
  quotes: { author: string; text: string }[]
}

// 召回历史消息时把发送时拼在正文前的引用块还原成引用，并同步平移结构化引用偏移。
export function recalledPrompt(entry: { text: string; references?: readonly ChatReference[] }): RecalledPrompt {
  let body = entry.text
  const quotes: RecalledPrompt['quotes'] = []
  while (true) {
    const match = /^> ([^\n：]+)：([^\n]*)\n\n/.exec(body)
    if (!match) break
    quotes.push({ author: match[1] ?? '', text: match[2] ?? '' })
    body = body.slice(match[0].length)
  }
  const removed = entry.text.length - body.length
  const references = (entry.references ?? []).flatMap((reference) =>
    reference.start >= removed
      ? [{ ...reference, start: reference.start - removed, end: reference.end - removed }]
      : []
  )
  return { text: body, references, quotes }
}

export type TurnStatusKind = 'stopping' | 'answer' | 'approval' | 'background' | 'running' | 'thinking'
export type TurnStatus = { kind: TurnStatusKind; label: string; detail: string | null }

// 当前回合的统一状态：优先显示需要用户处理或停止中的状态，其次显示 Agent 正在做的事。
export function turnStatus(input: {
  chatTurn: string | null | undefined
  running: boolean
  betweenTurns?: boolean
  stopPhase?: 'waiting' | 'slow' | 'forcing' | 'failed' | null
  pendingApprovals: number
  pendingQuestions: number
  doing?: { tool: string | null; title: string } | null
}): TurnStatus | null {
  if (input.stopPhase && input.stopPhase !== 'failed') {
    return { kind: 'stopping', label: input.stopPhase === 'forcing' ? '正在结束进程' : '正在停止', detail: null }
  }
  if (input.pendingQuestions > 0) return { kind: 'answer', label: '等待你回答', detail: null }
  if (input.pendingApprovals > 0) return { kind: 'approval', label: '等待你批准', detail: null }
  if (input.betweenTurns) return { kind: 'background', label: '后台任务运行中', detail: null }
  if (input.chatTurn === 'idle' || (!input.running && !input.chatTurn)) return null
  if (input.doing?.tool) return { kind: 'running', label: `正在执行 ${input.doing.tool}`, detail: input.doing.title }
  if (input.doing?.title) return { kind: 'running', label: '执行中', detail: input.doing.title }
  return { kind: 'thinking', label: '思考中', detail: null }
}

// 环境失败时给 Agent 的最小修复指令；只使用固定分类建议，不把原始日志或路径带进提示词。
export function environmentFixPrompt(advice: string): string {
  return advice + ' 请先核实原因，给出最小修复，并说明如何重新启动和验证。'
}

/** 仅使用本地分类后的固定文案，原始错误可能包含路径、凭据或不可信输出。 */
export function environmentAdvice(error: string): string {
  if (/EADDRINUSE|address already in use|端口.*占用/i.test(error)) {
    return '疑似端口占用。请核对项目端口和已有服务，优先复用服务或调整配置，保留其他进程。'
  }
  if (/ENOENT|command not found|找不到|不是内部或外部命令/i.test(error)) {
    return '可能缺少启动命令、依赖或工作目录。请核对项目脚本、包管理器和运行目录。'
  }
  if (/超时|无法访问|ECONNREFUSED|timeout/i.test(error)) {
    return '服务未按时响应。请核对启动日志、监听地址、端口和就绪时间。'
  }
  return '项目启动失败。请检查启动脚本、工作目录和退出原因。'
}
