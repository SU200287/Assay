import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { PullRequestMergeMethod, type PullRequestAutomation, type PullRequestAutomationEvent } from '@antumi/protocol'

// Per pull request automation settings and an audit of what core did on its own. The tables are
// created here with IF NOT EXISTS, like the other service-owned tables, so no TaskStore migration
// is needed and an existing database simply gains them. Defaults are off: nothing is merged or
// handed to an agent until the user enables it for that pull request.
const SCHEMA = `CREATE TABLE IF NOT EXISTS pull_request_automation (
  task_id TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (task_id, repo_path)
);
CREATE TABLE IF NOT EXISTS pull_request_automation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  outcome TEXT NOT NULL,
  message TEXT NOT NULL,
  head_sha TEXT
)`

// One audit entry per action; only the newest few are kept for the panel.
const EVENT_KEEP = 10
const DEFAULT_METHOD: PullRequestMergeMethod = 'squash'

const SettingsRow = z.object({ data: z.string() })
const EventRow = z.object({
  at: z.number(),
  kind: z.enum(['merge', 'handoff']),
  outcome: z.enum(['done', 'failed', 'skipped']),
  message: z.string(),
  headSha: z.string().nullable()
})

const Stored = z.object({
  mergeEnabled: z.boolean(),
  mergeMethod: PullRequestMergeMethod,
  handoffChecks: z.boolean(),
  handoffReviews: z.boolean().default(false),
  handoffConflicts: z.boolean().default(false),
  updatedAt: z.number(),
  // The head an automatic merge was last tried for, so a failed attempt is not repeated on every
  // poll. A changed switch or method clears it.
  lastMergeHeadSha: z.string().nullable(),
  // The failed checks or review feedback last handed back, so they are not sent again while the
  // same set is still waiting.
  lastHandoffKey: z.string().nullable()
})
export type PullRequestAutomationSettings = z.infer<typeof Stored>

export type PullRequestAutomationPatch = {
  mergeEnabled?: boolean
  mergeMethod?: PullRequestMergeMethod
  handoffChecks?: boolean
  handoffReviews?: boolean
  handoffConflicts?: boolean
}

const defaults = (): PullRequestAutomationSettings => ({
  mergeEnabled: false,
  mergeMethod: DEFAULT_METHOD,
  handoffChecks: false,
  handoffReviews: false,
  handoffConflicts: false,
  updatedAt: 0,
  lastMergeHeadSha: null,
  lastHandoffKey: null
})

// The durable side of pull-request automation: the switches the user set, what has already been
// acted on, and a short audit trail for the panel.
export class PullRequestAutomationStore {
  private readonly db: DatabaseSync

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
    this.db.exec(SCHEMA)
  }

  close(): void {
    this.db.close()
  }

  settings(taskId: string, repoPath: string): PullRequestAutomationSettings {
    const row = this.db.prepare('SELECT data FROM pull_request_automation WHERE task_id = ? AND repo_path = ?').get(taskId, repoPath)
    if (!row) return defaults()
    const parsed = Stored.safeParse(JSON.parse(SettingsRow.parse(row).data))
    return parsed.success ? parsed.data : defaults()
  }

  // What a client shows: the switches and the newest audit entries, oldest first.
  state(taskId: string, repoPath: string): PullRequestAutomation {
    const stored = this.settings(taskId, repoPath)
    return {
      taskId,
      repoPath,
      mergeEnabled: stored.mergeEnabled,
      mergeMethod: stored.mergeMethod,
      handoffChecks: stored.handoffChecks,
      handoffReviews: stored.handoffReviews,
      handoffConflicts: stored.handoffConflicts,
      updatedAt: stored.updatedAt,
      activity: this.events(taskId, repoPath)
    }
  }

  save(taskId: string, repoPath: string, patch: PullRequestAutomationPatch): PullRequestAutomation {
    const before = this.settings(taskId, repoPath)
    const next: PullRequestAutomationSettings = {
      mergeEnabled: patch.mergeEnabled ?? before.mergeEnabled,
      mergeMethod: patch.mergeMethod ?? before.mergeMethod,
      handoffChecks: patch.handoffChecks ?? before.handoffChecks,
      handoffReviews: patch.handoffReviews ?? before.handoffReviews,
      handoffConflicts: patch.handoffConflicts ?? before.handoffConflicts,
      updatedAt: this.now(),
      lastMergeHeadSha: before.lastMergeHeadSha,
      lastHandoffKey: before.lastHandoffKey
    }
    // The user changing a merge switch is a new instruction: let core try the current head again.
    if ((patch.mergeEnabled !== undefined && patch.mergeEnabled !== before.mergeEnabled) ||
      (patch.mergeMethod !== undefined && patch.mergeMethod !== before.mergeMethod)) {
      next.lastMergeHeadSha = null
    }
    // Turning review or conflict handoff on/off is a new instruction for what is currently waiting.
    if ((patch.handoffReviews !== undefined && patch.handoffReviews !== before.handoffReviews) ||
      (patch.handoffConflicts !== undefined && patch.handoffConflicts !== before.handoffConflicts)) {
      next.lastHandoffKey = null
    }
    this.write(taskId, repoPath, next)
    return this.state(taskId, repoPath)
  }

  // Claims the one automatic merge attempt for this head. False when it was already tried, which
  // keeps a poll, a manual refresh and a merge's own refresh from merging twice.
  claimMerge(taskId: string, repoPath: string, headSha: string): boolean {
    const stored = this.settings(taskId, repoPath)
    if (stored.lastMergeHeadSha === headSha) return false
    this.write(taskId, repoPath, { ...stored, lastMergeHeadSha: headSha })
    return true
  }

  handoffHandled(taskId: string, repoPath: string, key: string): boolean {
    return this.settings(taskId, repoPath).lastHandoffKey === key
  }

  markHandoff(taskId: string, repoPath: string, key: string): void {
    this.write(taskId, repoPath, { ...this.settings(taskId, repoPath), lastHandoffKey: key })
  }

  // Appends one audit entry, skipping an identical neighbour so a repeatedly failing poll does not
  // fill the trail with the same line.
  record(taskId: string, repoPath: string, event: PullRequestAutomationEvent): void {
    const last = this.db.prepare(
      'SELECT at, kind, outcome, message, head_sha AS headSha FROM pull_request_automation_events WHERE task_id = ? AND repo_path = ? ORDER BY id DESC LIMIT 1'
    ).get(taskId, repoPath)
    if (last) {
      const previous = EventRow.parse(last)
      if (previous.kind === event.kind && previous.outcome === event.outcome &&
        previous.message === event.message && previous.headSha === event.headSha) return
    }
    this.db.prepare(
      'INSERT INTO pull_request_automation_events (task_id, repo_path, at, kind, outcome, message, head_sha) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(taskId, repoPath, event.at, event.kind, event.outcome, event.message, event.headSha)
    this.db.prepare(
      `DELETE FROM pull_request_automation_events WHERE task_id = ? AND repo_path = ? AND id NOT IN (
        SELECT id FROM pull_request_automation_events WHERE task_id = ? AND repo_path = ? ORDER BY id DESC LIMIT ?
      )`
    ).run(taskId, repoPath, taskId, repoPath, EVENT_KEEP)
  }

  // A pull request the user cut loose carries neither settings nor audit into whatever replaces it.
  forget(taskId: string, repoPath: string): void {
    this.db.prepare('DELETE FROM pull_request_automation WHERE task_id = ? AND repo_path = ?').run(taskId, repoPath)
    this.db.prepare('DELETE FROM pull_request_automation_events WHERE task_id = ? AND repo_path = ?').run(taskId, repoPath)
  }

  private events(taskId: string, repoPath: string): PullRequestAutomationEvent[] {
    const rows = this.db.prepare(
      'SELECT at, kind, outcome, message, head_sha AS headSha FROM pull_request_automation_events WHERE task_id = ? AND repo_path = ? ORDER BY id DESC LIMIT ?'
    ).all(taskId, repoPath, EVENT_KEEP)
    return rows.map((row) => EventRow.parse(row)).reverse()
  }

  private write(taskId: string, repoPath: string, settings: PullRequestAutomationSettings): void {
    this.db.prepare(
      'INSERT INTO pull_request_automation (task_id, repo_path, data) VALUES (?, ?, ?) ON CONFLICT(task_id, repo_path) DO UPDATE SET data = excluded.data'
    ).run(taskId, repoPath, JSON.stringify(Stored.parse(settings)))
  }
}
