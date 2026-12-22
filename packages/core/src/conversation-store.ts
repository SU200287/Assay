import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { AgentKind, AgentProfile, ChatContextUse, Conversation, ConversationChannel, ConversationMessage, ConversationStage, Goal, GoalBlocker, MessageFeedback, ProviderRoute, TaskSource } from '@antumi/protocol'
import { isSqliteBusy } from './sqlite-busy'

const lastEnded = (column: string) => `(SELECT ${column} FROM conversation_stages
  WHERE conversation_id = conversations.id AND ended_at IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1)`
const WorkspacePreparation = z.object({
  projects: z.array(z.string()), branch: z.string().optional(), worktree: z.boolean().default(true),
  worktrees: z.array(z.object({ topLevel: z.string(), dir: z.string() })).optional()
})
export type WorkspacePreparation = z.infer<typeof WorkspacePreparation>

const SELECT = `SELECT id, title, title_locked AS titleLocked, agent, surface, workspace_path AS workspacePath,
  project_paths AS projectPaths, project_group_path AS projectGroupPath, reference_paths AS referencePaths,
  managed_workspace AS managedWorkspace, session_id AS sessionId, created_at AS createdAt,
  updated_at AS updatedAt, ${lastEnded('exit_code')} AS lastExitCode, ${lastEnded('ended_at')} AS lastExitAt,
  (SELECT plan_only FROM conversation_stages WHERE conversation_id = conversations.id ORDER BY started_at DESC, rowid DESC LIMIT 1) AS planOnly,
  task_id AS taskId, pinned_at AS pinnedAt, archived_at AS archivedAt, settled_at AS settledAt,
  snoozed_until AS snoozedUntil, auto_settle_disabled AS autoSettleDisabled, routine_id AS routineId, forked_from_id AS forkedFromId,
  discussion_id AS discussionId, squad_run_id AS squadRunId, workspace_read_only AS workspaceReadOnly, read_only_by_instruction AS readOnlyByInstruction, helper_of AS helperOf, source,
  agent_profile AS profile, parent_conversation_id AS parentConversationId, agent_call_id AS agentCallId,
  model_provider AS modelProvider, auto_investigation_id AS autoInvestigationId, channel,
  (SELECT context_usage FROM conversation_stages WHERE conversation_id = conversations.id ORDER BY started_at DESC, rowid DESC LIMIT 1) AS context
  FROM conversations`
const STAGE_SELECT = `SELECT id, conversation_id AS conversationId, agent, provider_session_id AS providerSessionId,
  session_id AS sessionId, received_sequence AS receivedSequence, started_at AS startedAt,
  ended_at AS endedAt, exit_code AS exitCode, plan_only AS planOnly, provider_route AS route, account, backend,
  workspace_path AS workspacePath, rewound_at AS rewoundAt, context_cleared_at AS contextClearedAt,
  launch_pending_at AS launchPendingAt FROM conversation_stages`
const MESSAGE_SELECT = `SELECT sequence, conversation_id AS conversationId, stage_id AS stageId,
  role, agent, text, event_key AS eventKey, complete, created_at AS createdAt FROM conversation_messages`

// A model and effort name one agent's catalog, and an account one agent's accounts, so each agent
// keeps its own; the permission mode and the bypass allowance are the conversation's.
const AgentChoice = z.object({ model: z.string().optional(), effort: z.string().optional(), account: z.string().optional() })
const ChatOptions = z.object({
  permissionMode: z.string().optional(),
  providerExplicit: z.boolean().optional(),
  allowBypass: z.boolean().optional()
}).and(z.partialRecord(AgentKind, AgentChoice)).catch({})
export type ChatOptions = z.infer<typeof ChatOptions>

// A worktree cleaned while its conversation was archived: where it was, the repo it is laid out
// from again, and what it had checked out, its branch or else the commit.
const CleanedWorktree = z.object({ dir: z.string(), repo: z.string(), branch: z.string().nullable(), head: z.string() })
export type CleanedWorktree = z.infer<typeof CleanedWorktree>

// A session an agent ran outside Antumi, as it was imported: through its record of this time, from
// its file as it stood at the other.
const SessionImport = z.object({ agent: AgentKind, sessionId: z.string(), conversationId: z.string(), importedThrough: z.number(), sourceModifiedAt: z.number() })
export type SessionImport = z.infer<typeof SessionImport>
const ImportedItem = z.object({ key: z.string(), stageId: z.string().nullable(), fingerprint: z.string() })
export type ImportedItem = z.infer<typeof ImportedItem>

// An unreadable source is dropped rather than losing the conversation with it.
function source(raw: unknown): TaskSource | null {
  return parsedJson(raw, TaskSource)
}

function parsedJson<T>(raw: unknown, schema: z.ZodType<T>): T | null {
  if (typeof raw !== 'string') return null
  try {
    return schema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

function conversation(row: Record<string, unknown>): Conversation {
  const { lastExitCode, lastExitAt, ...rest } = row
  const references: unknown = JSON.parse(String(row.referencePaths ?? '[]'))
  return Conversation.parse({ ...rest, context: parsedJson(row.context, ChatContextUse), profile: parsedJson(row.profile, AgentProfile), source: source(row.source), channel: parsedJson(row.channel, ConversationChannel), projectPaths: JSON.parse(String(row.projectPaths)),
    projectGroupPath: row.projectGroupPath ?? undefined, referencePaths: Array.isArray(references) && references.length ? references : undefined,
    titleLocked: Boolean(row.titleLocked), managedWorkspace: Boolean(row.managedWorkspace), planOnly: Boolean(row.planOnly), workspaceReadOnly: Boolean(row.workspaceReadOnly), readOnlyByInstruction: Boolean(row.readOnlyByInstruction),
    autoSettleDisabled: Boolean(row.autoSettleDisabled),
    lastExit: lastExitAt === null ? null : { code: lastExitCode, at: lastExitAt } })
}
// An unreadable route is kept as an unknown provider's rather than as the agent's own account, so
// a session opened on it is never resumed elsewhere.
const UNREADABLE_ROUTE: ProviderRoute = { providerId: 'unreadable', name: '', wire: 'anthropic', baseUrl: '', anthropic: null, key: 'unreadable', models: [], defaultModel: '', smallModel: '' }

function stage(row: Record<string, unknown>): ConversationStage {
  const route = row.route == null ? null : parsedJson(row.route, ProviderRoute) ?? UNREADABLE_ROUTE
  return ConversationStage.parse({ ...row, planOnly: Boolean(row.planOnly), route })
}
function message(row: Record<string, unknown>): ConversationMessage {
  return ConversationMessage.parse({ ...row, complete: Boolean(row.complete) })
}
function goal(row: Record<string, unknown>): Goal {
  return Goal.parse({
    id: row.id,
    conversationId: row.conversation_id,
    objective: row.objective,
    phase: row.phase,
    blocker: parsedJson(row.blocker, GoalBlocker),
    revision: Number(row.revision),
    maxGoalRounds: Number(row.max_goal_rounds),
    roundsStarted: Number(row.rounds_started),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  })
}
function feedbackRow(row: Record<string, unknown>): MessageFeedback {
  return MessageFeedback.parse({
    conversationId: row.conversation_id,
    stageId: row.stage_id,
    itemId: row.item_id,
    rating: row.rating,
    category: row.category ?? null,
    note: row.note ?? null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  })
}

export class ConversationStore {
  private readonly db: DatabaseSync
  private readonly pendingChatOffsets = new Map<string, number>()
  private chatOffsetRetry: NodeJS.Timeout | null = null

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
    // Long-running goals: one current goal per conversation, kept apart from the conversation row
    // so a goal's revisions and round counter never rewrite the conversation itself.
    this.db.exec(`CREATE TABLE IF NOT EXISTS goals (
      conversation_id TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      objective TEXT NOT NULL,
      phase TEXT NOT NULL,
      blocker TEXT,
      revision INTEGER NOT NULL,
      max_goal_rounds INTEGER NOT NULL,
      rounds_started INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`)
    // Feedback on finalized assistant replies: one row per (conversation, stage, item), kept out
    // of the conversation log and never sent to the agent.
    this.db.exec(`CREATE TABLE IF NOT EXISTS message_feedback (
      conversation_id TEXT NOT NULL,
      stage_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      rating TEXT NOT NULL,
      category TEXT,
      note TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, stage_id, item_id)
    )`)
    // Columns added after TaskStore created the table. Each ALTER keeps every existing row: a
    // missing lifecycle value reads as the default (not settled, awake, auto-settle on).
    try {
      const columns = this.db.prepare('PRAGMA table_info(conversations)').all() as Array<{ name?: unknown }>
      const present = new Set(columns.map((column) => String(column.name)))
      const add = (name: string, sql: string) => {
        if (!present.has(name)) this.db.exec(sql)
      }
      add('surface', "ALTER TABLE conversations ADD COLUMN surface TEXT NOT NULL DEFAULT 'chat'")
      add('settled_at', 'ALTER TABLE conversations ADD COLUMN settled_at INTEGER')
      add('snoozed_until', 'ALTER TABLE conversations ADD COLUMN snoozed_until INTEGER')
      add('auto_settle_disabled', 'ALTER TABLE conversations ADD COLUMN auto_settle_disabled INTEGER NOT NULL DEFAULT 0')
    } catch {
      // The table is created by TaskStore's migrations; leave a database that lacks it alone.
    }
  }

  close(): void {
    if (this.chatOffsetRetry) clearTimeout(this.chatOffsetRetry)
    this.db.close()
  }

  // ---------------------------------------------------------------------------------------------
  // Conversation goals

  getGoal(conversationId: string): Goal | null {
    const row = this.db.prepare('SELECT * FROM goals WHERE conversation_id = ?').get(conversationId) as Record<string, unknown> | undefined
    return row ? goal(row) : null
  }

  saveGoal(goal: Goal): void {
    this.db.prepare(`INSERT INTO goals
      (conversation_id, id, objective, phase, blocker, revision, max_goal_rounds, rounds_started, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        id = excluded.id,
        objective = excluded.objective,
        phase = excluded.phase,
        blocker = excluded.blocker,
        revision = excluded.revision,
        max_goal_rounds = excluded.max_goal_rounds,
        rounds_started = excluded.rounds_started,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at`).run(
      goal.conversationId,
      goal.id,
      goal.objective,
      goal.phase,
      goal.blocker === null ? null : JSON.stringify(goal.blocker),
      goal.revision,
      goal.maxGoalRounds,
      goal.roundsStarted,
      goal.createdAt,
      goal.updatedAt
    )
  }

  deleteGoal(conversationId: string): void {
    this.db.prepare('DELETE FROM goals WHERE conversation_id = ?').run(conversationId)
  }

  listGoals(): Goal[] {
    return (this.db.prepare('SELECT * FROM goals').all() as Record<string, unknown>[]).map(goal)
  }

  // ---------------------------------------------------------------------------------------------
  // Assistant message feedback

  listFeedback(conversationId: string): MessageFeedback[] {
    return (this.db.prepare('SELECT * FROM message_feedback WHERE conversation_id = ? ORDER BY created_at').all(conversationId) as Record<string, unknown>[]).map(feedbackRow)
  }

  getFeedback(conversationId: string, stageId: string, itemId: string): MessageFeedback | null {
    const row = this.db.prepare('SELECT * FROM message_feedback WHERE conversation_id = ? AND stage_id = ? AND item_id = ?').get(conversationId, stageId, itemId) as Record<string, unknown> | undefined
    return row ? feedbackRow(row) : null
  }

  saveFeedback(feedback: MessageFeedback): void {
    this.db.prepare(`INSERT INTO message_feedback
      (conversation_id, stage_id, item_id, rating, category, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id, stage_id, item_id) DO UPDATE SET
        rating = excluded.rating,
        category = excluded.category,
        note = excluded.note,
        updated_at = excluded.updated_at`).run(
      feedback.conversationId,
      feedback.stageId,
      feedback.itemId,
      feedback.rating,
      feedback.category,
      feedback.note,
      feedback.createdAt,
      feedback.updatedAt
    )
  }

  deleteFeedback(conversationId: string, stageId: string, itemId: string): void {
    this.db.prepare('DELETE FROM message_feedback WHERE conversation_id = ? AND stage_id = ? AND item_id = ?').run(conversationId, stageId, itemId)
  }

  deleteConversationFeedback(conversationId: string): void {
    this.db.prepare('DELETE FROM message_feedback WHERE conversation_id = ?').run(conversationId)
  }

  list(): Conversation[] {
    return this.db.prepare(`${SELECT} ORDER BY updated_at DESC`).all().map(conversation)
  }

  // Those opened for an issue themselves, not through a task.
  ofIssues(): Conversation[] {
    return this.db.prepare(`${SELECT} WHERE source IS NOT NULL AND task_id IS NULL ORDER BY updated_at DESC`).all().map(conversation)
  }

  helper(parentId: string): Conversation | null {
    const row = this.db.prepare(`${SELECT} WHERE helper_of = ?`).get(parentId)
    return row ? conversation(row) : null
  }

  // The members a conversation delegated to, or every delegated member.
  children(parentId?: string): Conversation[] {
    const rows = parentId ? this.db.prepare(`${SELECT} WHERE parent_conversation_id = ?`).all(parentId)
      : this.db.prepare(`${SELECT} WHERE parent_conversation_id IS NOT NULL`).all()
    return rows.map(conversation)
  }

  byTask(taskId: string): Conversation | null {
    const row = this.db.prepare(`${SELECT} WHERE task_id = ? ORDER BY created_at DESC LIMIT 1`).get(taskId)
    return row ? conversation(row) : null
  }

  get(id: string): Conversation | null {
    const row = this.db.prepare(`${SELECT} WHERE id = ?`).get(id)
    return row ? conversation(row) : null
  }

  create(
    agent: AgentKind,
    workspacePath: string,
    projectPaths: readonly string[],
    id: string = randomUUID(),
    projectStarts: Record<string, string> = {},
    task: { id: string; title: string } | null = null,
    // The routine whose run opens it, with the title it is named for good: a routine's
    // conversation is never named after its first message, which is the standing instruction.
    routine: { id: string; title: string } | null = null,
    // The group chat it is a member's part of, likewise named for good.
    discussion: { id: string; title: string } | null = null,
    helperOf: string | null = null,
    investigation: { source: TaskSource; title: string; automaticId?: string } | null = null,
    projectGroupPath: string | null = null
  ): Conversation {
    const now = this.now()
    // A task's conversation is named after it for good: its title is the task's.
    const named = task ?? routine ?? discussion ?? investigation ?? (helperOf ? { title: '小助手' } : null)
    this.db.prepare(`INSERT INTO conversations
      (id, title, title_locked, agent, workspace_path, project_paths, project_starts, managed_workspace, task_id, routine_id, discussion_id, helper_of, created_at, updated_at, source, auto_investigation_id, project_group_path)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, named?.title ?? '新会话', Number(named !== null), agent, workspacePath, JSON.stringify(projectPaths), JSON.stringify(projectStarts),
      Number(projectPaths.length === 0), task?.id ?? null, routine?.id ?? null, discussion?.id ?? null, helperOf, now, now,
      investigation ? JSON.stringify({ ...investigation.source, title: investigation.title }) : null, investigation?.automaticId ?? null, projectGroupPath)
    return this.get(id)!
  }

  setSurface(id: string, surface: 'chat' | 'terminal'): Conversation {
    this.db.prepare('UPDATE conversations SET surface = ? WHERE id = ?').run(surface, id)
    return this.get(id)!
  }

  setProfile(id: string, profile: AgentProfile, parentId: string | null = null, callId: string | null = null): void {
    this.db.prepare('UPDATE conversations SET agent_profile = ?, parent_conversation_id = ?, agent_call_id = ? WHERE id = ?').run(JSON.stringify(profile), parentId, callId, id)
  }

  // A squad's read-only member is told to read, not fenced: it works in its run's mode.
  setSquad(id: string, runId: string | null, readOnly: boolean): void {
    this.db.prepare('UPDATE conversations SET squad_run_id = ?, workspace_read_only = ?, read_only_by_instruction = ? WHERE id = ?').run(runId, Number(readOnly), Number(readOnly), id)
  }

  // Marks it as opened for a chat platform's asker, for good.
  setChannel(id: string, channel: ConversationChannel): void {
    this.db.prepare('UPDATE conversations SET channel = ? WHERE id = ?').run(JSON.stringify(channel), id)
  }

  setWorkspaceReadOnly(id: string, readOnly: boolean, byInstruction = false): void {
    this.db.prepare('UPDATE conversations SET workspace_read_only = ?, read_only_by_instruction = ? WHERE id = ?').run(Number(readOnly), Number(readOnly && byInstruction), id)
  }

  setSource(id: string, issue: TaskSource): void {
    this.db.prepare('UPDATE conversations SET source = ? WHERE id = ?').run(JSON.stringify(issue), id)
  }

  // Once, as it is created: a conversation stays on the provider it was started on.
  setModelProvider(id: string, providerId: string | null): void {
    this.db.prepare('UPDATE conversations SET model_provider = ? WHERE id = ?').run(providerId, id)
  }

  setForkedFrom(id: string, sourceId: string): void {
    this.db.prepare('UPDATE conversations SET forked_from_id = ? WHERE id = ?').run(sourceId, id)
  }

  // The conversations a routine opened, once the routine is gone, are the user's like any other:
  // they go back to the list. Returns the ones changed.
  clearRoutine(routineId: string): Conversation[] {
    const ids = this.db.prepare('SELECT id FROM conversations WHERE routine_id = ?').all(routineId).map((row) => String(row.id))
    this.db.prepare('UPDATE conversations SET routine_id = NULL WHERE routine_id = ?').run(routineId)
    return ids.flatMap((id) => this.get(id) ?? [])
  }

  // Where a task's agent works changes between stages: its projects while it only plans, its
  // worktrees once it runs.
  moveWorkspace(id: string, workspacePath: string, projectPaths: readonly string[], referencePaths: readonly string[] = []): Conversation {
    this.db.prepare('UPDATE conversations SET workspace_path = ?, project_paths = ?, managed_workspace = ?, reference_paths = ? WHERE id = ?')
      .run(workspacePath, JSON.stringify(projectPaths), Number(projectPaths.length === 0), JSON.stringify(referencePaths), id)
    return this.get(id)!
  }

  addProject(id: string, oldWorkspace: string, project: string, head: string | null): void {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE conversation_stages SET workspace_path = ? WHERE conversation_id = ? AND workspace_path IS NULL').run(oldWorkspace, id)
      this.moveWorkspace(id, project, [project])
      if (head) this.setProjectStart(id, project, head)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // Folders the agent may read but never edit (Conversation.referencePaths).
  setReferencePaths(id: string, referencePaths: readonly string[]): void {
    this.db.prepare('UPDATE conversations SET reference_paths = ? WHERE id = ?').run(JSON.stringify(referencePaths), id)
  }

  workspacePreparation(id: string): WorkspacePreparation | null {
    const row = this.db.prepare('SELECT workspace_preparation AS value FROM conversations WHERE id = ?').get(id)
    return row?.value ? WorkspacePreparation.parse(JSON.parse(String(row.value))) : null
  }

  setWorkspacePreparation(id: string, plan: WorkspacePreparation | null): void {
    this.db.prepare('UPDATE conversations SET workspace_preparation = ? WHERE id = ?').run(plan ? JSON.stringify(plan) : null, id)
  }

  // Empty for a conversation created before these were recorded.
  projectStarts(id: string): Record<string, string> {
    return this.stringMap(id, 'project_starts')
  }

  // A project's changes count from here on, as after the user switched its branch.
  setProjectStart(id: string, projectPath: string, head: string): void {
    this.db.prepare('UPDATE conversations SET project_starts = ? WHERE id = ?')
      .run(JSON.stringify({ ...this.projectStarts(id), [projectPath]: head }), id)
  }

  // The branch each project was switched to since the agent was last told, by project path.
  switchedBranches(id: string): Record<string, string> {
    return this.stringMap(id, 'switched_branches')
  }

  setSwitchedBranches(id: string, branches: Record<string, string>): void {
    this.db.prepare('UPDATE conversations SET switched_branches = ? WHERE id = ?').run(JSON.stringify(branches), id)
  }

  cleanedWorktrees(id: string): CleanedWorktree[] {
    const row = this.db.prepare('SELECT cleaned_worktrees AS value FROM conversations WHERE id = ?').get(id)
    return parsedJson(row?.value, z.array(CleanedWorktree).catch([])) ?? []
  }

  // One cleaned again replaces what was recorded for its folder.
  addCleanedWorktree(id: string, worktree: CleanedWorktree): void {
    this.setCleanedWorktrees(id, [...this.cleanedWorktrees(id).filter((each) => each.dir !== worktree.dir), worktree])
  }

  setCleanedWorktrees(id: string, worktrees: readonly CleanedWorktree[]): void {
    this.db.prepare('UPDATE conversations SET cleaned_worktrees = ? WHERE id = ?').run(JSON.stringify(worktrees), id)
  }

  private stringMap(id: string, column: 'project_starts' | 'switched_branches'): Record<string, string> {
    const row = this.db.prepare(`SELECT ${column} AS value FROM conversations WHERE id = ?`).get(id)
    const parsed: unknown = JSON.parse(String(row?.value ?? '{}'))
    return typeof parsed === 'object' && parsed !== null
      ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : {}
  }

  update(id: string, patch: { title?: string; titleLocked?: boolean; agent?: AgentKind; sessionId?: string | null }): Conversation {
    const entries: Array<[string, string | number | null]> = []
    if (patch.title !== undefined) entries.push(['title', patch.title])
    if (patch.titleLocked !== undefined) entries.push(['title_locked', Number(patch.titleLocked)])
    if (patch.agent !== undefined) entries.push(['agent', patch.agent])
    if (patch.sessionId !== undefined) entries.push(['session_id', patch.sessionId])
    if (entries.length) {
      this.db.prepare(`UPDATE conversations SET ${entries.map(([key]) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...entries.map(([, value]) => value), this.now(), id)
    }
    return this.get(id)!
  }

  // 记录智能体进程的挂载或退出时不动 updated_at：进程退出不是新的活动，否则一个早已中断的会话
  // 会因为在后台晚些退出而被顶到最近列表的最前面。活动时间只由真正的消息和回合推进。
  setSession(id: string, sessionId: string | null, agent?: AgentKind): Conversation {
    if (agent) this.db.prepare('UPDATE conversations SET agent = ?, session_id = ? WHERE id = ?').run(agent, sessionId, id)
    else this.db.prepare('UPDATE conversations SET session_id = ? WHERE id = ?').run(sessionId, id)
    return this.get(id)!
  }

  // Leaves updated_at alone: pinning is not activity, and would reorder the list by recency.
  setPinned(id: string, pinned: boolean): Conversation {
    this.db.prepare('UPDATE conversations SET pinned_at = ? WHERE id = ?').run(pinned ? this.now() : null, id)
    return this.get(id)!
  }

  // Leaves updated_at alone too: putting a conversation away is not activity either. Taking it out
  // is noted apart, so auto-archiving does not put it straight back.
  setArchived(id: string, archived: boolean): Conversation {
    if (archived) this.db.prepare('UPDATE conversations SET archived_at = ? WHERE id = ?').run(this.now(), id)
    else this.db.prepare('UPDATE conversations SET archived_at = NULL, restored_at = ? WHERE id = ?').run(this.now(), id)
    return this.get(id)!
  }

  // Settling takes it out of the working list and clears the pin and any snooze. updated_at is
  // left alone: triage is not activity and must not reorder the list.
  settle(id: string): Conversation {
    this.db.prepare('UPDATE conversations SET settled_at = ?, pinned_at = NULL, snoozed_until = NULL WHERE id = ?').run(this.now(), id)
    return this.get(id)!
  }

  unsettle(id: string): Conversation {
    this.db.prepare('UPDATE conversations SET settled_at = NULL WHERE id = ?').run(id)
    return this.get(id)!
  }

  // Snoozing hides it from the working list until then; it is not settled at the same time.
  snooze(id: string, until: number): Conversation {
    this.db.prepare('UPDATE conversations SET snoozed_until = ?, settled_at = NULL WHERE id = ?').run(until, id)
    return this.get(id)!
  }

  wake(id: string): Conversation {
    this.db.prepare('UPDATE conversations SET snoozed_until = NULL WHERE id = ?').run(id)
    return this.get(id)!
  }

  // A message or a continue brings it back from either settled or snoozed.
  activate(id: string): Conversation {
    this.db.prepare('UPDATE conversations SET settled_at = NULL, snoozed_until = NULL WHERE id = ?').run(id)
    return this.get(id)!
  }

  setAutoSettleDisabled(id: string, disabled: boolean): Conversation {
    this.db.prepare('UPDATE conversations SET auto_settle_disabled = ? WHERE id = ?').run(Number(disabled), id)
    return this.get(id)!
  }

  // Free conversations nobody has touched since `before`, neither by activity nor by taking them out
  // of the archive: not pinned, and not a task's, a group chat's, a squad's or a helper.
  // Lifecycle exclusions: an agent still running (a session of its own), a snooze that has not
  // ended, and one whose user turned auto-settle off. A pull request belongs to a task, and a
  // task's chat is already out of this sweep.
  idleSince(before: number): string[] {
    return this.db.prepare(`SELECT id FROM conversations WHERE archived_at IS NULL AND pinned_at IS NULL
      AND task_id IS NULL AND discussion_id IS NULL AND squad_run_id IS NULL AND helper_of IS NULL AND parent_conversation_id IS NULL AND channel IS NULL
      AND session_id IS NULL AND auto_settle_disabled = 0 AND (snoozed_until IS NULL OR snoozed_until <= ?)
      AND MAX(updated_at, COALESCE(restored_at, 0)) < ? ORDER BY updated_at`).all(this.now(), before).map((row) => String(row.id))
  }

  chatOptions(id: string): ChatOptions {
    const row = this.db.prepare('SELECT chat_options FROM conversations WHERE id = ?').get(id)
    try {
      return ChatOptions.parse(JSON.parse(String(row?.chat_options ?? '{}')))
    } catch {
      return {}
    }
  }

  setChatOptions(id: string, patch: ChatOptions): void {
    this.db.prepare('UPDATE conversations SET chat_options = ? WHERE id = ?').run(JSON.stringify({ ...this.chatOptions(id), ...patch }), id)
  }

  touch(id: string): Conversation {
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(this.now(), id)
    return this.get(id)!
  }

  bySession(sessionId: string): Conversation | null {
    const row = this.db.prepare(`${SELECT} WHERE session_id = ?`).get(sessionId)
    return row ? conversation(row) : null
  }

  stages(id: string): ConversationStage[] {
    return this.db.prepare(`${STAGE_SELECT} WHERE conversation_id = ? ORDER BY started_at, rowid`).all(id).map((row) => stage(row))
  }

  usageStages(session?: string): ConversationStage[] {
    const query = this.db.prepare(`${STAGE_SELECT}${session === undefined ? '' : ' WHERE provider_session_id = ?'} ORDER BY started_at, rowid`)
    return (session === undefined ? query.all() : query.all(session)).map((row) => stage(row))
  }

  activeStage(id: string): ConversationStage | null {
    const row = this.db.prepare(`${STAGE_SELECT} WHERE conversation_id = ? AND ended_at IS NULL ORDER BY rowid DESC LIMIT 1`).get(id)
    return row ? stage(row) : null
  }

  latestStage(id: string, agent: AgentKind): ConversationStage | null {
    const row = this.db.prepare(`${STAGE_SELECT} WHERE conversation_id = ? AND agent = ? ORDER BY rowid DESC LIMIT 1`).get(id, agent)
    return row ? stage(row) : null
  }

  // The agent's newest chat stage in any conversation on its own account.
  latestChatStage(agent: AgentKind): ConversationStage | null {
    const row = this.db.prepare(`${STAGE_SELECT} WHERE agent = ? AND provider_route IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1`).get(agent)
    return row ? stage(row) : null
  }

  // The agent's newest chat stages across accounts and providers, for reusing observed model efforts.
  recentChatStages(agent: AgentKind, limit = 10): ConversationStage[] {
    return this.db.prepare(`${STAGE_SELECT} WHERE agent = ? ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(agent, limit).map((row) => stage(row))
  }

  stage(id: string): ConversationStage | null {
    const row = this.db.prepare(`${STAGE_SELECT} WHERE id = ?`).get(id)
    return row ? stage(row) : null
  }

  startStage(conversationId: string, agent: AgentKind, providerSessionId: string | null, receivedSequence: number, id: string = randomUUID(), planOnly = false, route: ProviderRoute | null = null, account: string | null = null, backend: string | null = null, workspacePath: string | null = null): ConversationStage {
    this.db.prepare(`INSERT INTO conversation_stages
      (id, conversation_id, agent, provider_session_id, received_sequence, started_at, plan_only, provider_route, account, backend, workspace_path)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, conversationId, agent, providerSessionId, receivedSequence, this.now(), Number(planOnly), route ? JSON.stringify(route) : null, account, backend, workspacePath)
    return this.stage(id)!
  }


  // How far a chat stage's output has been read, counted like the daemon's offsets.
  chatOffset(id: string): number {
    const saved = Number(this.db.prepare('SELECT chat_offset FROM conversation_stages WHERE id = ?').get(id)?.chat_offset ?? 0)
    return Math.max(saved, this.pendingChatOffsets.get(id) ?? 0)
  }

  setChatOffset(id: string, offset: number): void {
    const end = Math.max(offset, this.pendingChatOffsets.get(id) ?? 0)
    try {
      this.writeChatOffset(id, end)
      this.pendingChatOffsets.delete(id)
    } catch (error) {
      if (!isSqliteBusy(error)) throw error
      this.pendingChatOffsets.set(id, end)
      if (!this.chatOffsetRetry) this.retryChatOffsets()
    }
  }

  private writeChatOffset(id: string, offset: number): void {
    this.db.prepare('UPDATE conversation_stages SET chat_offset = MAX(chat_offset, ?) WHERE id = ?').run(offset, id)
  }

  private retryChatOffsets(): void {
    this.chatOffsetRetry = setTimeout(() => {
      this.chatOffsetRetry = null
      for (const [id, offset] of this.pendingChatOffsets) {
        try {
          this.writeChatOffset(id, offset)
        } catch (error) {
          if (isSqliteBusy(error)) {
            this.retryChatOffsets()
            break
          }
          console.error('[antumi-core] saving chat output progress failed:', error)
        }
        this.pendingChatOffsets.delete(id)
      }
    }, 1000).unref()
  }

  setStageContext(id: string, context: ChatContextUse | null): boolean {
    const value = JSON.stringify(context)
    return this.db.prepare('UPDATE conversation_stages SET context_usage = ? WHERE id = ? AND context_usage IS NOT ?')
      .run(value, id, value).changes > 0
  }

  // SQL NULL has not been rebuilt yet; JSON null has been read and has no reported usage.
  missingContextStages(): ConversationStage[] {
    return this.db.prepare(`${STAGE_SELECT} WHERE context_usage IS NULL AND id = (
      SELECT latest.id FROM conversation_stages latest WHERE latest.conversation_id = conversation_stages.conversation_id
      ORDER BY latest.started_at DESC, latest.rowid DESC LIMIT 1
    )`).all().map(stage)
  }

  markLaunchPending(id: string, at: number | null): void {
    this.db.prepare('UPDATE conversation_stages SET launch_pending_at = ? WHERE id = ?').run(at, id)
  }

  pendingLaunch(id: string): { stage: ConversationStage; at: number } | null {
    const row = this.db.prepare(`${STAGE_SELECT} WHERE conversation_id = ? AND launch_pending_at IS NOT NULL`).get(id)
    return row ? { stage: stage(row), at: Number(row.launchPendingAt) } : null
  }

  attachStage(id: string, sessionId: string): void {
    this.db.prepare('UPDATE conversation_stages SET session_id = ? WHERE id = ?').run(sessionId, id)
  }

  deleteStage(id: string): void {
    this.db.prepare('DELETE FROM conversation_stages WHERE id = ?').run(id)
  }

  // What the stage showed from `at` on was taken back by an edit of the user's message there.
  rewindStage(id: string, at: number): void {
    this.db.prepare('UPDATE conversation_stages SET rewound_at = ? WHERE id = ?').run(at, id)
  }

  // /clear 结束该 stage 的上下文并清空刻度：下一次启动从全新的 provider 会话开始。
  markStageContextCleared(id: string, at: number): void {
    this.db.prepare("UPDATE conversation_stages SET context_cleared_at = ?, context_usage = 'null' WHERE id = ?").run(at, id)
  }

  deleteMessages(stageId: string, eventKeys: readonly string[]): void {
    const remove = this.db.prepare('DELETE FROM conversation_messages WHERE stage_id = ? AND event_key = ?')
    for (const key of eventKeys) remove.run(stageId, key)
  }

  endStage(id: string, exitCode: number | null): void {
    this.db.prepare(`UPDATE conversation_stages SET ended_at = ?, exit_code = ?,
      received_sequence = (SELECT COALESCE(MAX(sequence), 0) FROM conversation_messages WHERE conversation_id = conversation_stages.conversation_id)
      WHERE id = ? AND ended_at IS NULL`).run(this.now(), exitCode, id)
  }

  setProviderSession(id: string, providerSessionId: string): void {
    this.db.prepare('UPDATE conversation_stages SET provider_session_id = ? WHERE id = ?').run(providerSessionId, id)
  }

  // When the conversation last stored a user/assistant message; null before any. Used for the
  // agent start note's elapsed time.
  lastMessageAt(conversationId: string): number | null {
    const row = this.db.prepare('SELECT created_at AS createdAt FROM conversation_messages WHERE conversation_id = ? ORDER BY sequence DESC LIMIT 1').get(conversationId) as { createdAt?: unknown } | undefined
    return row ? Number(row.createdAt) : null
  }

  messages(id: string, after = 0): ConversationMessage[] {
    return this.db.prepare(`${MESSAGE_SELECT} WHERE conversation_id = ? AND sequence > ? ORDER BY sequence`).all(id, after).map(message)
  }

  // The latest matching message per conversation: SQLite takes the bare text column from the
  // row holding MAX(sequence). lower() folds only ASCII, which CJK text does not need.
  searchMessages(query: string, includeTasks: boolean, includeDelegates: boolean): Array<{ conversationId: string; text: string; stageId: string; eventKey: string }> {
    return this.db.prepare(`SELECT conversation_id AS conversationId, text, stage_id AS stageId, event_key AS eventKey, MAX(sequence) AS sequence
      FROM conversation_messages WHERE instr(lower(text), lower(?)) > 0
      AND conversation_id IN (SELECT id FROM conversations WHERE (task_id IS NULL OR ?) AND discussion_id IS NULL AND squad_run_id IS NULL AND helper_of IS NULL AND (parent_conversation_id IS NULL OR ?) AND channel IS NULL) GROUP BY conversation_id ORDER BY MAX(sequence) DESC LIMIT 200`)
      .all(query, includeTasks ? 1 : 0, includeDelegates ? 1 : 0).map((row) => ({ conversationId: String(row.conversationId), text: String(row.text), stageId: String(row.stageId), eventKey: String(row.eventKey) }))
  }

  // Newest matching messages across visible conversations, a bounded window at a time. Sequence is
  // the keyset cursor: pass the oldest examined row back as `before` to go on older. This is the
  // scan-bounded alternative to FTS5, which Node's built-in SQLite does not ship.
  searchMessagesPage(query: string, options: { includeTasks?: boolean; includeDelegates?: boolean; before?: number; limit?: number }): {
    rows: Array<{ sequence: number; conversationId: string; stageId: string; role: string; text: string; eventKey: string; createdAt: number }>
    nextCursor: number | null
    truncated: boolean
  } {
    const needle = query.trim().toLowerCase()
    if (!needle) return { rows: [], nextCursor: null, truncated: false }
    const page = Math.max(1, Math.min(options.limit ?? 50, 50))
    const window = 2000
    const maxScanned = 20_000
    let cursor = options.before ?? Number.MAX_SAFE_INTEGER
    let scanned = 0
    const rows: Array<{ sequence: number; conversationId: string; stageId: string; role: string; text: string; eventKey: string; createdAt: number }> = []
    for (;;) {
      const batch = this.db.prepare(`SELECT sequence, conversation_id AS conversationId, stage_id AS stageId, role, text, event_key AS eventKey, created_at AS createdAt
        FROM conversation_messages WHERE sequence < ?
        AND conversation_id IN (SELECT id FROM conversations WHERE (task_id IS NULL OR ?) AND discussion_id IS NULL AND squad_run_id IS NULL AND helper_of IS NULL AND (parent_conversation_id IS NULL OR ?) AND channel IS NULL)
        ORDER BY sequence DESC LIMIT ?`)
        .all(cursor, options.includeTasks ? 1 : 0, options.includeDelegates ? 1 : 0, window)
      if (!batch.length) return { rows, nextCursor: null, truncated: false }
      for (const raw of batch) {
        const row = {
          sequence: Number(raw.sequence),
          conversationId: String(raw.conversationId),
          stageId: String(raw.stageId),
          role: String(raw.role),
          text: String(raw.text),
          eventKey: String(raw.eventKey),
          createdAt: Number(raw.createdAt)
        }
        scanned += 1
        cursor = row.sequence
        if (!row.text.toLowerCase().includes(needle)) continue
        rows.push(row)
        if (rows.length >= page) return { rows, nextCursor: cursor, truncated: false }
      }
      if (batch.length < window) return { rows, nextCursor: null, truncated: false }
      if (scanned >= maxScanned) return { rows, nextCursor: cursor, truncated: true }
    }
  }

  hasProviderMessages(conversationId: string, providerSessionId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM conversation_messages m JOIN conversation_stages s ON s.id = m.stage_id
      WHERE m.conversation_id = ? AND s.provider_session_id = ? LIMIT 1`).get(conversationId, providerSessionId) !== undefined
  }

  maxSequence(id: string): number {
    return Number(this.db.prepare('SELECT MAX(sequence) AS sequence FROM conversation_messages WHERE conversation_id = ?').get(id)?.sequence ?? 0)
  }

  titleProgress(id: string): { sequence: number; rounds: number } {
    const row = this.db.prepare('SELECT title_sequence, title_rounds FROM conversations WHERE id = ?').get(id)
    return { sequence: Number(row?.title_sequence ?? 0), rounds: Number(row?.title_rounds ?? 0) }
  }

  claimTitleRound(id: string, sequence: number): boolean {
    return this.db.prepare(`UPDATE conversations SET title_sequence = ?, title_rounds = title_rounds + 1
      WHERE id = ? AND title_sequence < ?`).run(sequence, id, sequence).changes > 0
  }

  // Naming in the background is not new activity and must not reorder conversations.
  setGeneratedTitle(id: string, title: string): Conversation | null {
    const result = this.db.prepare('UPDATE conversations SET title = ? WHERE id = ? AND title_locked = 0 AND archived_at IS NULL').run(title, id)
    return result.changes ? this.get(id) : null
  }

  addMessage(value: Omit<ConversationMessage, 'sequence' | 'createdAt'>): ConversationMessage | null {
    const result = this.db.prepare(`INSERT OR IGNORE INTO conversation_messages
      (conversation_id, stage_id, role, agent, text, event_key, complete, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(value.conversationId, value.stageId, value.role, value.agent, value.text, value.eventKey, Number(value.complete), this.now())
    if (result.changes === 0) return null
    const row = this.db.prepare(`${MESSAGE_SELECT} WHERE sequence = ?`).get(Number(result.lastInsertRowid))
    return row ? message(row) : null
  }

  completePendingUsers(stageId: string): void {
    this.db.prepare(`UPDATE conversation_messages SET complete = 1
      WHERE stage_id = ? AND role = 'user' AND complete = 0`).run(stageId)
  }

  updateImportedMessage(stageId: string, eventKey: string, text: string): void {
    this.db.prepare('UPDATE conversation_messages SET text = ? WHERE stage_id = ? AND event_key = ?').run(text, stageId, eventKey)
  }

  importedItems(agent: AgentKind, sessionId: string): ImportedItem[] {
    return this.db.prepare('SELECT item_key AS key, stage_id AS stageId, fingerprint FROM session_import_items WHERE agent = ? AND session_id = ?')
      .all(agent, sessionId).map((row) => ImportedItem.parse(row))
  }

  recordImportedItems(record: SessionImport, items: readonly ImportedItem[]): void {
    const put = this.db.prepare(`INSERT INTO session_import_items (agent, session_id, item_key, conversation_id, stage_id, fingerprint)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (agent, session_id, item_key) DO UPDATE SET fingerprint = excluded.fingerprint`)
    this.db.exec('SAVEPOINT imported_items')
    try {
      for (const item of items) put.run(record.agent, record.sessionId, item.key, record.conversationId, item.stageId, item.fingerprint)
      this.db.exec('RELEASE imported_items')
    } catch (error) {
      this.db.exec('ROLLBACK TO imported_items; RELEASE imported_items')
      throw error
    }
  }

  saveImportObservation(record: SessionImport, items: readonly ImportedItem[]): void {
    this.db.prepare(`INSERT INTO session_import_observations (conversation_id, agent, session_id, before_items) VALUES (?, ?, ?, ?)
      ON CONFLICT (conversation_id) DO UPDATE SET agent = excluded.agent, session_id = excluded.session_id, before_items = excluded.before_items`)
      .run(record.conversationId, record.agent, record.sessionId, JSON.stringify(items))
  }

  importObservation(conversationId: string): ImportedItem[] | null {
    const row = this.db.prepare('SELECT before_items FROM session_import_observations WHERE conversation_id = ?').get(conversationId)
    return row ? parsedJson(row.before_items, z.array(ImportedItem)) : null
  }

  clearImportObservation(conversationId: string): void {
    this.db.prepare('DELETE FROM session_import_observations WHERE conversation_id = ?').run(conversationId)
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
  }

  // Every agent session a stage here ran or resumed, by agent: imported ones among them.
  providerSessions(): Set<string> {
    return new Set(this.db.prepare('SELECT DISTINCT agent, provider_session_id AS id FROM conversation_stages WHERE provider_session_id IS NOT NULL')
      .all().map((row) => `${String(row.agent)}:${String(row.id)}`))
  }

  // The agent sessions stages of one account ran: what is that account's own, wherever its files are kept.
  accountSessions(agent: string, account: string): string[] {
    return this.db.prepare('SELECT DISTINCT provider_session_id AS id FROM conversation_stages WHERE agent = ? AND account = ? AND provider_session_id IS NOT NULL')
      .all(agent, account).map((row) => String(row.id))
  }

  sessionImports(): SessionImport[] {
    return this.db.prepare(`SELECT agent, provider_session_id AS sessionId, conversation_id AS conversationId,
      imported_through AS importedThrough, source_modified_at AS sourceModifiedAt FROM session_imports`).all().map((row) => SessionImport.parse(row))
  }

  // Conversations in a project that were never placed under one. repo: the repository a worktree
  // that has since been cleaned belonged to, which git can no longer be asked.
  ungroupedConversations(): Array<{ id: string; cwd: string; repo?: string }> {
    return this.db.prepare(`SELECT id, workspace_path AS cwd, cleaned_worktrees AS cleaned FROM conversations
      WHERE project_group_path IS NULL AND managed_workspace = 0`).all().map((row) => {
      const cwd = String(row.cwd)
      const repo = parsedJson(row.cleaned, z.array(CleanedWorktree).catch([]))?.find((each) => each.dir === cwd)?.repo
      return { id: String(row.id), cwd, ...(repo ? { repo } : {}) }
    })
  }

  // Only where it still works in that folder and has no group yet: the folder was looked up a while ago.
  fillProjectGroup(id: string, cwd: string, projectGroupPath: string): boolean {
    return this.db.prepare(`UPDATE conversations SET project_group_path = ?
      WHERE id = ? AND workspace_path = ? AND project_group_path IS NULL`).run(projectGroupPath, id, cwd).changes !== 0
  }

  setProjectGroup(id: string, projectGroupPath: string | null): void {
    this.db.prepare('UPDATE conversations SET project_group_path = ? WHERE id = ?').run(projectGroupPath, id)
  }

  recordSessionImport(value: SessionImport): void {
    this.db.prepare(`INSERT INTO session_imports (agent, provider_session_id, conversation_id, imported_through, source_modified_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (agent, provider_session_id) DO UPDATE SET conversation_id = excluded.conversation_id,
      imported_through = excluded.imported_through, source_modified_at = excluded.source_modified_at`)
      .run(value.agent, value.sessionId, value.conversationId, value.importedThrough, value.sourceModifiedAt)
  }
}
