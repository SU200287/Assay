import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fromBuffer } from 'yauzl'
import { afterEach, describe, expect, it } from 'vitest'
import { ChatItem, Conversation, ConversationStage } from '@antumi/protocol'
import { ConversationExporter, renderConversationMarkdown, type ExportConversations } from './conversation-export'

const ID = '00000000-0000-4000-8000-0000000000f1'
const STAGE = '00000000-0000-4000-8000-0000000000f2'
const CHILD = '00000000-0000-4000-8000-0000000000f3'
const FORK = '00000000-0000-4000-8000-0000000000f4'
const ATTACHMENT = 'a'.repeat(64) + '.png'

const conversation = (id: string, patch: Record<string, unknown> = {}): Conversation => Conversation.parse({
  id,
  title: '修复登录问题',
  titleLocked: false,
  agent: 'claude',
  workspacePath: 'E:\\proj',
  projectPaths: ['E:\\proj'],
  managedWorkspace: false,
  sessionId: 'sess-1',
  createdAt: 1000,
  updatedAt: 2000,
  ...patch
})

const stage = (id: string, conversationId: string): ConversationStage => ConversationStage.parse({
  id,
  conversationId,
  agent: 'claude',
  providerSessionId: null,
  sessionId: 'sess-1',
  receivedSequence: 0,
  startedAt: 1000,
  endedAt: 1500,
  exitCode: 0
})

const item = (base: Record<string, unknown>, more: Record<string, unknown>): ChatItem => ChatItem.parse({ revision: 1, at: 1100, ...base, ...more })

const chatItems: ChatItem[] = [
  item({ id: 'u:1', stageId: STAGE, kind: 'user' }, { text: '请检查登录', images: [{ id: ATTACHMENT, width: 2, height: 2, name: 'shot.png' }] }),
  item({ id: 'r:1', stageId: STAGE, kind: 'reasoning' }, { text: '先看一下登录模块。', streaming: false }),
  item({ id: 'tool:1', stageId: STAGE, kind: 'tool' }, {
    name: 'Read', title: 'src/login.ts', description: null, input: '{"path":"src/login.ts"}', status: 'done',
    output: 'export const login = () => true', diffs: [{ path: 'src/login.ts', change: 'update', patch: '+x' }]
  }),
  item({ id: 'a:1', stageId: STAGE, kind: 'assistant' }, { text: '找到问题了，登录检查写反了。', streaming: false }),
  item({ id: 'n:1', stageId: STAGE, kind: 'notice' }, { level: 'warning', text: '测试尚未运行' })
]

let temp: string | undefined
afterEach(() => {
  if (temp) rmSync(temp, { recursive: true, force: true })
  temp = undefined
})

function readZip(buffer: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error('no zip'))
      const entries = new Map<string, Buffer>()
      zip.on('error', reject)
      zip.on('end', () => resolve(entries))
      zip.on('entry', (entry) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return reject(streamError ?? new Error('no stream'))
          const chunks: Buffer[] = []
          stream.on('data', (chunk: Buffer) => chunks.push(chunk))
          stream.on('end', () => {
            entries.set(entry.fileName, Buffer.concat(chunks))
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

function setup(): { exporter: ConversationExporter; root: string } {
  temp = mkdtempSync(path.join(os.tmpdir(), 'antumi-export-'))
  const root = temp
  const attachmentFile = path.join(root, 'attachment.png')
  writeFileSync(attachmentFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
  const conversations: ExportConversations = {
    get: (id) => {
      if (id === ID) return conversation(ID)
      if (id === CHILD) return conversation(CHILD, { parentConversationId: ID, title: '子任务' })
      if (id === FORK) return conversation(FORK, { forkedFromId: ID, title: '分叉会话' })
      throw new Error('missing')
    },
    stages: (id) => id === ID || id === CHILD || id === FORK ? [stage(id === ID ? STAGE : `00000000-0000-4000-8000-0000000000${id === CHILD ? 'f5' : 'f6'}`, id)] : [],
    stageChatItems: (id, stageId) => id === ID ? chatItems : [
      ChatItem.parse({ id: 'u:child', stageId, revision: 1, at: 1, kind: 'user', text: '子会话图片', images: [{ id: ATTACHMENT, width: 2, height: 2 }] }),
      ChatItem.parse({ id: 'a:child', stageId, revision: 1, at: 2, kind: 'assistant', text: `来自 ${id}`, streaming: false })
    ],
    listAll: () => [conversation(ID), conversation(CHILD, { parentConversationId: ID, title: '子任务' }), conversation(FORK, { forkedFromId: ID, title: '分叉会话' })]
  }
  const exporter = new ConversationExporter({
    conversations,
    attachments: { pathOf: async (id) => id === ATTACHMENT ? attachmentFile : null },
    directory: path.join(root, 'exports'),
    now: () => 5000
  })
  return { exporter, root }
}

describe('conversation export', () => {
  it('renders a portable Markdown record of stages and items', () => {
    const { exporter } = setup()
    const result = exporter.markdown(ID)
    expect(result.filename).toBe('修复登录问题-00000000.md')
    const markdown = result.markdown
    expect(markdown).toContain('# 修复登录问题')
    expect(markdown).toContain('## 阶段 1 · Claude')
    expect(markdown).toContain('> 请检查登录')
    expect(markdown).toContain('![shot.png](attachments/' + ATTACHMENT + ')')
    expect(markdown).toContain('<summary>思考过程</summary>')
    expect(markdown).toContain('先看一下登录模块。')
    expect(markdown).toContain('<summary>工具调用：Read — src/login.ts（done）</summary>')
    expect(markdown).toContain('export const login = () => true')
    expect(markdown).toContain('找到问题了，登录检查写反了。')
    expect(markdown).toContain('测试尚未运行')
    expect(markdown.endsWith('\n')).toBe(true)
  })

  it('writes a ZIP with Markdown, full JSON, attachments and child conversations', async () => {
    const { exporter, root } = setup()
    const result = await exporter.zip(ID)
    expect(result.filename).toBe('修复登录问题-00000000.zip')
    expect(result.path.startsWith(path.join(root, 'exports'))).toBe(true)
    expect(existsSync(result.path)).toBe(true)
    expect(result.bytes).toBe(readFileSync(result.path).byteLength)

    const entries = await readZip(readFileSync(result.path))
    expect([...entries.keys()].sort()).toEqual([
      `attachments/${ATTACHMENT}`,
      `children/${CHILD}/session.json`,
      `children/${CHILD}/session.md`,
      `children/${FORK}/session.json`,
      `children/${FORK}/session.md`,
      'session.json',
      'session.md'
    ])
    expect(entries.get(`attachments/${ATTACHMENT}`)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    expect(entries.get('session.md')?.toString('utf8')).toContain('修复登录问题')
    const main = JSON.parse(entries.get('session.json')?.toString('utf8') ?? '{}')
    expect(main.version).toBe(1)
    expect(main.conversation.id).toBe(ID)
    expect(main.stages[0].items.map((entry: { id: string }) => entry.id)).toEqual(['u:1', 'r:1', 'tool:1', 'a:1', 'n:1'])
    const childMarkdown = entries.get(`children/${CHILD}/session.md`)?.toString('utf8') ?? ''
    expect(childMarkdown).toContain('来自 ' + CHILD)
    expect(childMarkdown).toContain('../../attachments/' + ATTACHMENT)
  })

  it('rejects exporting a conversation that does not exist', () => {
    const { exporter } = setup()
    expect(() => exporter.markdown('00000000-0000-4000-8000-00000000ffff')).toThrow('missing')
    expect(renderConversationMarkdown(conversation(ID), [], new Map(), 5000)).toContain('# 修复登录问题')
  })
})
