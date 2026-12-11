import { DatabaseSync } from 'node:sqlite'
import { AttributionLine, lineHash, type AgentKind } from '@antumi/protocol'

// 每行归属以 (会话, 文件路径, 内容哈希) 为主键：同一行被再次写入就覆盖来源与轮次，
// 不同轮次不会叠加。表由本服务按需创建，是纯附加结构，不改 TaskStore 的迁移版本。
const SCHEMA = `CREATE TABLE IF NOT EXISTS line_attribution (
  conversation_id TEXT NOT NULL,
  path TEXT NOT NULL,
  line_hash TEXT NOT NULL,
  agent TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, path, line_hash)
)`

const SELECT = `SELECT line_hash AS hash, agent, stage_id AS stageId, updated_at AS at
  FROM line_attribution WHERE conversation_id = ? AND path = ? ORDER BY created_at, rowid`

const UPSERT = `INSERT INTO line_attribution (conversation_id, path, line_hash, agent, stage_id, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(conversation_id, path, line_hash)
  DO UPDATE SET agent = excluded.agent, stage_id = excluded.stage_id, updated_at = excluded.updated_at`

type RecordResult = { recorded: number; total: number }

// 行级归属的持久化。只负责存取，不判断哪些行“应该”算 Agent 的：那是调用方的语义，
// 读取方拿内容哈希对比，对不上就是人工改过。
export class AttributionService {
  private readonly db: DatabaseSync

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
    this.db.exec(SCHEMA)
  }

  close(): void {
    this.db.close()
  }

  // 该会话该文件已经记录过的归属行。哈希由读取方重新计算后比对。
  read(conversationId: string, path: string): AttributionLine[] {
    return this.db.prepare(SELECT).all(conversationId, path).map((row) => AttributionLine.parse(row))
  }

  // lines 是 Agent 这一轮写入的原始行内容。空行没有归属意义，跳过；
  // 相同内容只记一次。同一哈希再次写入时，以最新一轮为准。
  record(conversationId: string, path: string, stageId: string, agent: AgentKind, lines: readonly string[]): RecordResult {
    const at = this.now()
    const hashes = new Set<string>()
    for (const line of lines) {
      if (!line.trim()) continue
      hashes.add(lineHash(line))
    }
    this.db.exec('BEGIN')
    try {
      const upsert = this.db.prepare(UPSERT)
      for (const hash of hashes) upsert.run(conversationId, path, hash, agent, stageId, at, at)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM line_attribution WHERE conversation_id = ? AND path = ?').get(conversationId, path)
    return { recorded: hashes.size, total: Number(row?.total ?? 0) }
  }
}
