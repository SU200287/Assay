import { DatabaseSync } from 'node:sqlite'
import { Workflow, WorkflowRun } from '@antumi/protocol'
import { Rejection } from './rejection'

// 工作流定义与运行的最小 SQLite 存储。表由本服务用 IF NOT EXISTS 创建，与 TaskStore
// 的迁移互不影响；已有数据库不需要升级步骤。
export class WorkflowStore {
  private readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
    this.db.exec('CREATE TABLE IF NOT EXISTS workflow_definitions (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
    this.db.exec(`CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      data TEXT NOT NULL
    )`)
  }

  close(): void {
    this.db.close()
  }

  list(): Workflow[] {
    return this.db.prepare('SELECT data FROM workflow_definitions ORDER BY rowid DESC').all()
      .map((row) => Workflow.parse(JSON.parse(String(row.data))))
  }

  workflow(id: string): Workflow {
    const row = this.db.prepare('SELECT data FROM workflow_definitions WHERE id = ?').get(id)
    if (!row) throw new Rejection('workflow-not-found', '工作流不存在')
    return Workflow.parse(JSON.parse(String(row.data)))
  }

  save(workflow: Workflow): Workflow {
    this.db.prepare('INSERT INTO workflow_definitions(id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(workflow.id, JSON.stringify(workflow))
    return workflow
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM workflow_definitions WHERE id = ?').run(id)
  }

  runs(filter: { workflowId?: string | null; conversationId?: string | null; limit: number }): WorkflowRun[] {
    const where: string[] = []
    const values: string[] = []
    if (filter.workflowId) {
      where.push('workflow_id = ?')
      values.push(filter.workflowId)
    }
    if (filter.conversationId) {
      where.push('conversation_id = ?')
      values.push(filter.conversationId)
    }
    const sql = `SELECT data FROM workflow_runs${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`
    return this.db.prepare(sql).all(...values, filter.limit)
      .map((row) => WorkflowRun.parse(JSON.parse(String(row.data))))
  }

  run(id: string): WorkflowRun {
    const row = this.db.prepare('SELECT data FROM workflow_runs WHERE id = ?').get(id)
    if (!row) throw new Rejection('workflow-run-not-found', '工作流运行不存在')
    return WorkflowRun.parse(JSON.parse(String(row.data)))
  }

  saveRun(run: WorkflowRun): WorkflowRun {
    this.db.prepare('INSERT INTO workflow_runs(id, workflow_id, conversation_id, created_at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(run.id, run.workflowId, run.conversationId, run.startedAt, JSON.stringify(run))
    return run
  }
}
