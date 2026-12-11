import { checkCleanWorktree, type Conversation, type ManagedWorktree, type Task, type WorktreeCleanBlocker } from '@antumi/protocol'

// What the panel shows of a conversation whose worktree it lists. The full Conversation fits;
// the panel only needs the title and whether it was archived.
export type WorktreeConversation = Pick<Conversation, 'id'> & {
  title?: string
  archivedAt?: number | null
}

// cleanable: a finished task's or an archived conversation's, safe to remove.
// orphaned: its task or conversation is gone, so nobody will miss the folder.
// attention: something only the user can decide on (changes, a lock, commits no ref holds).
// active: its task is under way, its conversation is open, or an agent still works there.
export type WorktreeGroupId = 'cleanable' | 'orphaned' | 'attention' | 'active'
export const WORKTREE_GROUP_ORDER: readonly WorktreeGroupId[] = ['cleanable', 'orphaned', 'attention', 'active']

export type WorktreeRow = {
  worktree: ManagedWorktree
  task: Task | null
  conversation: WorktreeConversation | null
  blocker: WorktreeCleanBlocker | null
  group: WorktreeGroupId
  // A task id whose task the client does not know. Core still has the task, so nothing may be
  // preselected: checkCleanWorktree would read it as an ownerless worktree and offer it.
  taskUnknown: boolean
  // Removing the folder loses nothing: no change, no lock, no commit only the worktree holds.
  lossless: boolean
}

export type WorktreeGroup = { id: WorktreeGroupId; rows: WorktreeRow[] }

export const WORKTREE_GROUP_LABEL: Record<WorktreeGroupId, { title: string; note: string }> = {
  cleanable: { title: '可清理', note: '任务已结束或会话已归档，删除不丢东西' },
  orphaned: { title: '残留', note: '任务或会话已删除，工作树仍在' },
  attention: { title: '需要处理', note: '有未提交改动、锁或只存在于此工作树的提交' },
  active: { title: '使用中', note: '任务进行中、会话未归档或 Agent 仍在使用' }
}

const BLOCKER_TEXT: Record<string, string> = {
  'task-active': '任务仍在进行',
  'conversation-open': '会话未归档',
  'delegation-open': '子 Agent 仍在使用',
  'worktree-in-use': 'Agent 或终端仍在使用',
  'worktree-locked': '工作树被 git 锁定',
  'worktree-unreadable': '无法读取 git 状态',
  'worktree-dirty': '还有未提交改动',
  'worktree-alone': '提交只存在于此工作树，删除会丢失',
  'task-unknown': '任务信息尚未加载，暂不提供清理',
  'worktree-not-found': '没有找到这个受管工作树',
  'worktree-failed': '清理失败',
  'git-busy': 'Git 正忙，稍后再试'
}

export function blockerText(blocker: string | null | undefined): string | null {
  return blocker ? BLOCKER_TEXT[blocker] ?? null : null
}

function blockerTone(blocker: WorktreeCleanBlocker): 'warn' | 'bad' {
  return blocker === 'worktree-alone' || blocker === 'worktree-unreadable' ? 'bad' : 'warn'
}

function byId<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]))
}

// A conversation the client knows settles whether a worktree is archived, even when the list core
// sent was read before the conversation was put away.
function withArchived(worktree: ManagedWorktree, conversation: WorktreeConversation | null): ManagedWorktree {
  // An older core's conversation may not carry archivedAt; keep what its worktree list said then.
  if (!conversation || conversation.archivedAt === undefined) return worktree
  const archived = conversation.archivedAt != null
  return worktree.conversationArchived === archived ? worktree : { ...worktree, conversationArchived: archived }
}

function groupOf(row: Omit<WorktreeRow, 'group'>): WorktreeGroupId {
  if (row.taskUnknown) return 'attention'
  // An owner still working there, or a worktree an agent or terminal still holds.
  if (
    row.blocker === 'task-active' ||
    row.blocker === 'conversation-open' ||
    row.blocker === 'delegation-open' ||
    row.blocker === 'worktree-in-use'
  ) {
    return 'active'
  }
  // Changes, a lock or commits no ref holds need the user even when the owner is gone.
  if (row.blocker) return 'attention'
  // Neither a task nor a conversation or delegation owns it: both were deleted.
  if (!row.task && !row.worktree.agentCall && row.worktree.conversationId == null) return 'orphaned'
  return 'cleanable'
}

export function worktreeRows(
  worktrees: readonly ManagedWorktree[],
  tasks: readonly Task[],
  conversations: readonly WorktreeConversation[] = []
): WorktreeRow[] {
  const tasksById = byId(tasks)
  const conversationsById = byId(conversations)
  return worktrees.map((worktree) => {
    const task = worktree.taskId ? tasksById.get(worktree.taskId) ?? null : null
    const conversation = worktree.conversationId ? conversationsById.get(worktree.conversationId) ?? null : null
    const effective = withArchived(worktree, conversation)
    const blocker = checkCleanWorktree(effective, task)
    const taskUnknown = effective.taskId !== null && task === null
    const row = { worktree: effective, task, conversation, blocker, taskUnknown, lossless: blocker === null && !taskUnknown }
    return { ...row, group: groupOf(row) }
  })
}

// Oldest first within each: the longer one has lain untouched, the likelier it is forgotten.
export function groupWorktrees(rows: readonly WorktreeRow[]): WorktreeGroup[] {
  const sorted = [...rows].sort((a, b) => a.worktree.touchedAt - b.worktree.touchedAt)
  return WORKTREE_GROUP_ORDER.map((id) => ({ id, rows: sorted.filter((row) => row.group === id) })).filter(
    (group) => group.rows.length > 0
  )
}

export type WorktreeSummary = {
  count: number
  bytes: number
  // Any size still being counted; the total shows a placeholder meanwhile.
  counting: boolean
  // Rows that may go now without losing anything.
  lossless: number
  // Rows that need the user before they can go.
  blocked: number
}

export function worktreeSummary(rows: readonly WorktreeRow[]): WorktreeSummary {
  return {
    count: rows.length,
    bytes: rows.reduce((sum, row) => sum + (row.worktree.size ?? 0), 0),
    counting: rows.some((row) => row.worktree.size === null),
    lossless: rows.filter((row) => row.lossless).length,
    blocked: rows.filter((row) => !row.lossless).length
  }
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

// A short, stable reading of how long ago git last touched the worktree.
export function timeAgo(at: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months} 个月前`
  return `${Math.floor(months / 12)} 年前`
}

export type WorktreeState = { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }

// What stands out about a worktree: why it is kept, or how its commits stand.
// A branch's unmerged commits are not a blocker: removing the folder keeps the branch.
export function worktreeState({ worktree }: Pick<WorktreeRow, 'worktree'>): WorktreeState {
  if (worktree.changes === null) {
    return { text: worktree.repo === null ? '找不到它所属的仓库' : '无法读取 git 状态', tone: 'bad' }
  }
  if (worktree.inUse) return { text: 'Agent 或终端仍在使用', tone: 'warn' }
  if (worktree.changes > 0) return { text: `${worktree.changes} 个未提交改动`, tone: 'warn' }
  if (worktree.alone) return { text: '提交只存在于此工作树，删除会丢失', tone: 'bad' }
  if (worktree.locked) return { text: '工作树被 git 锁定', tone: 'warn' }
  if (worktree.planning) return { text: '只读规划检出', tone: 'neutral' }
  if (worktree.pullRequest?.state === 'merged') {
    return { text: `PR #${worktree.pullRequest.number} 已合并`, tone: 'ok' }
  }
  if (worktree.unmerged) {
    const { count, into } = worktree.unmerged
    return count > 0
      ? { text: `${count} 个提交未合入 ${into}（分支保留）`, tone: 'neutral' }
      : { text: `已合入 ${into}`, tone: 'neutral' }
  }
  return { text: '无未提交改动', tone: 'ok' }
}

export function rowState(row: WorktreeRow): WorktreeState {
  if (row.taskUnknown) return { text: BLOCKER_TEXT['task-unknown'] ?? '', tone: 'warn' }
  if (row.blocker) {
    return { text: blockerText(row.blocker) ?? row.blocker, tone: blockerTone(row.blocker) }
  }
  return worktreeState(row)
}

export type CleanRefusal = { path: string; reason: string }
export type CleanPlan = {
  // Paths the UI may send to core: only those that lose nothing.
  allowed: string[]
  // Selected paths that became unsafe after the list was read, with why.
  refused: CleanRefusal[]
}

// The one gate between a selection and core's clean call. When no selection is given, every
// lossless row is chosen, which is what the panel pre-selects.
export function cleanPlan(rows: readonly WorktreeRow[], selected?: Iterable<string>): CleanPlan {
  const wanted = selected ? new Set(selected) : null
  const allowed: string[] = []
  const refused: CleanRefusal[] = []
  for (const row of rows) {
    const path = row.worktree.path
    if (wanted && !wanted.has(path)) continue
    if (row.lossless) {
      allowed.push(path)
      continue
    }
    // With no selection, blocked rows are simply not chosen; with one, say why they were refused.
    if (wanted) refused.push({ path, reason: row.taskUnknown ? 'task-unknown' : row.blocker ?? 'worktree-failed' })
  }
  return { allowed, refused }
}
