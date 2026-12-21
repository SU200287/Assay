import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildZip } from './zip-writer'
import { convertDeepSeekSession, importDeepSeekExport } from './deepseek-import'
import type { Conversation } from '@antumi/protocol'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAARSURBVBhXY/jPwABC/xlgAAAz3gP9YIrDlwAAAABJRU5ErkJggg==', 'base64')

const message = (id: number, parent: number | null, role: 'USER' | 'ASSISTANT', status: string, at: string, fragments: unknown[]) => ({
  id, parent_id: parent, role, status, inserted_at: at, fragments
})

const session = (overrides: Record<string, unknown> = {}) => ({
  id: 's1',
  title: '导出会话',
  inserted_at: '2026-01-01T00:00:00.000Z',
  current_message_id: 8,
  messages: [
    message(1, null, 'USER', 'FINISHED', '2026-01-01T00:00:01.000Z', [{ type: 'REQUEST', content: '问题一' }]),
    message(2, 1, 'ASSISTANT', 'FINISHED', '2026-01-01T00:00:02.000Z', [
      { type: 'THINK', content: '思考一' },
      { type: 'TOOL_SEARCH', queries: ['q1'], results: [{ url: 'https://example.com/a', title: 'A', snippet: '摘要' }] },
      { type: 'RESPONSE', content: '回答一' }
    ]),
    message(3, 1, 'USER', 'FINISHED', '2026-01-01T00:00:03.000Z', [{ type: 'REQUEST', content: '被过滤的问题' }]),
    message(4, 3, 'ASSISTANT', 'CONTENT_FILTER', '2026-01-01T00:00:04.000Z', [{ type: 'RESPONSE', content: '被撤回的回答' }]),
    message(5, 2, 'USER', 'FINISHED', '2026-01-01T00:00:05.000Z', [{ type: 'REQUEST', content: '问题二' }]),
    message(6, 5, 'ASSISTANT', 'FINISHED', '2026-01-01T00:00:06.000Z', [
      { type: 'TOOL_OPEN', status: 'FINISHED', url: 'https://example.org/page', title: '示例页' },
      { type: 'READ_LINK', results: [{ url: 'https://example.org/ref', title: '参考' }] },
      { type: 'RESPONSE', content: '回答二' }
    ]),
    message(7, 6, 'USER', 'FINISHED', '2026-01-01T00:00:07.000Z', [{ type: 'REQUEST', content: '问题三' }]),
    message(8, 7, 'ASSISTANT', 'FINISHED', '2026-01-01T00:00:08.000Z', [{ type: 'RESPONSE', content: '回答三' }])
  ],
  ...overrides
})

let temp: string | undefined
afterEach(() => {
  if (temp) rmSync(temp, { recursive: true, force: true })
  temp = undefined
})

describe('DeepSeek session conversion', () => {
  it('follows the selected branch, maps thinking/tools/links and drops filtered turns', () => {
    const converted = convertDeepSeekSession(session() as never)
    const ids = converted.transcript.entries.map((entry) => entry.item.id)
    expect(ids).toEqual(['u:1', 'r:2', 'tool:2:search:1', 'a:2', 'u:5', 'tool:6:fetch:1', 'a:6', 'u:7', 'a:8'])
    expect(converted.title).toBe('导出会话')
    const entries = new Map(converted.transcript.entries.map((entry) => [entry.item.id, entry.item]))
    expect(entries.get('u:1')).toMatchObject({ kind: 'user', text: '问题一' })
    expect(entries.get('r:2')).toMatchObject({ kind: 'reasoning', text: '思考一', streaming: false })
    expect(entries.get('tool:2:search:1')).toMatchObject({ kind: 'tool', name: 'web_search', status: 'done' })
    expect(entries.get('tool:2:search:1')).toMatchObject({ output: expect.stringContaining('[A](https://example.com/a) — 摘要') })
    expect(entries.get('a:6')).toMatchObject({ kind: 'assistant', text: expect.stringContaining('回答二') })
    expect(entries.get('a:6')).toMatchObject({ text: expect.stringContaining('[参考](https://example.org/ref)') })
    expect(converted.transcript.messages.map((entry) => `${entry.role}:${entry.text.slice(0, 3)}`)).toEqual(['user:问题一', 'assistant:回答一', 'user:问题二', 'assistant:回答二', 'user:问题三', 'assistant:回答三'])
    expect(converted.transcript.entries.map((entry) => entry.at)).toEqual([...converted.transcript.entries.map((entry) => entry.at)].sort((a, b) => a - b))
  })

  it('falls back to the newest message when current_message_id is missing and reports unfinished replies', () => {
    const file = session({ current_message_id: null, messages: [
      message(1, null, 'USER', 'FINISHED', '2026-01-01T00:00:01.000Z', [{ type: 'REQUEST', content: 'q' }]),
      message(2, 1, 'ASSISTANT', 'FAILED', '2026-01-01T00:00:02.000Z', [{ type: 'RESPONSE', content: 'partial' }])
    ] })
    const converted = convertDeepSeekSession(file as never)
    expect(converted.transcript.entries.map((entry) => entry.item.kind)).toEqual(['user', 'notice'])
    expect(converted.transcript.entries[1]?.item).toMatchObject({ kind: 'notice', level: 'error', text: expect.stringContaining('FAILED') })
  })

  it('turns files into image attachments when saved and file cards otherwise', () => {
    const file = session({ current_message_id: 2, messages: [
      message(1, null, 'USER', 'FINISHED', '2026-01-01T00:00:01.000Z', [{ type: 'REQUEST', content: '看图' }, { type: 'FILE', files: [
        { id: 'img1', file_name: 'shot.png', file_size: 124, is_image: true, export_path: 'chat_sessions/s1_files/shot.png' },
        { id: 'doc1', file_name: 'report.pdf', file_size: 2048, is_image: false, export_path: null }
      ] }]),
      message(2, 1, 'ASSISTANT', 'FINISHED', '2026-01-01T00:00:02.000Z', [{ type: 'RESPONSE', content: '好' }])
    ] })
    const converted = convertDeepSeekSession(file as never, { images: new Map([['img1', { id: 'attachment-id.png', width: 2, height: 2 }]]) })
    const user = converted.transcript.entries[0]?.item
    expect(user).toMatchObject({ kind: 'user', text: expect.stringContaining('[附件：report.pdf（2048 字节）]') })
    expect(user).toMatchObject({ kind: 'user', images: [{ id: 'attachment-id.png', width: 2, height: 2, name: 'shot.png' }] })
  })

  it('rejects a session whose questions were all withdrawn', () => {
    const file = session({ current_message_id: 2, messages: [
      message(1, null, 'USER', 'FINISHED', '2026-01-01T00:00:01.000Z', [{ type: 'REQUEST', content: 'q' }]),
      message(2, 1, 'ASSISTANT', 'CONTENT_FILTER', '2026-01-01T00:00:02.000Z', [{ type: 'RESPONSE', content: 'x' }])
    ] })
    expect(() => convertDeepSeekSession(file as never)).toThrow('内容过滤')
  })
})

describe('DeepSeek export import', () => {
  const makeZip = (entries: Record<string, Buffer | string>) => {
    temp = mkdtempSync(path.join(os.tmpdir(), 'deepseek-import-'))
    const file = path.join(temp, 'deepseek_data-test.zip')
    writeFileSync(file, buildZip(Object.entries(entries).map(([name, data]) => ({ name, data }))))
    return file
  }

  const makeDeps = () => {
    const created: Array<{ args: unknown[] }> = []
    const imported: Array<{ id: string; transcript: { entries: unknown[]; messages: unknown[] }; providerSessionId: string | null }> = []
    let counter = 0
    const deps = {
      conversations: {
        create: async (...args: unknown[]) => {
          counter += 1
          created.push({ args })
          return { id: `00000000-0000-4000-8000-00000000000${counter}`, title: String(args[0]) } as unknown as Conversation
        },
        importStage: (id: string, _agent: unknown, providerSessionId: string | null, transcript: { entries: unknown[]; messages: unknown[] }, title: { text: string; locked: boolean }) => {
          imported.push({ id, transcript, providerSessionId })
          return { id, title: title.text } as unknown as Conversation
        }
      },
      attachments: {
        put: async () => ({ id: 'img-attachment.png', width: 2, height: 2, mime: 'image/png', size: PNG.length })
      }
    }
    return { deps, created, imported }
  }

  it('imports conversations in updated order, stores images and respects maxSessions', async () => {
    const file = makeZip({
      'manifest.json': JSON.stringify({ export_format_version: 3 }),
      'chat_session_index.json': JSON.stringify([
        { id: 'old', inserted_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' },
        { id: 'new', inserted_at: '2026-01-02T00:00:00.000Z', updated_at: '2026-01-03T00:00:00.000Z' }
      ]),
      'chat_sessions/new.json': JSON.stringify({
        id: 'new', title: '新会话', inserted_at: '2026-01-02T00:00:00.000Z', current_message_id: 2,
        messages: [
          message(1, null, 'USER', 'FINISHED', '2026-01-02T00:00:01.000Z', [{ type: 'REQUEST', content: '看图' }, { type: 'FILE', files: [{ id: 'img1', file_name: 'shot.png', file_size: 124, is_image: true, export_path: 'chat_sessions/new_files/shot.png' }] }]),
          message(2, 1, 'ASSISTANT', 'FINISHED', '2026-01-02T00:00:02.000Z', [{ type: 'RESPONSE', content: '看到了' }])
        ]
      }),
      'chat_sessions/new_files/shot.png': PNG,
      'chat_sessions/old.json': JSON.stringify({
        id: 'old', title: '旧会话', inserted_at: '2026-01-01T00:00:00.000Z', current_message_id: 2,
        messages: [
          message(1, null, 'USER', 'FINISHED', '2026-01-01T00:00:01.000Z', [{ type: 'REQUEST', content: '旧问题' }]),
          message(2, 1, 'ASSISTANT', 'FINISHED', '2026-01-01T00:00:02.000Z', [{ type: 'RESPONSE', content: '旧回答' }])
        ]
      })
    })
    const { deps, created, imported } = makeDeps()
    const limited = await importDeepSeekExport(file, { agent: 'claude', projectPaths: ['E:\\proj'], maxSessions: 1 }, deps as never)
    expect(limited).toMatchObject({ total: 2, omitted: 1, skipped: [] })
    expect(limited.imported).toHaveLength(1)
    expect(created[0]?.args[0]).toBe('claude')
    expect(created[0]?.args[1]).toEqual(['E:\\proj'])
    expect(created[0]?.args[3]).toMatchObject({ deferStart: true, title: '新会话' })
    expect(imported[0]?.providerSessionId).toBeNull()
    const userItem = (imported[0]?.transcript.entries[0] as { item: { kind: string; images: Array<{ id: string }> } }).item
    expect(userItem.images[0]?.id).toBe('img-attachment.png')

    const full = await importDeepSeekExport(file, { agent: 'claude', projectPaths: [] }, deps as never)
    expect(full).toMatchObject({ total: 2, omitted: 0 })
    expect(full.imported.map((entry) => entry.title)).toEqual(['新会话', '旧会话'])
  })

  it('reports conversations that cannot be converted in skipped and keeps going', async () => {
    const file = makeZip({
      'manifest.json': JSON.stringify({ export_format_version: 3 }),
      'chat_session_index.json': JSON.stringify([
        { id: 'broken', inserted_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z' },
        { id: 'good', inserted_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }
      ]),
      'chat_sessions/broken.json': '{not json',
      'chat_sessions/good.json': JSON.stringify({
        id: 'good', title: null, inserted_at: '2026-01-01T00:00:00.000Z', current_message_id: 2,
        messages: [
          message(1, null, 'USER', 'FINISHED', '2026-01-01T00:00:01.000Z', [{ type: 'REQUEST', content: 'q' }]),
          message(2, 1, 'ASSISTANT', 'FINISHED', '2026-01-01T00:00:02.000Z', [{ type: 'RESPONSE', content: 'a' }])
        ]
      })
    })
    const { deps } = makeDeps()
    const result = await importDeepSeekExport(file, { agent: 'claude', projectPaths: [] }, deps as never)
    expect(result.imported).toHaveLength(1)
    expect(result.imported[0]?.title).toBe('导入的 DeepSeek 会话')
    expect(result.skipped).toEqual([{ id: 'broken', title: null, reason: expect.stringContaining('无法解析') }])
  })

  it('rejects archives without a manifest or with another format version', async () => {
    const noManifest = makeZip({ 'chat_session_index.json': '[]' })
    const { deps } = makeDeps()
    await expect(importDeepSeekExport(noManifest, { agent: 'claude', projectPaths: [] }, deps as never)).rejects.toThrow('manifest.json')
    rmSync(temp!, { recursive: true, force: true })
    temp = undefined
    const oldVersion = makeZip({ 'manifest.json': JSON.stringify({ export_format_version: 2 }), 'chat_session_index.json': '[]' })
    await expect(importDeepSeekExport(oldVersion, { agent: 'claude', projectPaths: [] }, deps as never)).rejects.toThrow('export_format_version 3')
  })
})
