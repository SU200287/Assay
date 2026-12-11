import { describe, expect, it } from 'vitest'
import type { ProjectContentMatch, ProjectFileMatch } from '@antumi/protocol'
import {
  buildPaletteSections,
  matchPaletteScore,
  matchPaletteText,
  paletteRowEffects,
  PALETTE_SETTINGS,
  type ActionCandidate,
  type BuildPaletteSectionsInput,
  type ConversationCandidate,
  type MessageCandidate,
  type PaletteRow,
  type TaskCandidate
} from './command-palette-search'

function conversation(overrides: Partial<ConversationCandidate> = {}): ConversationCandidate {
  return {
    id: 'conversation-1',
    title: '会话',
    project: 'app',
    updatedAt: 1,
    archived: false,
    active: false,
    ...overrides
  }
}

function task(overrides: Partial<TaskCandidate> = {}): TaskCandidate {
  return {
    id: 'task-1',
    title: '任务',
    details: '',
    project: 'app',
    status: 'pending',
    updatedAt: 1,
    conversationId: null,
    shortId: 'task-1',
    ...overrides
  }
}

function action(overrides: Partial<ActionCandidate> = {}): ActionCandidate {
  return {
    id: 'action-1',
    title: '打开设置',
    command: { type: 'open-settings' },
    ...overrides
  }
}

function file(overrides: Partial<ProjectFileMatch> = {}): ProjectFileMatch {
  return {
    path: 'C:/app/src/index.ts',
    root: 'C:/app',
    relative: 'src/index.ts',
    kind: 'file',
    ...overrides
  }
}

function content(overrides: Partial<ProjectContentMatch> = {}): ProjectContentMatch {
  return {
    path: 'C:/app/src/index.ts',
    root: 'C:/app',
    relative: 'src/index.ts',
    lineNumber: 12,
    preview: 'const needle = 1',
    ...overrides
  }
}

function message(overrides: Partial<MessageCandidate> = {}): MessageCandidate {
  return {
    conversationId: 'conversation-1',
    title: '部署讨论',
    snippet: '先部署到预发环境',
    query: '部署',
    updatedAt: 1,
    archived: false,
    ...overrides
  }
}

function input(overrides: Partial<BuildPaletteSectionsInput> = {}): BuildPaletteSectionsInput {
  return {
    query: '',
    actions: [],
    conversations: [],
    tasks: [],
    files: [],
    content: [],
    messages: [],
    settings: [],
    ...overrides
  }
}

function flatRows(rows: readonly { items: readonly PaletteRow[] }[]): PaletteRow[] {
  return rows.flatMap((section) => section.items)
}

describe('matchPaletteText / matchPaletteScore', () => {
  it('ranks exact, prefix, word start, substring and fuzzy matches in that order', () => {
    expect(matchPaletteText('设置', '设置')).toBe(5)
    expect(matchPaletteText('设置面板', '设置')).toBe(4)
    expect(matchPaletteText('打开 设置', '设置')).toBe(3)
    expect(matchPaletteText('打开设置', '设置')).toBe(2)
    expect(matchPaletteText('abcdef', 'ace')).toBe(1)
    expect(matchPaletteText('打开设置', '部署')).toBe(0)
  })

  it('requires every word and honours case and padding', () => {
    expect(matchPaletteScore('  Open Settings  ', 'OPEN settings')).toBe(5)
    expect(matchPaletteScore('Ollama local server', 'ollama server')).toBe(3)
    expect(matchPaletteScore('Ollama local server', 'ollama missing')).toBe(0)
  })
})

describe('buildPaletteSections', () => {
  it('shows actions, the active conversation first, and unfinished tasks when nothing is typed', () => {
    const sections = buildPaletteSections(
      input({
        actions: [action()],
        conversations: [
          conversation({ id: 'old', title: '旧会话', updatedAt: 10 }),
          conversation({ id: 'active', title: '当前会话', updatedAt: 1, active: true }),
          conversation({ id: 'archived', title: '已归档', updatedAt: 99, archived: true })
        ],
        tasks: [
          task({ id: 'pending', title: '待开始', status: 'pending', updatedAt: 5 }),
          task({ id: 'done', title: '已完成', status: 'done', updatedAt: 20 })
        ]
      })
    )

    expect(sections.map((section) => section.kind)).toEqual(['action', 'conversation', 'task'])
    expect(sections[1]?.items.map((row) => row.title)).toEqual(['当前会话', '旧会话'])
    expect(sections[2]?.items.map((row) => row.title)).toEqual(['待开始'])
  })

  it('puts the strongest match first and keeps section counts before capping', () => {
    const sections = buildPaletteSections(
      input({
        query: '设置',
        actions: [action({ id: 'settings', title: '打开设置' })],
        conversations: [
          conversation({ id: 'contains', title: '打开设置面板', updatedAt: 30 }),
          conversation({ id: 'exact', title: '设置', updatedAt: 1 })
        ],
        settings: PALETTE_SETTINGS,
        maxPerSection: 1,
        maxTotal: 30
      })
    )

    expect(sections[0]?.kind).toBe('conversation')
    expect(sections[0]?.items[0]?.title).toBe('设置')
    expect(sections[0]?.total).toBe(2)
    expect(sections[0]?.items).toHaveLength(1)

    const actionSection = sections.find((section) => section.kind === 'action')
    expect(actionSection?.items[0]?.title).toBe('打开设置')

    const theme = buildPaletteSections(input({ query: '主题', settings: PALETTE_SETTINGS }))
    expect(theme[0]?.items[0]?.title).toBe('主题')
  })

  it('finds tasks by short id and settings by keyword', () => {
    const sections = buildPaletteSections(
      input({
        query: 'abcd1234',
        tasks: [task({ id: 'abcd1234-0000-4000-8000-000000000000', shortId: 'abcd1234', title: '修复登录' })]
      })
    )
    expect(sections[0]?.kind).toBe('task')

    const settings = buildPaletteSections(
      input({ query: '快捷键', settings: PALETTE_SETTINGS })
    )
    expect(settings[0]?.items[0]?.title).toBe('快捷键')

    // 通用的“设置”也应列出具体条目，而不仅是一个打开设置的动作。
    const generic = buildPaletteSections(input({ query: '设置', settings: PALETTE_SETTINGS }))
    expect(generic[0]?.kind).toBe('settings')
    expect(generic[0]?.total).toBe(PALETTE_SETTINGS.length)
  })

  it('keeps archived conversations as explained, unavailable rows', () => {
    const sections = buildPaletteSections(
      input({
        query: '部署',
        conversations: [conversation({ id: 'archived', title: '部署记录', archived: true })]
      })
    )
    const row = sections[0]?.items[0]
    expect(row?.unavailableReason).toContain('已归档')
    expect(row ? paletteRowEffects(row, '部署') : []).toEqual([])
  })

  it('never returns more than the requested total', () => {
    const sections = buildPaletteSections(
      input({
        query: '会',
        conversations: [conversation({ id: 'a', title: '会话 A' })],
        tasks: [task({ id: 'b', title: '会话任务', conversationId: 'chat-1' })],
        maxPerSection: 5,
        maxTotal: 2
      })
    )
    expect(flatRows(sections).length).toBe(2)
  })
})

describe('paletteRowEffects', () => {
  function rowOf(query: string, overrides: Partial<BuildPaletteSectionsInput>): PaletteRow {
    const row = buildPaletteSections(input({ query, ...overrides })).flatMap((section) => section.items)[0]
    if (!row) throw new Error('expected a row')
    return row
  }

  it('opens a conversation, a review task’s accept tab, and the board for a task with no chat', () => {
    expect(paletteRowEffects(rowOf('会话', { conversations: [conversation()] }), '会话')).toEqual([
      { type: 'open-conversation', conversationId: 'conversation-1' }
    ])

    expect(
      paletteRowEffects(
        rowOf('验收', {
          tasks: [task({ title: '验收任务', status: 'review', conversationId: 'chat-1' })]
        }),
        '验收'
      )
    ).toEqual([
      { type: 'open-conversation', conversationId: 'chat-1' },
      { type: 'open-dock-tab', tab: 'accept' }
    ])

    expect(
      paletteRowEffects(
        rowOf('待开始', { tasks: [task({ title: '待开始任务', status: 'pending', conversationId: null })] }),
        '待开始'
      )
    ).toEqual([{ type: 'open-task-board' }])
  })

  it('explains a task that has no chat to open', () => {
    const row = rowOf('完成任务', {
      tasks: [task({ title: '完成任务', status: 'done', conversationId: null })]
    })
    expect(row.unavailableReason).toContain('没有可打开的会话')
    expect(paletteRowEffects(row, '完成任务')).toEqual([])
  })

  it('opens files with and without a line, and routes message hits through find-in-chat', () => {
    expect(paletteRowEffects(rowOf('index', { files: [file()] }), 'index')).toEqual([
      { type: 'open-file', path: 'C:/app/src/index.ts' }
    ])

    expect(paletteRowEffects(rowOf('needle', { content: [content()] }), 'needle')).toEqual([
      { type: 'open-file', path: 'C:/app/src/index.ts', line: 12 }
    ])

    const messageRow = rowOf('部署', { messages: [message()] })
    expect(paletteRowEffects(messageRow, '部署')).toEqual([
      { type: 'open-conversation', conversationId: 'conversation-1' },
      { type: 'find-in-chat', conversationId: 'conversation-1', query: '部署' }
    ])
  })

  it('dispatches settings and preserved actions', () => {
    expect(paletteRowEffects(rowOf('主题', { settings: PALETTE_SETTINGS }), '主题')).toEqual([
      { type: 'open-settings', section: 'appearance' }
    ])

    // 快捷键的候选数据是独立硬编码的副本，必须和设置分类一起移动。
    const shortcuts = PALETTE_SETTINGS.find((candidate) => candidate.id === 'shortcuts')
    expect(shortcuts?.section).toBe('shortcuts')
    expect(shortcuts?.detail).toBe('快捷键')
    expect(paletteRowEffects(rowOf('快捷键', { settings: PALETTE_SETTINGS }), '快捷键')).toEqual([
      { type: 'open-settings', section: 'shortcuts' }
    ])

    const newChat = rowOf('新建聊天', {
      actions: [action({ id: 'new-chat', title: '新建聊天', command: { type: 'new-chat' } })]
    })
    expect(paletteRowEffects(newChat, '新建聊天')).toEqual([
      { type: 'run-command', command: { type: 'new-chat' } }
    ])
  })
})
