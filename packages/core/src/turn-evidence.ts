import { isBrowserTool, type ChatItem, type Task, type TaskCheck, type TaskRepo, type TurnEvidence, type TurnEvidenceCheck, type TurnEvidenceFile, type TurnEvidenceRepo } from '@antumi/protocol'
import { workspaceRevision } from './workspace-revision'

// 一次版本读取的结果。git 不可用或路径不存在时两个值都为 null，调用方不能把 null 当成“没有变化”。
export type EvidenceRevision = { head: string | null; diffHash: string | null }

export type RevisionOf = (dir: string) => Promise<EvidenceRevision>

type EvidenceTarget = { path: string; worktreePath: string }

type PendingTurn = {
  taskId: string
  conversationId: string
  // 开始观察这一轮时的时间；用于挑选这一轮期间运行的检查。
  startedAt: number
  // 开始观察前会话的最后一轮，用来识别“还没产生新回合”的旧空闲事件。
  previousTurnId: string | null
  targets: EvidenceTarget[]
  before: Promise<Map<string, EvidenceRevision>>
}

export type SettleEvidenceInput = {
  task: Task
  conversationId: string
  stageId: string
  turn: { id: string; state: TurnEvidence['state'] }
  items: readonly ChatItem[]
  checks: readonly TaskCheck[]
  settledAt: number
}

// 只有真正有 worktree 的仓库才读取版本；只读参考项目不属于这一轮的工作区。
function evidenceTargets(repos: readonly TaskRepo[]): EvidenceTarget[] {
  return repos.flatMap((repo) =>
    !repo.reference && repo.worktreePath ? [{ path: repo.path, worktreePath: repo.worktreePath }] : []
  )
}

async function capture(targets: readonly EvidenceTarget[], revisionOf: RevisionOf): Promise<Map<string, EvidenceRevision>> {
  const entries = await Promise.all(
    targets.map(async (target) => [target.worktreePath, await revisionOf(target.worktreePath)] as const)
  )
  return new Map(entries)
}

// 比较路径前缀时统一分隔符；Windows 盘符路径大小写不敏感。
function comparablePath(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

function isUnder(root: string, file: string): boolean {
  const parent = comparablePath(root)
  const child = comparablePath(file)
  return child === parent || child.startsWith(`${parent}/`)
}

// 相对路径归主仓库；绝对路径按 worktree / 仓库路径的最长前缀匹配，避免同名目录选错仓库。
function repoForFile(filePath: string, repos: readonly TaskRepo[]): string | null {
  const isAbsolute = /^(?:[A-Za-z]:[\\/]|\\\\|[\\/])/.test(filePath)
  if (!isAbsolute) {
    const primary = repos.find((repo) => !repo.reference) ?? repos[0]
    return primary?.path ?? null
  }
  let match: { path: string; length: number } | null = null
  for (const repo of repos) {
    for (const root of [repo.worktreePath, repo.path]) {
      if (!root || !isUnder(root, filePath)) continue
      const length = comparablePath(root).length
      if (!match || length > match.length) match = { path: repo.path, length }
    }
  }
  return match?.path ?? null
}

function patchCounts(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
  }
  return { additions, deletions }
}

// 从这一轮的工具调用里取出真实写入的文件。同一路径被多次修改时合并增删行数，保留最终的变更类型。
export function turnEvidenceFiles(
  items: readonly ChatItem[],
  stageId: string,
  repos: readonly TaskRepo[]
): TurnEvidenceFile[] {
  const byPath = new Map<string, TurnEvidenceFile>()
  for (const item of items) {
    if (item.kind !== 'tool' || item.stageId !== stageId) continue
    for (const diff of item.diffs) {
      const counts = patchCounts(diff.patch)
      const project = repoForFile(diff.path, repos)
      const existing = byPath.get(diff.path)
      if (existing) {
        existing.additions += counts.additions
        existing.deletions += counts.deletions
        existing.change = diff.change
      } else {
        byPath.set(diff.path, {
          path: diff.path,
          project,
          change: diff.change,
          additions: counts.additions,
          deletions: counts.deletions
        })
      }
    }
  }
  return [...byPath.values()]
}

// 只认浏览器工具真实带回的截图；同一次调用可能重复列出同一张图，按附件 id 去重。
export function turnEvidenceScreenshots(items: readonly ChatItem[], stageId: string): TurnEvidence['screenshots'] {
  const seen = new Set<string>()
  const shots: TurnEvidence['screenshots'] = []
  for (const item of items) {
    if (item.kind !== 'tool' || item.stageId !== stageId || !isBrowserTool(item.name)) continue
    for (const image of item.images ?? []) {
      if (seen.has(image.id)) continue
      seen.add(image.id)
      shots.push(image)
    }
  }
  return shots
}

function evidenceChecks(checks: readonly TaskCheck[], startedAt: number, settledAt: number): TurnEvidenceCheck[] {
  return checks
    .filter((check) => check.createdAt >= startedAt && check.createdAt <= settledAt)
    .sort((left, right) => left.createdAt - right.createdAt)
    .map((check) => ({
      id: check.id,
      command: check.command,
      cwd: check.cwd,
      exitCode: check.exitCode,
      durationMs: check.durationMs,
      head: check.head,
      diffHash: check.diffHash,
      status: check.status
    }))
}

// 读取证据时重新判断：记录之后 HEAD 或工作区 diff 变了，这一轮的结果就不再对应当前工作区。
function staleReasonOf(evidence: TurnEvidence, current: ReadonlyMap<string, EvidenceRevision>): string | null {
  const moved = evidence.repos.filter((repo) => {
    if (!repo.worktreePath) return false
    // 记录时就读不到版本，说明当时无法证明工作区状态，不能在读取时反过来断言它变了。
    if (repo.afterHead === null && repo.afterDiffHash === null) return false
    const revision = current.get(repo.worktreePath)
    if (!revision) return false
    return revision.head !== repo.afterHead || revision.diffHash !== repo.afterDiffHash
  })
  return moved.length
    ? `回合结束后工作区已变化（HEAD 或工作区 diff 与记录时不同）：${moved.map((repo) => repo.path).join('、')}`
    : null
}

function checkStatusOf(
  check: TurnEvidenceCheck,
  current: ReadonlyMap<string, EvidenceRevision>
): TurnEvidenceCheck['status'] {
  if (check.status !== 'passed' || (check.head === null && check.diffHash === null)) return check.status
  const revision = current.get(check.cwd)
  if (!revision) return check.status
  return revision.head !== check.head || revision.diffHash !== check.diffHash ? 'stale' : check.status
}

// 一轮证据的内存记录器。它只接受调用方在回合开始和结束时真实读到的数据；
// 读取时再按当前仓库版本重算过期状态，避免把旧结果当成当前证据。
export class TurnEvidenceRecorder {
  private readonly pending = new Map<string, PendingTurn>()
  private readonly records = new Map<string, TurnEvidence>()
  // 正在读取 after 版本的结束过程。界面可能在这个空档读取证据，必须等同一份结束记录完成。
  private readonly settling = new Map<string, Promise<TurnEvidence | null>>()

  constructor(private readonly revisionOf: RevisionOf = workspaceRevision) {}

  hasPending(conversationId: string): boolean {
    return this.pending.has(conversationId)
  }

  // 回合正在开始记录或正在结束；读取时应等待，而不是把“还没落盘”当成“没有证据”。
  busy(conversationId: string): boolean {
    return this.pending.has(conversationId) || this.settling.has(conversationId)
  }

  // 已开始但尚未结束的回合的观察时间；用于发现排队消息真正开始时需要重新读取 before。
  pendingStartedAt(conversationId: string): number | null {
    return this.pending.get(conversationId)?.startedAt ?? null
  }

  // 回合开始：立即读取 before 版本。重复调用（例如连续发送）保留最早的一份；
  // restart 用于排队消息：它真正开始回合时，之前发送时读到的版本已经不代表当前工作区。
  begin(task: Task, conversationId: string, startedAt: number, previousTurnId: string | null, restart = false): void {
    if (this.pending.has(conversationId) && !restart) return
    const targets = evidenceTargets(task.repos)
    if (targets.length === 0) return
    this.pending.set(conversationId, {
      taskId: task.id,
      conversationId,
      startedAt,
      previousTurnId,
      targets,
      before: capture(targets, this.revisionOf)
    })
  }

  // 回合结束：读取 after 版本并落一条证据。没有开始记录、或还没有产生新回合时返回 null。
  async settle(input: SettleEvidenceInput): Promise<TurnEvidence | null> {
    const running = this.settling.get(input.conversationId)
    if (running) return running
    const settling = this.settleNow(input)
    this.settling.set(input.conversationId, settling)
    try {
      return await settling
    } finally {
      if (this.settling.get(input.conversationId) === settling) this.settling.delete(input.conversationId)
    }
  }

  private async settleNow(input: SettleEvidenceInput): Promise<TurnEvidence | null> {
    const pending = this.pending.get(input.conversationId)
    if (!pending || pending.taskId !== input.task.id) return null
    // 先移除，避免并发的空闲事件或读取重复落同一条证据。
    this.pending.delete(input.conversationId)
    // 旧回合的空闲事件：这一轮还没有产生 turn 项，没有可挂的证据。
    if (input.turn.id === pending.previousTurnId) return null
    const targets = evidenceTargets(input.task.repos)
    if (targets.length === 0) return null
    const [before, after] = await Promise.all([pending.before, capture(targets, this.revisionOf)])
    const repos: TurnEvidenceRepo[] = targets.map((target) => {
      const beforeRevision = before.get(target.worktreePath)
      const afterRevision = after.get(target.worktreePath)
      return {
        path: target.path,
        worktreePath: target.worktreePath,
        beforeHead: beforeRevision?.head ?? null,
        beforeDiffHash: beforeRevision?.diffHash ?? null,
        afterHead: afterRevision?.head ?? null,
        afterDiffHash: afterRevision?.diffHash ?? null
      }
    })
    const evidence: TurnEvidence = {
      id: `${input.conversationId}:${input.turn.id}`,
      taskId: input.task.id,
      conversationId: input.conversationId,
      stageId: input.stageId,
      turnId: input.turn.id,
      state: input.turn.state,
      startedAt: pending.startedAt,
      settledAt: input.settledAt,
      repos,
      files: turnEvidenceFiles(input.items, input.stageId, input.task.repos),
      checks: evidenceChecks(input.checks, pending.startedAt, input.settledAt),
      screenshots: turnEvidenceScreenshots(input.items, input.stageId),
      staleReason: null
    }
    this.records.set(evidence.id, evidence)
    return evidence
  }

  // 该任务的证据，最新的在前。读取时重新读取每个工作区，按当前 HEAD 与 diff 标记过期。
  async list(taskId: string, checks: readonly TaskCheck[]): Promise<TurnEvidence[]> {
    const records = [...this.records.values()]
      .filter((record) => record.taskId === taskId)
      .sort((left, right) => right.settledAt - left.settledAt)
    const dirs = new Set<string>()
    for (const record of records) {
      for (const repo of record.repos) {
        if (repo.worktreePath) dirs.add(repo.worktreePath)
      }
    }
    const current = new Map<string, EvidenceRevision>()
    await Promise.all(
      [...dirs].map(async (dir) => {
        current.set(dir, await this.revisionOf(dir))
      })
    )
    const checksById = new Map(checks.map((check) => [check.id, check]))
    return records.map((record) => {
      const resolved = record.checks.map((snapshot) => {
        // 存储里的检查仍是权威；它可能已被重新判定为 stale。
        const source = checksById.get(snapshot.id) ?? snapshot
        const merged: TurnEvidenceCheck = {
          id: snapshot.id,
          command: source.command,
          cwd: source.cwd,
          exitCode: source.exitCode,
          durationMs: source.durationMs,
          head: source.head,
          diffHash: source.diffHash,
          status: source.status
        }
        return { ...merged, status: checkStatusOf(merged, current) }
      })
      return { ...record, checks: resolved, staleReason: staleReasonOf(record, current) }
    })
  }

  forget(taskId: string): void {
    for (const [id, record] of this.records) {
      if (record.taskId === taskId) this.records.delete(id)
    }
    for (const [conversationId, pending] of this.pending) {
      if (pending.taskId === taskId) {
        this.pending.delete(conversationId)
        this.settling.delete(conversationId)
      }
    }
  }

  forgetConversation(conversationId: string): void {
    this.pending.delete(conversationId)
    this.settling.delete(conversationId)
    for (const [id, record] of this.records) {
      if (record.conversationId === conversationId) this.records.delete(id)
    }
  }
}
