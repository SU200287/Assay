import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { ProjectMemory, ProjectMemorySource } from '@antumi/protocol'
import { Rejection } from './rejection'

const SCHEMA = `CREATE TABLE IF NOT EXISTS project_memories (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  text TEXT NOT NULL,
  source TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS project_memories_project ON project_memories (project, created_at);
CREATE TABLE IF NOT EXISTS project_memory_settings (
  project TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL
)`

const COLUMNS = 'id, project, text, source, created_at AS createdAt, updated_at AS updatedAt'
const Row = ProjectMemory.omit({ source: true }).extend({ source: z.string().nullable() })

function parse(row: unknown): ProjectMemory {
  const { source, ...rest } = Row.parse(row)
  return { ...rest, source: source === null ? null : ProjectMemorySource.parse(JSON.parse(source)) }
}

// 项目共享记忆的持久化；规则（长度、去重、容量、路径归一化）在 ProjectMemoryService。
export class ProjectMemoryStore {
  private readonly db: DatabaseSync

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
    this.db.exec(SCHEMA)
  }

  close(): void {
    this.db.close()
  }

  list(project: string): ProjectMemory[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM project_memories WHERE project = ? ORDER BY created_at, rowid`).all(project).map(parse)
  }

  find(id: string): ProjectMemory | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM project_memories WHERE id = ?`).get(id)
    return row ? parse(row) : null
  }

  get(id: string): ProjectMemory {
    const memory = this.find(id)
    if (!memory) throw new Rejection('memory-not-found', '这条项目记忆已经不在了')
    return memory
  }

  add(project: string, text: string, source: ProjectMemory['source'] = null): ProjectMemory {
    const at = this.now()
    let id = randomBytes(4).toString('hex')
    while (this.find(id)) id = randomBytes(4).toString('hex')
    this.db.prepare('INSERT INTO project_memories (id, project, text, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, project, text, source ? JSON.stringify(source) : null, at, at)
    return this.get(id)
  }

  update(id: string, text: string): ProjectMemory {
    const current = this.get(id)
    const at = Math.max(this.now(), current.updatedAt + 1)
    this.db.prepare('UPDATE project_memories SET text = ?, updated_at = ? WHERE id = ?').run(text, at, id)
    return this.get(id)
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM project_memories WHERE id = ?').run(id)
  }

  clear(project: string): void {
    this.db.prepare('DELETE FROM project_memories WHERE project = ?').run(project)
  }

  enabled(project: string): boolean {
    const row = this.db.prepare('SELECT enabled FROM project_memory_settings WHERE project = ?').get(project)
    if (!row || typeof row.enabled !== 'number') return true
    return row.enabled !== 0
  }

  setEnabled(project: string, enabled: boolean): void {
    this.db.prepare('INSERT INTO project_memory_settings (project, enabled) VALUES (?, ?) ON CONFLICT(project) DO UPDATE SET enabled = excluded.enabled')
      .run(project, enabled ? 1 : 0)
  }
}
