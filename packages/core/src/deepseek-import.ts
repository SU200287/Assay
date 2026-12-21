import { stat } from 'node:fs/promises'
import { open, type Entry } from 'yauzl'
import { z } from 'zod'
import type { AgentKind, ChatImage } from '@antumi/protocol'
import type { AttachmentStore } from './attachment-store'
import type { ChatItemBody } from './chat-items'
import type { ConversationService } from './conversation-service'
import type { Transcript, TranscriptEntry, TranscriptMessage } from './agent-transcripts'
import { Rejection } from './rejection'

// Import of chat.deepseek.com export archives (export_format_version 3). The archive holds a
// manifest, an index of conversations, one JSON file per conversation (a message tree), and files
// referenced by FILE fragments. The newest conversations are written as ended stages of new
// conversations: imported items show the original questions, thinking, search/fetch cards, links
// and answers, and the stored conversation messages let the handoff mechanism give a fresh agent
// the imported history when the user continues the conversation.

export const DEEPSEEK_IMPORT_DEFAULT_MAX_SESSIONS = 1000
export const DEEPSEEK_IMPORT_MAX_SESSIONS = 5000
export const DEEPSEEK_IMPORT_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
export const DEEPSEEK_IMPORT_MAX_ENTRY_BYTES = 256 * 1024 * 1024

const MANIFEST_ENTRY = 'manifest.json'
const INDEX_ENTRY = 'chat_session_index.json'
const CONVERSATION_ENTRY = /^chat_sessions\/([^/]+)\.json$/
const FILES_DIRECTORY = (id: string) => `chat_sessions/${id}_files/`

export type DeepSeekImportSkip = { id: string; title: string | null; reason: string }

export type DeepSeekImportResult = {
  imported: Array<{ id: string; title: string }>
  total: number
  omitted: number
  skipped: DeepSeekImportSkip[]
}

export type DeepSeekImportDeps = {
  conversations: Pick<ConversationService, 'create' | 'importStage'>
  attachments: Pick<AttachmentStore, 'put'>
  now?: () => number
}

const ExportTime = z.string().transform((value, context) => {
  const time = Date.parse(value)
  if (!Number.isSafeInteger(time) || time < 0) {
    context.addIssue({ code: 'custom', message: 'invalid timestamp' })
    return z.NEVER
  }
  return time
})

const Manifest = z.object({ export_format_version: z.number() })
const IndexRow = z.object({ id: z.string().min(1), inserted_at: ExportTime, updated_at: ExportTime })
const Index = z.array(IndexRow)

const FragmentEnvelope = z.looseObject({ type: z.string() })
const ExportMessage = z.object({
  id: z.number().int().nonnegative(),
  parent_id: z.number().int().nonnegative().nullable(),
  role: z.enum(['USER', 'ASSISTANT']),
  status: z.string(),
  inserted_at: z.string(),
  fragments: z.array(FragmentEnvelope)
})
const FileEntry = z.object({
  id: z.string(),
  file_name: z.string(),
  file_size: z.number().int().nonnegative().optional().default(0),
  is_image: z.boolean(),
  export_path: z.string().nullable().optional()
})
const SearchFragment = z.object({
  queries: z.array(z.string()),
  results: z.array(z.object({
    url: z.string(),
    title: z.string().nullable().optional(),
    snippet: z.string().nullable().optional(),
    published_at: z.string().nullable().optional()
  })),
  status: z.string().optional(),
  stage_id: z.number().int().nullable().optional()
})
const OpenFragment = z.object({
  status: z.string(),
  url: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  stage_id: z.number().int().nullable().optional()
})
const ReadLinkFragment = z.object({
  results: z.array(z.object({ url: z.string().nullable().optional(), title: z.string().nullable().optional() }))
})
const FileFragment = z.object({ files: z.array(FileEntry) })

const SessionFile = z.object({
  id: z.string().min(1),
  title: z.string().nullable().optional(),
  current_message_id: z.number().int().nonnegative().nullable().optional(),
  inserted_at: ExportTime,
  messages: z.array(ExportMessage)
})

type ExportFragment = z.infer<typeof FragmentEnvelope>
type ExportMessage = z.infer<typeof ExportMessage>
type SessionFile = z.infer<typeof SessionFile>
type ExportFileEntry = z.infer<typeof FileEntry>

const fragment = <S extends z.ZodType>(schema: S, envelope: ExportFragment, type: string): z.infer<S> | undefined => {
  if (envelope.type !== type) return undefined
  const parsed = schema.safeParse(envelope)
  return parsed.success ? parsed.data : undefined
}

function parseTime(value: string, fallback: number): number {
  const time = Date.parse(value)
  return Number.isSafeInteger(time) && time >= 0 ? time : fallback
}

// Same branch rule as the DeepSeek exporter: the chain from the root to current_message_id, or
// to the message with the greatest id when the pointer is absent or unknown.
function selectBranch(file: SessionFile): ExportMessage[] {
  const byId = new Map<number, ExportMessage>()
  let newest: ExportMessage | undefined
  for (const message of file.messages) {
    if (byId.has(message.id)) throw new Rejection('deepseek-import-session', `重复的消息 id ${message.id}`)
    byId.set(message.id, message)
    if (!newest || message.id > newest.id) newest = message
  }
  if (!newest) throw new Rejection('deepseek-import-session', '会话没有消息')
  const current = file.current_message_id === null || file.current_message_id === undefined ? undefined : byId.get(file.current_message_id)
  const chain: ExportMessage[] = []
  for (let message = current ?? newest; ;) {
    if (chain.length === byId.size) throw new Rejection('deepseek-import-session', `消息 ${message.id} 的父链成环`)
    chain.push(message)
    if (message.parent_id === null) return chain.reverse()
    const parent = byId.get(message.parent_id)
    if (!parent) throw new Rejection('deepseek-import-session', `消息 ${message.id} 的父消息不存在`)
    message = parent
  }
}

export type ConvertedDeepSeekSession = { title: string | null; transcript: Transcript }

/**
 * Convert one DeepSeek conversation file into Workbench transcript entries (chat items) and
 * messages. Images are already in the attachment store; their ChatImage references come in by
 * FILE entry id.
 */
export function convertDeepSeekSession(file: SessionFile, options: { images?: ReadonlyMap<string, ChatImage>; now?: number } = {}): ConvertedDeepSeekSession {
  const chain = selectBranch(file)
  const entries: TranscriptEntry[] = []
  const messages: TranscriptMessage[] = []
  let lastAt = file.inserted_at
  let turns = 0
  let withdrawn = 0

  const notice = (id: string, at: number, level: 'info' | 'warning' | 'error', text: string): void => {
    entries.push({ at, item: { id, kind: 'notice', level, text } as ChatItemBody })
  }

  for (let index = 0; index < chain.length; index++) {
    const user = chain[index]!
    if (user.role !== 'USER') continue
    const next = chain[index + 1]
    const reply = next?.role === 'ASSISTANT' ? next : undefined
    if (reply) index += 1
    if (reply?.status === 'CONTENT_FILTER') {
      withdrawn += 1
      continue
    }
    turns += 1
    const userAt = Math.max(lastAt, parseTime(user.inserted_at, lastAt))
    lastAt = userAt

    const requestParts: string[] = []
    const images: ChatImage[] = []
    const cards: string[] = []
    for (const envelope of user.fragments) {
      if (envelope.type === 'REQUEST' && typeof envelope.content === 'string') requestParts.push(envelope.content)
      const filePart = fragment(FileFragment, envelope, 'FILE')
      if (filePart) {
        for (const file of filePart.files) {
          const image = file.is_image ? options.images?.get(file.id) : undefined
          if (image) images.push({ ...image, name: file.file_name })
          else cards.push(`[附件：${file.file_name}（${file.file_size ?? 0} 字节）]`)
        }
      }
    }
    const userText = [...requestParts, ...cards].filter((part) => part.length > 0).join('\n')
    entries.push({ at: userAt, item: { id: `u:${user.id}`, kind: 'user', text: userText, images } as ChatItemBody })
    messages.push({ at: userAt, role: 'user', text: userText, ref: String(user.id) })

    if (!reply) {
      notice(`notice:${user.id}:no-reply`, userAt, 'error', 'DeepSeek 导出里这条提问没有回答。')
      continue
    }
    if (reply.status !== 'FINISHED') {
      notice(`notice:${reply.id}:unfinished`, userAt, 'error', `DeepSeek 导出里这条回复状态为 ${reply.status}，没有导入回答正文。`)
      continue
    }
    const replyAt = Math.max(userAt, parseTime(reply.inserted_at, userAt))
    lastAt = replyAt

    const thoughts: string[] = []
    const texts: string[] = []
    const links: string[] = []
    const toolItems: TranscriptEntry[] = []
    let template = false
    let toolIndex = 0

    for (const envelope of reply.fragments) {
      if (envelope.type === 'THINK' && typeof envelope.content === 'string') thoughts.push(envelope.content)
      if (envelope.type === 'TEMPLATE_RESPONSE') template = true
      if (envelope.type === 'RESPONSE' && typeof envelope.content === 'string') texts.push(envelope.content)
      const searched = fragment(SearchFragment, envelope, 'TOOL_SEARCH')
      if (searched) {
        toolIndex += 1
        const resultLines = searched.results.map((result) => {
          const title = result.title && result.title.length > 0 ? result.title : result.url
          const snippet = result.snippet ? ` — ${result.snippet.replace(/\s+/g, ' ')}` : ''
          return `- [${title}](${result.url})${snippet}`
        })
        const status = searched.status === 'FAILED' ? 'failed' : 'done'
        toolItems.push({
          at: replyAt,
          item: {
            id: `tool:${reply.id}:search:${toolIndex}`,
            kind: 'tool',
            name: 'web_search',
            title: searched.queries.join('；').slice(0, 300),
            description: null,
            input: JSON.stringify({ queries: searched.queries }),
            status,
            output: status === 'failed' ? '联网搜索失败。' : resultLines.join('\n') || '没有搜索结果。',
            diffs: []
          } as ChatItemBody
        })
      }
      const opened = fragment(OpenFragment, envelope, 'TOOL_OPEN')
      if (opened && opened.url) {
        toolIndex += 1
        const status = opened.status === 'FAILED' ? 'failed' : 'done'
        const title = opened.title && opened.title.length > 0 ? opened.title : opened.url
        toolItems.push({
          at: replyAt,
          item: {
            id: `tool:${reply.id}:fetch:${toolIndex}`,
            kind: 'tool',
            name: 'web_fetch',
            title: title.slice(0, 300),
            description: null,
            input: JSON.stringify({ url: opened.url }),
            status,
            output: status === 'failed' ? '打开网页失败。' : `已打开 ${title}（${opened.url}）`,
            diffs: []
          } as ChatItemBody
        })
      }
      if (envelope.type === 'READ_LINK') {
        const readLinks = fragment(ReadLinkFragment, envelope, 'READ_LINK')
        for (const link of readLinks?.results ?? []) {
          const title = link.title?.trim() ?? ''
          const url = link.url?.trim() ?? ''
          if (url) links.push(`- [${title || url}](${url})`)
          else if (title) links.push(`- ${title}`)
        }
      }
    }

    if (template && thoughts.length === 0 && toolItems.length === 0 && texts.length === 0) {
      notice(`notice:${reply.id}:template`, replyAt, 'error', 'DeepSeek 导出里这条是模板回答，没有导入。')
      continue
    }
    if (thoughts.join('').trim().length > 0) {
      entries.push({
        at: userAt,
        item: { id: `r:${reply.id}`, kind: 'reasoning', text: thoughts.join('\n\n'), streaming: false } as ChatItemBody
      })
    }
    entries.push(...toolItems)
    const assistantText = [...texts, ...links].filter((part) => part.trim().length > 0).join('\n\n')
    if (assistantText.trim().length > 0) {
      entries.push({
        at: replyAt,
        item: { id: `a:${reply.id}`, kind: 'assistant', text: assistantText, streaming: false } as ChatItemBody
      })
      messages.push({ at: replyAt, role: 'assistant', text: assistantText, ref: String(user.id) })
    } else {
      notice(`notice:${reply.id}:empty`, replyAt, 'error', 'DeepSeek 导出里这条回答没有可导入的内容。')
    }
  }

  if (turns === 0) {
    throw new Rejection('deepseek-import-session', withdrawn > 0 ? '全部提问都被内容过滤撤回，没有可导入的轮次' : '会话没有可导入的提问')
  }
  const normalized = file.title?.replace(/\s+/g, ' ').trim() ?? ''
  return {
    title: normalized.length > 0 ? normalized.slice(0, 80) : null,
    transcript: { entries, messages }
  }
}

type CollectOptions = { select: (name: string) => boolean }

async function collectZipEntries(path: string, options: CollectOptions): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    open(path, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) {
        reject(new Rejection('deepseek-import-archive', `无法读取压缩包：${error instanceof Error ? error.message : '不是有效的 ZIP'}`))
        return
      }
      const entries = new Map<string, Buffer>()
      let failed = false
      const fail = (reason: unknown): void => {
        if (failed) return
        failed = true
        try {
          zip.close()
        } catch {
          // Closing twice is harmless.
        }
        reject(reason)
      }
      zip.on('error', (zipError) => fail(new Rejection('deepseek-import-archive', `读取压缩包失败：${zipError.message}`)))
      zip.on('end', () => {
        if (!failed) resolve(entries)
      })
      zip.on('entry', (entry: Entry) => {
        if (!options.select(entry.fileName) || entry.uncompressedSize > DEEPSEEK_IMPORT_MAX_ENTRY_BYTES) {
          zip.readEntry()
          return
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            fail(new Rejection('deepseek-import-archive', `无法读取 ${entry.fileName}`))
            return
          }
          const chunks: Buffer[] = []
          let size = 0
          let oversized = false
          stream.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > DEEPSEEK_IMPORT_MAX_ENTRY_BYTES) {
              oversized = true
              chunks.length = 0
            } else {
              chunks.push(chunk)
            }
          })
          stream.on('error', (readError) => fail(new Rejection('deepseek-import-archive', `读取 ${entry.fileName} 失败：${readError.message}`)))
          stream.on('end', () => {
            if (!failed) {
              if (!oversized) entries.set(entry.fileName, Buffer.concat(chunks))
              zip.readEntry()
            }
          })
        })
      })
      zip.readEntry()
    })
  })
}

function sortedIndex(index: z.infer<typeof Index>): z.infer<typeof Index> {
  return [...index].sort((left, right) =>
    right.updated_at - left.updated_at || right.inserted_at - left.inserted_at || right.id.localeCompare(left.id))
}

function safeSessionId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_')
}

/**
 * Import DeepSeek export archives at `path`. Throws Rejection for archive-level failures; a
 * single conversation that cannot be parsed is reported in `skipped` and the rest continue.
 */
export async function importDeepSeekExport(
  path: string,
  options: { agent: AgentKind; projectPaths: readonly string[]; maxSessions?: number },
  deps: DeepSeekImportDeps
): Promise<DeepSeekImportResult> {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) throw new Rejection('deepseek-import-archive', `找不到导出文件：${path}`)
  if (info.size > DEEPSEEK_IMPORT_MAX_ARCHIVE_BYTES) throw new Rejection('deepseek-import-archive', '导出文件超过 512MB 上限')

  const firstPass = await collectZipEntries(path, {
    select: (name) => name === MANIFEST_ENTRY || name === INDEX_ENTRY || CONVERSATION_ENTRY.test(name)
  })
  const manifestBytes = firstPass.get(MANIFEST_ENTRY)
  if (!manifestBytes) throw new Rejection('deepseek-import-archive', '压缩包里没有 manifest.json')
  let manifest: z.infer<typeof Manifest>
  try {
    manifest = Manifest.parse(JSON.parse(manifestBytes.toString('utf8')))
  } catch {
    throw new Rejection('deepseek-import-archive', 'manifest.json 无法解析')
  }
  if (manifest.export_format_version !== 3) {
    throw new Rejection('deepseek-import-archive', `只支持 export_format_version 3 的导出（这个是 ${manifest.export_format_version}）`)
  }
  const indexBytes = firstPass.get(INDEX_ENTRY)
  if (!indexBytes) throw new Rejection('deepseek-import-archive', '压缩包里没有 chat_session_index.json')
  let index: z.infer<typeof Index>
  try {
    index = Index.parse(JSON.parse(indexBytes.toString('utf8')))
  } catch {
    throw new Rejection('deepseek-import-archive', 'chat_session_index.json 无法解析')
  }
  if (index.length === 0) throw new Rejection('deepseek-import-archive', '导出里没有会话')
  const sorted = sortedIndex(index)
  const limit = Math.min(Math.max(Math.trunc(options.maxSessions ?? DEEPSEEK_IMPORT_DEFAULT_MAX_SESSIONS), 1), DEEPSEEK_IMPORT_MAX_SESSIONS)
  const chosen = sorted.slice(0, limit)

  const imagesBySession = await collectZipEntries(path, {
    select: (name) => chosen.some((row) => name.startsWith(FILES_DIRECTORY(row.id)) || name.startsWith(FILES_DIRECTORY(safeSessionId(row.id))))
  })

  const result: DeepSeekImportResult = {
    imported: [],
    total: index.length,
    omitted: Math.max(0, index.length - chosen.length),
    skipped: []
  }

  for (const row of chosen) {
    try {
      const sessionId = safeSessionId(row.id)
      const sessionBytes = firstPass.get(`chat_sessions/${row.id}.json`) ?? firstPass.get(`chat_sessions/${sessionId}.json`)
      if (!sessionBytes) throw new Rejection('deepseek-import-session', '导出里没有这个会话的文件')
      let session: SessionFile
      try {
        session = SessionFile.parse(JSON.parse(sessionBytes.toString('utf8')))
      } catch {
        throw new Rejection('deepseek-import-session', '会话 JSON 无法解析')
      }

      // Store exported images first; files not stored become readable file cards.
      const images = new Map<string, ChatImage>()
      const directories = [FILES_DIRECTORY(row.id), FILES_DIRECTORY(sessionId)]
      const directoryOf = (name: string) => directories.find((directory) => name.startsWith(directory))
      for (const message of session.messages) {
        for (const envelope of message.fragments) {
          const filePart = fragment(FileFragment, envelope, 'FILE')
          if (!filePart) continue
          for (const file of filePart.files) {
            if (!file.is_image || images.has(file.id)) continue
            const exportPath = file.export_path?.replace(/\\/g, '/')
            const byPath = exportPath ? imagesBySession.get(exportPath) : undefined
            const byName = byPath ?? [...imagesBySession.entries()].find(([name]) => directoryOf(name) !== undefined && name.endsWith(`/${file.file_name}`))?.[1]
            if (!byName) continue
            try {
              const stored = await deps.attachments.put(byName)
              images.set(file.id, { id: stored.id, width: stored.width, height: stored.height })
            } catch {
              // An image the attachment store refuses stays a file card.
            }
          }
        }
      }

      const converted = convertDeepSeekSession(session, { images })
      const title = converted.title ?? '导入的 DeepSeek 会话'
      const created = await deps.conversations.create(options.agent, options.projectPaths, undefined, { deferStart: true, title })
      const conversation = deps.conversations.importStage(created.id, options.agent, null, converted.transcript, { text: title, locked: true })
      result.imported.push({ id: conversation.id, title: conversation.title })
    } catch (error) {
      result.skipped.push({
        id: row.id,
        title: null,
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return result
}
