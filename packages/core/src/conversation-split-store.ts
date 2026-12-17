import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  ConversationSplitBatch,
  ConversationSplitEvent,
  SplitPlan,
  SplitProjectBrief,
  type ConversationSplitEvent as SplitEvent
} from '@antumi/protocol'
import { Rejection } from './rejection'

// 拆分批次、“子会话/讨论 → 批次”索引、事件时间线与项目级长期背景。
// 与 conversations 共用 core 的 SQLite 文件；表结构在 TaskStore 的迁移里创建，
// 这里再用 IF NOT EXISTS 兜底，便于单独测试。
const StoredSplit = z.object({ batch: ConversationSplitBatch, plan: SplitPlan })
export type StoredConversationSplit = z.infer<typeof StoredSplit>

const TABLE_SQL = `
CREATE TABLE IF NOT EXISTS conversation_split_batches (
  id TEXT PRIMARY KEY,
  parent_conversation_id TEXT NOT NULL,
  ref TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversation_split_batches_parent ON conversation_split_batches (parent_conversation_id, created_at);
CREATE TABLE IF NOT EXISTS conversation_split_children (
  conversation_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_split_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  child_id TEXT,
  conversation_id TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS conversation_split_events_batch ON conversation_split_events (batch_id, id);
CREATE TABLE IF NOT EXISTS conversation_split_project_briefs (
  project_path TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  source TEXT
);`

export type SplitEventInput = {
  at: number
  kind: SplitEvent['kind']
  actor: SplitEvent['actor']
  childId?: string | null
  conversationId?: string | null
  detail?: string | null
}

export class ConversationSplitStore {
  private readonly db: DatabaseSync

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
    this.db.exec(TABLE_SQL)
    const briefColumns = z.array(z.object({ name: z.string() })).parse(
      this.db.prepare("PRAGMA table_info('conversation_split_project_briefs')").all()
    )
    if (!briefColumns.some((column) => column.name === 'source')) {
      this.db.exec('ALTER TABLE conversation_split_project_briefs ADD COLUMN source TEXT')
    }
  }

  close(): void {
    this.db.close()
  }

  get(id: string): StoredConversationSplit | null {
    const row = this.db.prepare('SELECT data FROM conversation_split_batches WHERE id = ?').get(id)
    return row ? this.parse(row.data) : null
  }

  byRef(ref: string): StoredConversationSplit | null {
    const row = this.db.prepare('SELECT data FROM conversation_split_batches WHERE ref = ?').get(ref)
    return row ? this.parse(row.data) : null
  }

  listByParent(parentId: string): StoredConversationSplit[] {
    return this.db
      .prepare('SELECT data FROM conversation_split_batches WHERE parent_conversation_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(parentId)
      .flatMap((row) => {
        const parsed = this.tryParse(row.data)
        return parsed ? [parsed] : []
      })
  }

  // 全部批次，旧到新；重连时用来发现未完成的创建/发送，以及漏掉回传的已结束子会话。
  listAll(): StoredConversationSplit[] {
    return this.db
      .prepare('SELECT data FROM conversation_split_batches ORDER BY created_at, rowid')
      .all()
      .flatMap((row) => {
        const parsed = this.tryParse(row.data)
        return parsed ? [parsed] : []
      })
  }

  // 还有未完成发送（或延迟创建）的批次：core 重启后据此续传。
  listPending(): StoredConversationSplit[] {
    return this.listAll().filter((parsed) => {
      const mainPending = parsed.batch.main.groupId !== null && !parsed.batch.main.sent
      const childPending = parsed.batch.children.some((child) => child.state === 'pending' || child.state === 'unknown')
      return mainPending || childPending
    })
  }

  byChildConversation(conversationId: string): StoredConversationSplit | null {
    const row = this.db.prepare('SELECT batch_id AS batchId FROM conversation_split_children WHERE conversation_id = ?').get(conversationId)
    return row ? this.get(String(row.batchId)) : null
  }

  save(record: StoredConversationSplit): void {
    const { batch } = record
    this.db.exec('BEGIN')
    try {
      this.db
        .prepare(
          `INSERT INTO conversation_split_batches (id, parent_conversation_id, ref, created_at, data)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET parent_conversation_id = excluded.parent_conversation_id,
             ref = excluded.ref, created_at = excluded.created_at, data = excluded.data`
        )
        .run(batch.id, batch.parentConversationId, batch.ref, batch.createdAt, JSON.stringify(record))
      this.syncConversationMapping(batch)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private syncConversationMapping(batch: ConversationSplitBatch): void {
    const linked = new Set(batch.children.flatMap((child) => (child.conversationId ? [child.conversationId] : [])))
    const previous = this.db
      .prepare('SELECT conversation_id AS conversationId FROM conversation_split_children WHERE batch_id = ?')
      .all(batch.id)
      .map((row) => String(row.conversationId))
    const remove = this.db.prepare('DELETE FROM conversation_split_children WHERE conversation_id = ?')
    for (const id of previous) {
      if (!linked.has(id)) remove.run(id)
    }
    const link = this.db.prepare(
      'INSERT INTO conversation_split_children (conversation_id, batch_id) VALUES (?, ?) ON CONFLICT(conversation_id) DO UPDATE SET batch_id = excluded.batch_id'
    )
    for (const id of linked) link.run(id, batch.id)
  }

  // 主会话被删除：它的全部拆分批次、索引和事件一并清掉。
  deleteParent(parentId: string): void {
    const ids = this.db
      .prepare('SELECT id FROM conversation_split_batches WHERE parent_conversation_id = ?')
      .all(parentId)
      .map((row) => String(row.id))
    const unlinkConversations = this.db.prepare('DELETE FROM conversation_split_children WHERE batch_id = ?')
    const unlinkEvents = this.db.prepare('DELETE FROM conversation_split_events WHERE batch_id = ?')
    const remove = this.db.prepare('DELETE FROM conversation_split_batches WHERE id = ?')
    this.db.exec('BEGIN')
    try {
      for (const id of ids) {
        unlinkConversations.run(id)
        unlinkEvents.run(id)
        remove.run(id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // 子会话被删除：从所属批次移出该子会话，返回更新后的批次给主会话刷新面板。
  removeChildConversation(conversationId: string): StoredConversationSplit | null {
    const row = this.db.prepare('SELECT batch_id AS batchId FROM conversation_split_children WHERE conversation_id = ?').get(conversationId)
    if (!row) return null
    const record = this.get(String(row.batchId))
    this.db.prepare('DELETE FROM conversation_split_children WHERE conversation_id = ?').run(conversationId)
    if (!record) return null
    const updated: StoredConversationSplit = {
      ...record,
      batch: {
        ...record.batch,
        children: record.batch.children.filter((child) => child.conversationId !== conversationId)
      }
    }
    this.save(updated)
    return updated
  }

  addEvent(batchId: string, input: SplitEventInput): ConversationSplitEvent {
    const result = this.db
      .prepare(
        `INSERT INTO conversation_split_events
           (batch_id, at, kind, actor, child_id, conversation_id, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        batchId,
        input.at,
        input.kind,
        input.actor,
        input.childId ?? null,
        input.conversationId ?? null,
        input.detail ?? null
      )
    return ConversationSplitEvent.parse({
      id: Number(result.lastInsertRowid),
      batchId,
      at: input.at,
      kind: input.kind,
      actor: input.actor,
      childId: input.childId ?? null,
      conversationId: input.conversationId ?? null,
      detail: input.detail ?? null
    })
  }

  events(batchId: string, limit = 200): ConversationSplitEvent[] {
    return this.db
      .prepare(
        `SELECT id, batch_id AS batchId, at, kind, actor, child_id AS childId,
                conversation_id AS conversationId, detail
           FROM conversation_split_events WHERE batch_id = ? ORDER BY id DESC LIMIT ?`
      )
      .all(batchId, limit)
      .map((row) => ConversationSplitEvent.parse(row))
      .reverse()
  }

  getBrief(projectPath: string): SplitProjectBrief | null {
    const row = this.db
      .prepare('SELECT project_path AS projectPath, text, version, updated_at AS updatedAt, source FROM conversation_split_project_briefs WHERE project_path = ?')
      .get(projectPath)
    return row ? SplitProjectBrief.parse(row) : null
  }

  saveBrief(
    projectPath: string,
    text: string,
    expectedVersion: number | null | undefined,
    source: string | null = null
  ): SplitProjectBrief {
    this.db.exec('BEGIN')
    try {
      const current = this.getBrief(projectPath)
      if (expectedVersion !== undefined && (current?.version ?? null) !== expectedVersion) {
        throw new Rejection('split-brief-conflict', '项目背景已在别处更新，请刷新后重试')
      }
      const next: SplitProjectBrief = {
        projectPath,
        text,
        version: (current?.version ?? 0) + 1,
        updatedAt: this.now(),
        source
      }
      this.db
        .prepare(
          `INSERT INTO conversation_split_project_briefs (project_path, text, version, updated_at, source)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(project_path) DO UPDATE SET text = excluded.text, version = excluded.version,
             updated_at = excluded.updated_at, source = excluded.source`
        )
        .run(next.projectPath, next.text, next.version, next.updatedAt, next.source ?? null)
      this.db.exec('COMMIT')
      return next
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private parse(raw: unknown): StoredConversationSplit {
    return StoredSplit.parse(JSON.parse(String(raw)))
  }

  private tryParse(raw: unknown): StoredConversationSplit | null {
    try {
      return this.parse(raw)
    } catch {
      return null
    }
  }
}
