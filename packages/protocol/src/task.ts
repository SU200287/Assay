import { z } from 'zod'
import { AgentKind } from './agent'
import { TaskImage } from './attachments'
import { ChatImage, ChatTurnState, TaskLaunchOptions, type ChatTurnActivity } from './chat'
import { SourceSnapshot, TaskSource } from './source'
import { TaskChannelSource } from './channel'

// A live delivery event, with a new identity each time the task is handed in.
export const TaskReviewNotice = z.object({ id: z.string().uuid(), taskId: z.string().uuid() })
export type TaskReviewNotice = z.infer<typeof TaskReviewNotice>

// A task opened automatically by a source's automation instead of by the user: direct start opens
// it in the matched project, investigate opens it from the automatic analysis. Kept on the task so
// the conversation keeps showing where it came from across renames and restarts.
export const TaskSourceAutomation = z.object({
  mode: z.enum(['direct', 'investigate']),
  at: z.number()
})
export type TaskSourceAutomation = z.infer<typeof TaskSourceAutomation>

// pending: not handed to an agent yet · running: an agent works on it in the task's chat
// review: handed in, and the user has not judged the result · done: the user accepted it,
// or closed the task themselves · abandoned: cancelled, the user decided not to do it (before
// redoing kept the task, a task redone was abandoned for a new one: see derivedFrom)
export const TASK_STATUSES = ['pending', 'running', 'review', 'done', 'abandoned'] as const
export const TaskStatus = z.enum(TASK_STATUSES)
export type TaskStatus = z.infer<typeof TaskStatus>

export { AGENT_KINDS, AgentKind, isAgentKind } from './agent'

export { MAX_TASK_REPOS } from './task-limits'
export const MAX_DETAILS_LENGTH = 100_000

// A plan the agent proposed in the task's chat and the user kept: approved to carry out, or saved
// while the tasks it builds on were unfinished. Kept apart from the details, which stay the user's.
export const TaskPlan = z.object({
  markdown: z.string(),
  agent: AgentKind,
  approved: z.boolean(),
  // The chat item it came from, which the chat marks as kept; null when it has none.
  stageId: z.string().nullable(),
  requestId: z.string().nullable(),
  createdAt: z.number()
})
export type TaskPlan = z.infer<typeof TaskPlan>

// What a task's branch may be picked to start from: a local or remote-tracking branch by its full
// name, or HEAD for whatever the project has checked out.
export const START_HEAD = 'HEAD'

export function isStartRef(ref: string): boolean {
  return ref === START_HEAD || /^refs\/(heads|remotes)\/[^\s]+$/.test(ref)
}

// Why a branch did not start from the latest of what it was meant to: fetching failed, so the local
// copy was used, or the repo has no origin default branch, so it started from HEAD.
export const StartNote = z.enum(['fetch-failed', 'no-remote-default'])
export type StartNote = z.infer<typeof StartNote>

// Where a task's branch started in one repo, recorded when Antumi made the branch.
export const TaskStart = z.object({
  // As a person names it: origin/main, release/2.4, or the branch the project was on.
  ref: z.string(),
  commit: z.string(),
  note: StartNote.nullable().catch(null),
  at: z.number()
})
export type TaskStart = z.infer<typeof TaskStart>

// A go at a task the user had redone from scratch: why, and the branches its work was kept on, one
// per repo where it left any.
export const TaskAttempt = z.object({
  reason: z.string().nullable(),
  branches: z.array(z.object({ path: z.string(), branch: z.string() })),
  at: z.number()
})
export type TaskAttempt = z.infer<typeof TaskAttempt>

export const TaskRepo = z.object({
  // Absolute path of the repo (or plain folder) the user picked.
  path: z.string(),
  // Filled in by the first run and reused by later ones.
  worktreePath: z.string().nullable(),
  branch: z.string().nullable(),
  // What the user picked for this task's branch to start from. Null is the branch a dependency
  // left in the repo, when exactly one did, and otherwise origin's default branch.
  startRef: z.string().nullable().default(null),
  start: TaskStart.nullable().default(null),
  // An additional project the agent only reads, for reference: read where it is, with no worktree
  // or branch, and never edited. It need not be a git repo. The primary never is one. Older cores
  // leave it out.
  reference: z.boolean().optional()
})
export type TaskRepo = z.infer<typeof TaskRepo>

// What one of a task's repos could start from, for picking.
export const RepoStartOptions = z.object({
  path: z.string(),
  git: z.boolean(),
  // The branch the project has checked out, or its short commit when detached.
  current: z.string().nullable(),
  // What starts the branch when nothing is picked, by full name; null falls back to HEAD.
  fallback: z.string().nullable(),
  // Whether that is a dependency's branch rather than origin's default.
  stacked: z.boolean(),
  // Local branches, then remote-tracking ones, by full name.
  refs: z.array(z.string())
})
export type RepoStartOptions = z.infer<typeof RepoStartOptions>

export const Task = z.object({
  id: z.string(),
  title: z.string(),
  // English words for a branch name, for a title git cannot name one after; null until the agent's
  // small model gives them, or when the title serves. Older cores leave it out.
  slug: z.string().nullable().default(null),
  details: z.string(),
  status: TaskStatus,
  // Ordered: the first repo is primary; its working directory is the agent's cwd.
  repos: z.array(TaskRepo),
  // Ids of tasks that must be done before this one can run.
  dependsOn: z.array(z.string()),
  // One automatic start after all dependencies are accepted; absent on older cores.
  autoRun: z.boolean().optional(),
  agent: AgentKind.nullable(),
  squadId: z.string().uuid().nullable().optional(),
  // The abandoned task this one redoes, from before redoing kept the task.
  derivedFrom: z.string().nullable().default(null),
  // The conversation this task was made from, kept as the record it was before the task.
  originConversationId: z.string().nullable().optional(),
  // Why the task was cancelled (or, from before, given up for a redo).
  abandonReason: z.string().nullable().default(null),
  // The goes before this one, oldest first, each redone from scratch. Older cores leave it out.
  attempts: z.array(TaskAttempt).default([]),
  // The issue a task was imported from, and that issue's text as fetched.
  source: TaskSource.nullable().default(null),
  sourceSnapshot: SourceSnapshot.nullable().default(null),
  // Set when source automation opened the task; absent for manual imports and starts.
  sourceAutomation: TaskSourceAutomation.nullable().optional(),
  channelSource: TaskChannelSource.nullable().optional(),
  // Images the user attached, in order; kept out of the details so those stay plain text.
  images: z.array(TaskImage).default([]),
  // The agent has finished its turn and waits for the user.
  awaitingInput: z.boolean().default(false),
  // The chat the task runs in, made when it starts; null before then.
  conversationId: z.string().nullable().default(null),
  sourceInvestigationConversationId: z.string().uuid().nullable().optional(),
  sourceInvestigationOnly: z.boolean().optional(),
  plan: TaskPlan.nullable().default(null),
  // The mode, model and effort a start by hand uses when it names none; a scheduled run takes the
  // model and effort, and the unattended mode. Older cores leave it out.
  launch: TaskLaunchOptions.default({}),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type Task = z.infer<typeof Task>

export type ProjectEditBlocker = 'task-running' | 'task-abandoned' | 'run-in-progress'

export function checkEditProjects(task: Pick<Task, 'status'>, launching = false): ProjectEditBlocker | null {
  if (launching) return 'run-in-progress'
  if (task.status === 'running') return 'task-running'
  return task.status === 'abandoned' ? 'task-abandoned' : null
}

export type StartEditBlocker = ProjectEditBlocker | 'branch-exists'

// A start only matters until the branch exists: a worktree laid out again keeps its branch.
export function checkEditStart(
  task: Pick<Task, 'status'>,
  repo: Pick<TaskRepo, 'branch'>,
  launching = false
): StartEditBlocker | null {
  return checkEditProjects(task, launching) ?? (repo.branch ? 'branch-exists' : null)
}

export type ReferenceEditBlocker = ProjectEditBlocker | 'primary-reference' | 'worktree-exists'

// Whether an additional project is only read. A project the agent has a worktree in stays one it
// edits, so that worktree's work is not left behind; a reference may become one to edit any time.
export function checkEditReference(
  task: Pick<Task, 'status' | 'repos'>,
  repo: Pick<TaskRepo, 'path' | 'branch' | 'worktreePath' | 'reference'>,
  launching = false
): ReferenceEditBlocker | null {
  const blocker = checkEditProjects(task, launching)
  if (blocker) return blocker
  if (task.repos[0]?.path === repo.path) return 'primary-reference'
  return !repo.reference && (repo.branch || repo.worktreePath) ? 'worktree-exists' : null
}

export type PrimaryChangeBlocker = 'primary-fixed'

// An agent's session keeps the cwd it began in, and a task's chat is one session from its first
// message on: from then, the primary project stays. Additional projects still come and go, as an
// agent can be given another directory mid-session.
export function checkChangePrimary(task: Pick<Task, 'conversationId'>): PrimaryChangeBlocker | null {
  return task.conversationId ? 'primary-fixed' : null
}

// `running` is entered only by starting or continuing, `review` only by the task being handed in
// (its agent does not end with the work), and `abandoned` only by cancelling. A finished task goes
// back to pending only by being redone from scratch; otherwise it continues in place. Moving to done
// is the user's say-so: accepting a result under review, or closing a task whose work was finished
// some other way.
const MANUAL_MOVES: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ['done'],
  running: ['done'],
  review: ['done'],
  done: [],
  abandoned: []
}

export function manualMoves(from: TaskStatus): readonly TaskStatus[] {
  return MANUAL_MOVES[from]
}

export type MoveBlocker = 'invalid-transition'

export function checkMove(task: Pick<Task, 'status'>, to: TaskStatus): MoveBlocker | null {
  return MANUAL_MOVES[task.status].includes(to) ? null : 'invalid-transition'
}

// How a task starts: planning in a worktree and then carrying the plan out once what it builds
// on is done, or only planning, read-only in the projects, while it is not. `dependencies` are the
// tasks listed in `task.dependsOn`; only an accepted (done) one counts, as one under review may
// have failed.
export type StartKind = 'execute' | 'plan'

export function startKind(dependencies: readonly Pick<Task, 'status'>[]): StartKind {
  return dependencies.every((dependency) => dependency.status === 'done') ? 'execute' : 'plan'
}

export function checkStartMode(dependencies: readonly Pick<Task, 'status'>[], mode: string): 'dependencies-unfinished' | null {
  return mode !== 'plan' && startKind(dependencies) === 'plan' ? 'dependencies-unfinished' : null
}

// planning: the task's read-only chat is open and it still cannot run; it goes on by message.
export type StartBlocker = 'not-pending' | 'missing-repo' | 'missing-agent' | 'planning' | 'dependencies-unfinished'

export function checkStart(task: Task, dependencies: readonly Pick<Task, 'status'>[]): StartBlocker | null {
  if (task.status !== 'pending') {
    return 'not-pending'
  }
  if (task.sourceInvestigationOnly || task.repos.length === 0) {
    return 'missing-repo'
  }
  if (!task.agent) {
    return 'missing-agent'
  }
  if (task.squadId && startKind(dependencies) === 'plan') return 'dependencies-unfinished'
  return task.conversationId && startKind(dependencies) === 'plan' ? 'planning' : null
}

export type SubmitBlocker = 'not-running' | 'not-chat' | 'agent-working'

// A chat task goes for review when the user hands it in, never while its agent is mid-turn.
export function checkSubmit(task: Task, turn: ChatTurnActivity | null): SubmitBlocker | null {
  if (task.status !== 'running') {
    return 'not-running'
  }
  if (!task.conversationId) {
    return 'not-chat'
  }
  return turn === 'running' || turn === 'awaiting' ? 'agent-working' : null
}

export type ChatResumeBlocker = 'no-chat' | 'abandoned' | 'not-done' | 'missing-repo' | 'missing-agent' | 'blocked'

// A message to a chat task goes on with it: planning while pending, working while running, and
// reopening a finished one as continuing does.
export function checkChatResume(task: Task, dependencies: readonly Pick<Task, 'status'>[]): ChatResumeBlocker | null {
  if (!task.conversationId) {
    return 'no-chat'
  }
  if (task.status === 'abandoned') {
    return 'abandoned'
  }
  if (isFinished(task.status)) {
    return checkContinue(task, dependencies)
  }
  if (task.repos.length === 0) {
    return 'missing-repo'
  }
  return task.agent ? null : 'missing-agent'
}

export type TaskHandoffBlocker = ChatResumeBlocker | 'chat-busy'

// A task's chat goes to another agent where a message could go on with it, once its agent is idle:
// the new one picks up from what was said, so a turn cut short would be lost on the way.
export function checkTaskHandoff(task: Task, dependencies: readonly Pick<Task, 'status'>[], turn: ChatTurnActivity | null): TaskHandoffBlocker | null {
  const blocker = checkChatResume(task, dependencies)
  if (blocker) return blocker
  return turn === 'running' || turn === 'awaiting' ? 'chat-busy' : null
}

export type SavePlanBlocker = 'not-pending' | 'no-chat'

// Only a task that cannot run yet keeps a plan for later; a running one carries its plan out.
export function checkSavePlan(task: Task): SavePlanBlocker | null {
  if (task.status !== 'pending') {
    return 'not-pending'
  }
  return task.conversationId ? null : 'no-chat'
}

export type ContinueBlocker = 'not-done' | 'missing-repo' | 'missing-agent' | 'blocked'

// Continuing picks the finished work up again in its own worktree: under review, to change what
// the user found wrong; once accepted, to reopen it. It does so with the next message of its chat.
export function checkContinue(task: Task, dependencies: readonly Pick<Task, 'status'>[]): ContinueBlocker | null {
  if (!isFinished(task.status)) {
    return 'not-done'
  }
  if (task.repos.length === 0) {
    return 'missing-repo'
  }
  if (!task.agent) {
    return 'missing-agent'
  }
  return dependencies.some((dependency) => dependency.status !== 'done') ? 'blocked' : null
}

export type RedoBlocker = 'not-done'

// Redoing starts the task over on its own branch, the work so far kept on another: for a result
// handed in or accepted that took the wrong way.
export function checkRedo(task: Pick<Task, 'status'>): RedoBlocker | null {
  return isFinished(task.status) ? null : 'not-done'
}

export type CancelBlocker = 'task-done' | 'task-cancelled'

// Any task not yet accepted can be given up; its agent stops, and its chat and worktrees stay.
export function checkCancel(task: Pick<Task, 'status'>): CancelBlocker | null {
  if (task.status === 'done') return 'task-done'
  return task.status === 'abandoned' ? 'task-cancelled' : null
}

export type ReopenBlocker = 'not-cancelled' | 'task-redone'

// A cancelled task comes back as it was left; one abandoned for a redo, before redoing kept the
// task, has its successor carrying it on instead.
export function checkReopen(task: Pick<Task, 'status'>, redoneAs: Pick<Task, 'id'> | null): ReopenBlocker | null {
  if (task.status !== 'abandoned') return 'not-cancelled'
  return redoneAs ? 'task-redone' : null
}

// Where a reopened task comes back: to review with what its worktrees hold, else to pending.
export function reopenStatus(task: Pick<Task, 'repos'>): TaskStatus {
  return task.repos.some((repo) => repo.worktreePath !== null) ? 'review' : 'pending'
}

// The agent's work was handed in, accepted or not.
export function isFinished(status: TaskStatus): boolean {
  return status === 'review' || status === 'done'
}

export function taskPrompt(task: Pick<Task, 'title' | 'details'>): string {
  return `${task.title}\n\n${task.details}`.trim()
}

export function shortTaskId(id: string): string {
  return id.slice(0, 8)
}

// One run of a project's check before a task is handed in. The revision (HEAD + working-tree diff)
// is what the result belongs to: a later change makes it stale and it cannot stand for acceptance.
export const TASK_CHECK_STATUSES = ['passed', 'failed', 'stopped', 'stale'] as const
export const TaskCheckStatus = z.enum(TASK_CHECK_STATUSES)
export type TaskCheckStatus = z.infer<typeof TaskCheckStatus>

// What a check command reported about its test run, type check and coverage. Null means the
// output did not name it; a missing metric is never read as zero.
export const CheckSummary = z.object({
  tests: z.object({
    total: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative()
  }).nullable(),
  typeErrors: z.number().int().nonnegative().nullable(),
  coverage: z.number().min(0).max(100).nullable()
})
export type CheckSummary = z.infer<typeof CheckSummary>

export const CheckVerdict = z.enum(['improved', 'regressed', 'unchanged', 'unknown'])
export type CheckVerdict = z.infer<typeof CheckVerdict>

export const CheckDelta = z.object({
  testsPassed: z.number().int().nullable(),
  testsFailed: z.number().int().nullable(),
  typeErrors: z.number().int().nullable(),
  coverage: z.number().nullable()
})
export type CheckDelta = z.infer<typeof CheckDelta>

// The last accepted check for the same repo and command, and how this run compares to it.
export const TaskCheckBaseline = z.object({
  summary: CheckSummary,
  verdict: CheckVerdict,
  delta: CheckDelta
})
export type TaskCheckBaseline = z.infer<typeof TaskCheckBaseline>

export const TaskCheck = z.object({
  id: z.string(),
  taskId: z.string(),
  command: z.string(),
  cwd: z.string(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  output: z.string(),
  head: z.string().nullable(),
  diffHash: z.string().nullable(),
  status: TaskCheckStatus,
  // Parsed from output, null when the command printed nothing recognizable.
  summary: CheckSummary.nullable().default(null),
  // Filled when reading checks, against the last accepted run of the same repo and command.
  baseline: TaskCheckBaseline.nullable().default(null),
  createdAt: z.number()
})
export type TaskCheck = z.infer<typeof TaskCheck>

// 一轮聊天的证据：开始时的仓库版本、结束时的仓库版本，以及这一轮真实产生的文件改动、
// 浏览器截图和检查。只有 core 实际观察到的数据才会写进来，不根据文案推断“复现/修复”。
export const TurnEvidenceRepo = z.object({
  // 用户选择的仓库路径。
  path: z.string(),
  // 实际读取版本的工作区；任务会话里是 worktree，没有 worktree 时为空。
  worktreePath: z.string().nullable(),
  beforeHead: z.string().nullable(),
  beforeDiffHash: z.string().nullable(),
  afterHead: z.string().nullable(),
  afterDiffHash: z.string().nullable()
})
export type TurnEvidenceRepo = z.infer<typeof TurnEvidenceRepo>

// 这一轮工具实际写入的文件，按路径合并；project 为 null 表示没有匹配到任务仓库。
export const TurnEvidenceFile = z.object({
  path: z.string(),
  project: z.string().nullable(),
  change: z.enum(['add', 'update', 'delete']).catch('update'),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative()
})
export type TurnEvidenceFile = z.infer<typeof TurnEvidenceFile>

// 这一轮结束前运行过的检查，状态在读取时按当前工作区重新判定是否过期。
export const TurnEvidenceCheck = z.object({
  id: z.string(),
  command: z.string(),
  cwd: z.string(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  head: z.string().nullable(),
  diffHash: z.string().nullable(),
  status: TaskCheckStatus
})
export type TurnEvidenceCheck = z.infer<typeof TurnEvidenceCheck>

export const TurnEvidence = z.object({
  id: z.string(),
  taskId: z.string(),
  conversationId: z.string(),
  stageId: z.string(),
  // 与聊天里的 turn 项同一个 id，客户端据此把证据挂到对应回合。
  turnId: z.string(),
  state: ChatTurnState,
  // 这一轮被观察到的开始时间；没有用户消息的后台回合可能没有精确时间，为 null。
  startedAt: z.number().nullable(),
  settledAt: z.number(),
  repos: z.array(TurnEvidenceRepo),
  files: z.array(TurnEvidenceFile),
  checks: z.array(TurnEvidenceCheck),
  // 浏览器工具真实返回的截图附件，按出现顺序去重。
  screenshots: z.array(ChatImage),
  // 读取时发现 HEAD 或工作区 diff 已经变化，说明证据不再对应当前工作区；null 表示仍然有效。
  staleReason: z.string().nullable()
})
export type TurnEvidence = z.infer<typeof TurnEvidence>

// 页面标注后的任务复验清单项：由浏览器标注写入，在对应回合证据上勾选核对；未复验会阻止任务验收。
export const TaskReviewNote = z.object({
  id: z.string(),
  taskId: z.string(),
  conversationId: z.string(),
  label: z.string().max(500),
  createdAt: z.number(),
  // 最近一次核对通过时的证据 id；null 表示尚未复验。
  verifiedBy: z.string().nullable()
})
export type TaskReviewNote = z.infer<typeof TaskReviewNote>

