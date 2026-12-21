import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { agentDescriptor, type ChatImage, type ChatItem, type Conversation, type ConversationStage } from '@antumi/protocol'
import type { AttachmentStore } from './attachment-store'
import type { ConversationService } from './conversation-service'
import { Rejection } from './rejection'
import { buildZip, type ZipEntry } from './zip-writer'

// Conversation export: a portable Markdown record plus a ZIP with the same record, the full items
// as JSON, referenced attachments, and child conversations (delegated members and forks). The
// Markdown is what the user copies or reads; the JSON is what can be re-imported later.

export const EXPORT_VERSION = 1

export type ExportConversations = Pick<ConversationService, 'get' | 'stages' | 'stageChatItems' | 'listAll'>

export type ConversationExportDeps = {
  conversations: ExportConversations
  attachments: Pick<AttachmentStore, 'pathOf'>
  directory: string
  now?: () => number
}

type StageItems = ReadonlyMap<string, readonly ChatItem[]>

function iso(at: number | null | undefined): string {
  return at === null || at === undefined ? '' : new Date(at).toISOString()
}

function fileStem(conversation: Conversation): string {
  const safe = conversation.title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
  return `${safe || 'session'}-${conversation.id.slice(0, 8)}`
}

function fenced(text: string, language = ''): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${language}\n${text}\n${fence}`
}

function blockquote(text: string): string {
  return text.split('\n').map((line) => (line.length > 0 ? `> ${line}` : '>')).join('\n')
}

function imageLinks(images: readonly ChatImage[] | undefined, attachmentBase: string): string {
  return (images ?? [])
    .map((image) => `![${(image.name ?? image.id).replace(/[\[\]\n]/g, ' ')}](${attachmentBase}attachments/${image.id})`)
    .join('\n')
}

function detailBlock(summary: string, body: string): string {
  return `<details>\n<summary>${summary}</summary>\n\n${body.trim()}\n\n</details>`
}

function renderTool(item: Extract<ChatItem, { kind: 'tool' }>, attachmentBase: string): string {
  const parts: string[] = []
  if (item.description) parts.push(item.description)
  if (item.input) parts.push(`输入：\n\n${fenced(item.input)}`)
  if (item.output) parts.push(`输出：\n\n${fenced(item.output)}`)
  if (item.diffs.length > 0) parts.push(`改动文件：\n\n- ${item.diffs.map((diff) => `\`${diff.path}\``).join('\n- ')}`)
  const images = imageLinks(item.images, attachmentBase)
  if (images) parts.push(images)
  const title = item.title ? ` — ${item.title}` : ''
  return detailBlock(`工具调用：${item.name}${title}（${item.status}）`, parts.join('\n\n'))
}

/** Render one chat item as portable Markdown; items without a useful record render as ''. */
export function renderChatItem(item: ChatItem, attachmentBase = ''): string {
  switch (item.kind) {
    case 'user': {
      const images = imageLinks(item.images, attachmentBase)
      return [blockquote(item.text || '（空消息）'), images].filter(Boolean).join('\n\n')
    }
    case 'assistant':
      return `${item.text}${item.streaming ? '\n\n（导出时这条回复仍在输出）' : ''}`
    case 'reasoning': {
      if (item.text.trim() === '') return ''
      return detailBlock(`思考过程${item.streaming ? '（仍在输出）' : ''}`, fenced(item.text))
    }
    case 'tool':
      return renderTool(item, attachmentBase)
    case 'approval':
      return detailBlock(
        `审批：${item.title}（${item.resolution ?? '待处理'}）`,
        [item.detail ?? '', item.reason ? `原因：${item.reason}` : ''].filter((part) => part.trim() !== '').join('\n\n') || '（无详情）'
      )
    case 'question':
      return detailBlock(
        `提问（${item.resolution ?? '待处理'}）`,
        fenced(JSON.stringify({ questions: item.questions, answers: item.answers }, null, 2), 'json')
      )
    case 'notice':
      return blockquote(`提示（${item.level}）：${item.text}`)
    case 'usageLimit':
      return blockquote(`用量限制：${item.message ?? '已触达'}${item.resetsAt ? `（重置时间：${iso(item.resetsAt)}）` : ''}`)
    default:
      return ''
  }
}

export function renderConversationMarkdown(
  conversation: Conversation,
  stages: readonly ConversationStage[],
  itemsByStage: StageItems,
  exportedAt: number,
  attachmentBase = ''
): string {
  const parts: string[] = []
  parts.push(`# ${conversation.title}`)
  const meta = [
    `- 会话 ID：\`${conversation.id}\``,
    `- Agent：${agentDescriptor(conversation.agent).label}`,
    `- 创建时间：${iso(conversation.createdAt)}`,
    `- 最后更新：${iso(conversation.updatedAt)}`,
    `- 工作区：\`${conversation.workspacePath}\``
  ]
  if (conversation.projectPaths.length > 1) meta.push(`- 项目：${conversation.projectPaths.map((project) => `\`${project}\``).join('、')}`)
  meta.push(`- 阶段数：${stages.length}`, `- 导出时间：${iso(exportedAt)}`)
  parts.push(meta.join('\n'))

  stages.forEach((stage, index) => {
    const header = `## 阶段 ${index + 1} · ${agentDescriptor(stage.agent).label}${stage.endedAt === null ? '（未结束）' : ''}`
    const timing = `> 开始：${iso(stage.startedAt)}${stage.endedAt !== null ? ` · 结束：${iso(stage.endedAt)}` : ''}`
    const items = (itemsByStage.get(stage.id) ?? [])
      .map((item) => renderChatItem(item, attachmentBase))
      .filter((text) => text.trim() !== '')
    parts.push([header, timing, ...items].join('\n\n'))
  })
  return `${parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()}\n`
}

export function renderConversationJson(
  conversation: Conversation,
  stages: readonly ConversationStage[],
  itemsByStage: StageItems,
  exportedAt: number
): string {
  return JSON.stringify({
    version: EXPORT_VERSION,
    exportedAt,
    conversation,
    stages: stages.map((stage) => ({ ...stage, items: itemsByStage.get(stage.id) ?? [] }))
  }, null, 2)
}

export class ConversationExporter {
  private readonly now: () => number

  constructor(private readonly deps: ConversationExportDeps) {
    this.now = deps.now ?? (() => Date.now())
  }

  private load(id: string): { conversation: Conversation; stages: ConversationStage[]; itemsByStage: Map<string, ChatItem[]> } {
    const conversation = this.deps.conversations.get(id)
    const stages = this.deps.conversations.stages(id)
    const itemsByStage = new Map(stages.map((stage) => [stage.id, this.deps.conversations.stageChatItems(id, stage.id)]))
    return { conversation, stages, itemsByStage }
  }

  markdown(id: string): { markdown: string; filename: string } {
    const exportedAt = this.now()
    const { conversation, stages, itemsByStage } = this.load(id)
    return {
      markdown: renderConversationMarkdown(conversation, stages, itemsByStage, exportedAt),
      filename: `${fileStem(conversation)}.md`
    }
  }

  async zip(id: string): Promise<{ path: string; filename: string; bytes: number }> {
    const exportedAt = this.now()
    const { conversation } = this.load(id)
    const children = this.deps.conversations.listAll()
      .filter((candidate) => candidate.id !== id && (candidate.parentConversationId === id || candidate.forkedFromId === id))
    const entries: ZipEntry[] = []
    const copiedAttachments = new Set<string>()

    const addAttachments = async (items: readonly ChatItem[]): Promise<void> => {
      for (const item of items) {
        const images = item.kind === 'user' || item.kind === 'tool' ? item.images ?? [] : []
        for (const image of images) {
          if (copiedAttachments.has(image.id)) continue
          copiedAttachments.add(image.id)
          const file = await this.deps.attachments.pathOf(image.id).catch(() => null)
          if (!file) continue
          const bytes = await readFile(file).catch(() => null)
          if (bytes) entries.push({ name: `attachments/${image.id}`, data: bytes })
        }
      }
    }

    const addConversation = async (target: Conversation, prefix: string, attachmentBase: string): Promise<void> => {
      const stages = this.deps.conversations.stages(target.id)
      const itemsByStage = new Map(stages.map((stage) => [stage.id, this.deps.conversations.stageChatItems(target.id, stage.id)]))
      entries.push({ name: `${prefix}session.md`, data: renderConversationMarkdown(target, stages, itemsByStage, exportedAt, attachmentBase) })
      entries.push({ name: `${prefix}session.json`, data: renderConversationJson(target, stages, itemsByStage, exportedAt) })
      for (const items of itemsByStage.values()) await addAttachments(items)
    }

    await addConversation(conversation, '', '')
    for (const child of children) await addConversation(child, `children/${child.id}/`, '../../')

    if (entries.length === 0) throw new Rejection('export-failed', '没有可导出的会话内容')
    const buffer = buildZip(entries)
    await mkdir(this.deps.directory, { recursive: true, mode: 0o700 })
    const filename = `${fileStem(conversation)}.zip`
    const file = path.join(this.deps.directory, filename)
    await writeFile(file, buffer, { mode: 0o600 })
    return { path: file, filename, bytes: buffer.length }
  }
}
