import type { Conversation, Task } from '@antumi/protocol'

// 只声明收件箱真正读取的字段，测试可以构造轻量数据；完整的会话和任务结构仍然直接兼容。
export type NeedConversation = Pick<
  Conversation,
  'id' | 'title' | 'updatedAt' | 'projectGroupPath' | 'projectPaths' | 'workspacePath' | 'chat' | 'lastTurn'
>
// 收件箱只读取第一个仓库的 path；此外仍兼容完整 Task 对象。
export type NeedTask = Pick<
  Task,
  'id' | 'title' | 'status' | 'awaitingInput' | 'conversationId' | 'updatedAt'
> & {
  repos: readonly { path: string }[]
}

// “需要我”收件箱的一条提醒。任务是待验收或等回答，会话是等回答、失败或完成未读；
// 点击条目就回到对应会话，不再经过别的页面。
export type NeedsCategory = 'wait' | 'failed' | 'done'

export type NeedItem = {
  // task:<任务 id> 或 chat:<会话 id>，历史和去重都按它。
  key: string
  category: NeedsCategory
  // 任务提醒沿用任务标题；会话提醒沿用会话标题。
  source: 'task' | 'chat'
  title: string
  // 项目名只用于列表上下文，取自任务仓库或会话的第一个项目路径。
  project: string
  // 第二行：分类与状态说明。
  meta: string
  // 列表里显示的短分类，审批会显示“等待批准”而不是笼统的“等待回答”。
  label: string
  // Agent 正在等待的审批或问题；没有具体请求时为 null。
  request: string | null
  // 该提醒最近一次变化的时间，历史里已有进入时间时优先用进入时间。
  at: number
  // 状态点颜色：等待 warn，失败 bad，完成 ok。
  dot: 'warn' | 'bad' | 'ok'
  // 打开后要做的动作，作为按钮的无障碍名称。
  action: string
  conversationId: string
}

// 只取路径最后一段作为项目名；没有项目路径的会话（例如草稿）给一个明确占位。
function projectNameOf(path: string | undefined): string {
  if (!path) return '未归属项目'
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

type ConversationRequest = NonNullable<NonNullable<Conversation['chat']>['request']>

// 有具体请求时把它说清楚（审批的命令/问题标题），否则退回分类本身的说明。
function waitMeta(request: ConversationRequest | null | undefined): string {
  if (request?.kind === 'approval') return `等待批准 · ${request.title}`
  if (request) return `等待回答 · ${request.title}`
  return '等待你的回答'
}

function actionOf(category: NeedsCategory, request: ConversationRequest | null | undefined): string {
  if (category === 'wait') return request?.kind === 'approval' ? '去批准' : '去回答'
  if (category === 'failed') return '查看失败'
  return '查看结果'
}

// 分类优先级：先处理正在等的，再看失败，最后看已完成未读。
const CATEGORY_ORDER: Record<NeedsCategory, number> = { wait: 0, failed: 1, done: 2 }

export function buildNeedItems({
  conversations,
  tasks,
  unread,
  projectLabel
}: {
  conversations: readonly NeedConversation[]
  tasks: readonly NeedTask[]
  unread: readonly string[]
  // 项目显示名解析；不传时退回路径最后一段。
  projectLabel?: (path: string | undefined) => string
}): NeedItem[] {
  const nameOf = projectLabel ?? projectNameOf
  const items: NeedItem[] = []
  const conversationById = new Map(conversations.map((conversation) => [conversation.id, conversation]))
  // 任务条目已经代表过的会话；同一会话不再重复出现一条会话提醒。
  const coveredConversations = new Set<string>()

  for (const task of tasks) {
    let category: NeedsCategory
    if (task.status === 'review') category = 'done'
    else if (task.status === 'running' && task.awaitingInput) category = 'wait'
    else continue
    // 没有可返回的会话时不放进收件箱，避免出现点了没反应的条目。
    if (!task.conversationId) continue
    const conversation = conversationById.get(task.conversationId)
    const request = category === 'wait' ? conversation?.chat?.request : null
    coveredConversations.add(task.conversationId)
    items.push({
      key: `task:${task.id}`,
      category,
      source: 'task',
      title: task.title,
      project: nameOf(task.repos[0]?.path),
      meta: category === 'done' ? '待验收 · 任务' : `${waitMeta(request)} · 任务`,
      label: category === 'done' ? '待验收' : request?.kind === 'approval' ? '等待批准' : '等待回答',
      request: request?.title ?? null,
      at: task.updatedAt,
      dot: category === 'done' ? 'ok' : 'warn',
      action: actionOf(category, request),
      conversationId: task.conversationId
    })
  }

  const unreadSet = new Set(unread)
  for (const conversation of conversations) {
    if (coveredConversations.has(conversation.id)) continue
    const request = conversation.chat?.request
    let category: NeedsCategory
    if (conversation.chat?.turn === 'awaiting') category = 'wait'
    else if (conversation.lastTurn?.state === 'failed') category = 'failed'
    else if (unreadSet.has(conversation.id)) category = 'done'
    else continue
    items.push({
      key: `chat:${conversation.id}`,
      category,
      source: 'chat',
      title: conversation.title,
      project: nameOf(
        conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath
      ),
      meta:
        category === 'wait'
          ? waitMeta(request)
          : category === 'failed'
            ? '本轮失败 · 会话'
            : '已完成 · 未读',
      label:
        category === 'wait'
          ? request?.kind === 'approval'
            ? '等待批准'
            : '等待回答'
          : category === 'failed'
            ? '失败'
            : '已完成',
      request: category === 'wait' ? (request?.title ?? null) : null,
      at: conversation.updatedAt,
      dot: category === 'wait' ? 'warn' : category === 'failed' ? 'bad' : 'ok',
      action: actionOf(category, request),
      conversationId: conversation.id
    })
  }

  // 同一分类内先处理等待最久的，和 Agent 的注意力排序一致。
  return items.sort(
    (a, b) =>
      CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
      a.at - b.at ||
      a.key.localeCompare(b.key)
  )
}
