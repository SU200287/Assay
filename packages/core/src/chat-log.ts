import { appendFileSync, mkdirSync, openSync, readFileSync, closeSync, fstatSync, ftruncateSync, readSync, statSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { ChatReference, ChatImage, ChatItem, ChatOption, ChatQueuedOptions } from '@antumi/protocol'
import type { ChatRecord } from './chat-driver'

const Level = z.enum(['info', 'warning', 'error']).catch('info')
const Images = z.array(ChatImage).optional()
const LogLine = z.discriminatedUnion('dir', [
  z.object({ dir: z.literal('receipt'), at: z.number(), ref: z.string() }),
  z.object({ dir: z.literal('undelivered'), at: z.number(), ref: z.string(), requeued: z.boolean().optional() }),
  z.object({ dir: z.literal('retry'), at: z.number(), noticeId: z.string(), ref: z.string() }),
  // end: the output offset just past this frame's line, so a restart knows where to pick up.
  z.object({ dir: z.literal('in'), at: z.number(), frame: z.unknown(), end: z.number().optional() }),
  z.object({ dir: z.literal('out'), at: z.number(), frame: z.unknown(), ref: z.string().optional(), images: Images, references: z.array(ChatReference).optional(), strict: z.boolean().optional(), deliveryAttempt: z.string().optional(), literalSlashPrompt: z.boolean().optional() }),
  z.object({
    dir: z.literal('note'),
    at: z.number(),
    level: Level,
    text: z.string(),
    id: z.string().optional(),
    // retryCursorTurn is what logs written before the action was renamed carry.
    action: z.object({ kind: z.enum(['retryTurn', 'retryCursorTurn']).transform(() => 'retryTurn' as const), userItemId: z.string(), stop: z.boolean().optional(), sync: z.boolean().optional() }).nullable().optional()
  }),
  z.object({ dir: z.literal('option'), at: z.number(), option: ChatOption, value: z.string() }),
  z.object({ dir: z.literal('queue'), at: z.number(), text: z.string().nullable(), ref: z.string().optional(), images: Images, references: z.array(ChatReference).optional(), release: z.boolean().optional(), held: z.boolean().optional(), before: z.string().optional(), move: z.enum(['up', 'down']).optional(), edit: z.boolean().optional(), editLease: z.string().optional(), deliveryAttempt: z.string().optional(), literalSlashPrompt: z.boolean().optional(), options: ChatQueuedOptions.optional(), paused: z.boolean().optional(), reason: z.string().optional(), afterStop: z.boolean().optional() }),
  z.object({ dir: z.literal('exit'), at: z.number(), code: z.number().nullable(), stderr: z.string() }),
  z.object({ dir: z.literal('item'), at: z.number(), item: ChatItem }),
  z.object({
    dir: z.literal('ask'),
    at: z.number(),
    requestId: z.string(),
    ask: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('browser-host'), host: z.string(), url: z.string() }),
      z.object({ kind: z.literal('terminal-run'), command: z.string(), cwd: z.string() }),
      z.object({ kind: z.literal('pull-request'), title: z.string(), detail: z.string() })
    ])
  }),
  z.object({
    dir: z.literal('answer'),
    at: z.number(),
    requestId: z.string(),
    resolution: z.enum(['allowed', 'allowedForSession', 'denied', 'cancelled']).catch('cancelled'),
    message: z.string().optional(),
    chosen: z.string().optional()
  })
])

export type LoggedRecord = ChatRecord & { end?: number }

// 一个 stage 的日志会被首屏、向上翻页、队列停顿和恢复反复读取。按文件大小与 mtime
// 缓存解析结果，命中时不再重读整份 JSONL；append/replace 显式失效，避免同毫秒写入的陈旧读。
type ParsedLog = { size: number; mtimeMs: number; records: LoggedRecord[]; end: number }
// Parsed records are several times larger than the JSONL bytes on disk, so the file-size budget
// is deliberately smaller than the heap cost it stands for.
const PARSED_LOG_CACHE_LIMIT = 16
const PARSED_LOG_CACHE_BYTES = 32 * 1024 * 1024
const parsedLogs = new Map<string, ParsedLog>()

function rememberParsedLog(file: string, parsed: ParsedLog): void {
  parsedLogs.delete(file)
  parsedLogs.set(file, parsed)
  let total = 0
  for (const entry of parsedLogs.values()) total += entry.size
  while (parsedLogs.size > PARSED_LOG_CACHE_LIMIT || (total > PARSED_LOG_CACHE_BYTES && parsedLogs.size > 1)) {
    const oldest = parsedLogs.keys().next()
    if (oldest.done) break
    const removed = parsedLogs.get(oldest.value)
    parsedLogs.delete(oldest.value)
    total -= removed?.size ?? 0
  }
}

function forgetParsedLog(file: string): void {
  parsedLogs.delete(file)
}

export function parseChatRecord(line: string): LoggedRecord | null {
  try {
    const parsed = LogLine.safeParse(JSON.parse(line))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

// A chat stage's record of what passed between Antumi and the agent, one JSON line each. It is
// the stage's history: the chat view is rebuilt from it, so it is written before anything acts on it.
export class ChatLog {
  private ready = false

  constructor(readonly file: string) {}

  static of(sessionsRoot: string, conversationId: string, stageId: string): ChatLog {
    return new ChatLog(path.join(sessionsRoot, conversationId, 'stages', `${stageId}.jsonl`))
  }

  read(): { records: LoggedRecord[]; end: number } {
    let size: number
    let mtimeMs: number
    try {
      const info = statSync(this.file)
      size = info.size
      mtimeMs = info.mtimeMs
    } catch {
      return { records: [], end: 0 }
    }
    const cached = parsedLogs.get(this.file)
    if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
      // Map 的插入顺序充当 LRU：命中后移到末尾。
      rememberParsedLog(this.file, cached)
      return cached
    }
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch {
      return { records: [], end: 0 }
    }
    // 两个 core 进程（例如开发实例接着安装版）可能同时接入同一会话，把同一输出帧各写一遍。
    // 同一帧的 `end`（会话输出流偏移）相同，回放时只保留第一份，避免驱动重复建条目、派生新 id。
    const seenFrameEnds = new Set<number>()
    const records = text.split('\n').flatMap((line) => {
      const record = line.trim() ? parseChatRecord(line) : null
      if (!record) return []
      if (record.dir === 'in' && record.end !== undefined) {
        if (seenFrameEnds.has(record.end)) return []
        seenFrameEnds.add(record.end)
      }
      return [record]
    })
    const end = records.reduce((max, record) => (record.dir === 'in' && record.end !== undefined ? Math.max(max, record.end) : max), 0)
    const parsed = { size, mtimeMs, records, end }
    rememberParsedLog(this.file, parsed)
    return parsed
  }

  append(records: readonly LoggedRecord[]): void {
    if (records.length === 0) return
    if (!this.ready) {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      this.dropTornLine()
      this.ready = true
    }
    appendFileSync(this.file, records.map((record) => `${JSON.stringify(record)}\n`).join(''), { mode: 0o600 })
    forgetParsedLog(this.file)
  }

  // Imported stages have no process or output offset; their ordered snapshot can be replaced.
  replaceImported(records: readonly LoggedRecord[]): void {
    if (records.some((record) => record.dir !== 'item')) throw new Error('an imported snapshot contains only items')
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, records.map((record) => `${JSON.stringify(record)}\n`).join(''), { mode: 0o600, flag: 'wx' })
      renameSync(temporary, this.file)
      forgetParsedLog(this.file)
    } finally { rmSync(temporary, { force: true }) }
  }

  // A crash mid-write leaves half a line; appending after it would glue two records together.
  private dropTornLine(): void {
    let fd: number
    try {
      fd = openSync(this.file, 'r+')
    } catch {
      return
    }
    try {
      const size = fstatSync(fd).size
      if (size === 0) return
      const last = Buffer.alloc(1)
      readSync(fd, last, 0, 1, size - 1)
      if (last[0] === 0x0a) return
      const content = readFileSync(this.file)
      ftruncateSync(fd, content.lastIndexOf(0x0a) + 1)
    } finally {
      closeSync(fd)
    }
  }
}
