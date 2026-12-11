import type { AgentCall } from '@antumi/protocol'

// 编排树最多展示的调用层级（当前会话直接委派的调用算第 1 层）与节点总数。
export const MAX_ORCHESTRATION_DEPTH = 5
export const MAX_ORCHESTRATION_NODES = 200

export type CallTreeNode = {
  call: AgentCall
  children: CallTreeNode[]
}

export type CallTree = {
  nodes: CallTreeNode[]
  // 命中深度/节点上限，或数据里出现重复 id、会话环而截断时为 true。
  truncated: boolean
}

export type CallTreeLimits = {
  maxDepth: number
  maxNodes: number
}

export const DEFAULT_CALL_TREE_LIMITS: CallTreeLimits = {
  maxDepth: MAX_ORCHESTRATION_DEPTH,
  maxNodes: MAX_ORCHESTRATION_NODES
}

// 用「父会话 id → 该会话直接委派出的调用」的分层数据构建只读的 worker 树。
// 调用方的 conversationId 是下一层的父会话 id，因此可以一直向下展开到 limits.maxDepth。
// 重复调用 id 只保留第一次出现；会话 id 再次出现视为环，直接截断，保证遍历必然终止。
export function buildCallTree(
  rootConversationId: string,
  childrenByConversation: ReadonlyMap<string, readonly AgentCall[]>,
  limits: CallTreeLimits = DEFAULT_CALL_TREE_LIMITS
): CallTree {
  const seenCalls = new Set<string>()
  const visitedConversations = new Set<string>()
  let shown = 0
  let truncated = false

  function walk(conversationId: string, depth: number): CallTreeNode[] {
    if (depth > limits.maxDepth) {
      truncated = true
      return []
    }
    if (visitedConversations.has(conversationId)) {
      truncated = true
      return []
    }
    visitedConversations.add(conversationId)
    const calls = childrenByConversation.get(conversationId)
    if (!calls) return []

    const nodes: CallTreeNode[] = []
    for (const call of calls) {
      if (shown >= limits.maxNodes) {
        truncated = true
        break
      }
      if (seenCalls.has(call.id)) {
        truncated = true
        continue
      }
      seenCalls.add(call.id)
      shown += 1
      nodes.push({ call, children: walk(call.conversationId, depth + 1) })
    }
    return nodes
  }

  return { nodes: walk(rootConversationId, 1), truncated }
}
