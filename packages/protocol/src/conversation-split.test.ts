import { describe, expect, it } from 'vitest'
import { CORE_FEATURES, rpcMethods, rpcNotifications } from './rpc'
import {
  checkSplitPlan,
  ConversationSplitBatch,
  extractSplitQuestions,
  looksLikeMultipleQuestions,
  SplitPlan,
  type SplitGroup,
  type SplitPlan as SplitPlanValue
} from './conversation-split'

function group(overrides: Partial<SplitGroup> = {}): SplitGroup {
  return {
    id: 'g1',
    title: '分组',
    questionIds: ['q1'],
    destination: 'new',
    needsCodeChange: false,
    workspace: 'shared',
    projectPath: '/repo',
    existingConversationId: null,
    existingWorktreePath: null,
    doneMeans: '',
    ...overrides
  }
}

function project(overrides: Partial<SplitPlanValue['projects'][number]> = {}): SplitPlanValue['projects'][number] {
  return { path: '/repo', name: 'repo', worktreeAvailable: true, worktreeReason: null, ...overrides }
}

function work(overrides: Partial<SplitPlanValue['existingWork'][number]> = {}): SplitPlanValue['existingWork'][number] {
  return {
    id: 'conversation:1',
    kind: 'conversation',
    title: '已有会话',
    projectPath: '/repo',
    workspacePath: null,
    branch: null,
    state: 'idle',
    conversationId: '4a4c3b1e-6f37-4a3c-9d1e-4f14e7c1a111',
    ...overrides
  }
}

function validPlan(overrides: Partial<SplitPlanValue> = {}): SplitPlanValue {
  return SplitPlan.parse({
    questions: [
      { id: 'q1', text: '缓存为什么失效？' },
      { id: 'q2', text: '帮我修复登录页样式' }
    ],
    groups: [
      group({ id: 'g1', title: '缓存排查', destination: 'main' }),
      group({ id: 'g2', title: '登录页样式', questionIds: ['q2'], needsCodeChange: true, workspace: 'worktree' })
    ],
    sharedBrief: '',
    needsSplit: true,
    worktree: { available: true, reason: null },
    projects: [project()],
    existingWork: [],
    projectBrief: null,
    sourceRevision: 'rev-1',
    ...overrides
  })
}

describe('split question extraction', () => {
  it('splits numbered lists and strips markers', () => {
    const items = extractSplitQuestions('1. 缓存为什么失效？\n2、登录页为什么错位？\n3. 帮我修复样式')
    expect(items).toEqual(['缓存为什么失效？', '登录页为什么错位？', '帮我修复样式'])
  })

  it('splits bullet lists and keeps continuation lines', () => {
    const items = extractSplitQuestions('- 第一条\n  补充说明\n- 第二条\n- 第三条')
    expect(items).toHaveLength(3)
    expect(items[0]).toBe('第一条\n  补充说明')
  })

  it('ignores an intro line before a numbered list', () => {
    const items = extractSplitQuestions('我有几个问题：\n1. 缓存为什么失效？\n2. 登录页为什么错位？')
    expect(items).toEqual(['缓存为什么失效？', '登录页为什么错位？'])
  })

  it('splits blank-line paragraphs', () => {
    const items = extractSplitQuestions('第一段问题？\n\n第二段问题？\n\n第三段问题？')
    expect(items).toEqual(['第一段问题？', '第二段问题？', '第三段问题？'])
  })

  it('treats single-line questions as items when there are no markers', () => {
    const items = extractSplitQuestions('这个问题怎么修？\n那个问题怎么查？')
    expect(items).toEqual(['这个问题怎么修？', '那个问题怎么查？'])
  })

  it('does not split numbered lines inside a fenced code block', () => {
    const text = '1. 第一个问题？\n```\n2. 这不是问题\n3. 也不是\n```\n2. 第二个问题？'
    const items = extractSplitQuestions(text)
    expect(items).toHaveLength(2)
    expect(items[0]).toContain('这不是问题')
    expect(items[1]).toBe('第二个问题？')
  })
})

describe('looksLikeMultipleQuestions', () => {
  it('accepts three or more list items', () => {
    expect(looksLikeMultipleQuestions('1. 甲\n2. 乙\n3. 丙')).toBe(true)
  })

  it('accepts two items only when both look like questions', () => {
    expect(looksLikeMultipleQuestions('1. 缓存为什么失效？\n2. 登录页为什么错位？')).toBe(true)
    expect(looksLikeMultipleQuestions('1. 整理目录\n2. 更新文档')).toBe(false)
  })

  it('does not trigger on an ordinary single request', () => {
    expect(looksLikeMultipleQuestions('帮我修复登录页的样式问题，顺便检查构建。')).toBe(false)
  })
})

describe('checkSplitPlan', () => {
  it('accepts a valid split', () => {
    expect(checkSplitPlan(validPlan())).toBeNull()
  })

  it('rejects duplicate or unassigned questions', () => {
    const duplicate = validPlan({
      questions: [
        { id: 'q1', text: '甲？' },
        { id: 'q1', text: '乙？' }
      ],
      groups: [group({ questionIds: ['q1'], destination: 'main' })],
      needsSplit: false
    })
    expect(checkSplitPlan(duplicate)).toBe('duplicate-question')

    const unassigned = validPlan({
      questions: [
        { id: 'q1', text: '甲？' },
        { id: 'q2', text: '乙？' }
      ],
      groups: [group({ questionIds: ['q1'], destination: 'main' })],
      needsSplit: false
    })
    expect(checkSplitPlan(unassigned)).toBe('question-unassigned')
  })

  it('rejects a question placed in two groups and rejects empty groups in the schema', () => {
    const twice = validPlan({
      groups: [
        group({ id: 'g1', title: '组一', questionIds: ['q1', 'q2'], destination: 'main' }),
        group({ id: 'g2', title: '组二', questionIds: ['q2'] })
      ]
    })
    expect(checkSplitPlan(twice)).toBe('question-in-multiple-groups')

    expect(
      SplitPlan.safeParse({
        questions: [{ id: 'q1', text: '问题？' }],
        groups: [group({ questionIds: [] })],
        sharedBrief: '',
        needsSplit: false,
        worktree: { available: false, reason: null },
        projects: [],
        existingWork: [],
        projectBrief: null,
        sourceRevision: 'rev'
      }).success
    ).toBe(false)
  })

  it('allows at most one main group and keeps main groups on shared workspace', () => {
    const twoMain = validPlan({
      groups: [
        group({ id: 'g1', title: '甲', questionIds: ['q1'], destination: 'main' }),
        group({ id: 'g2', title: '乙', questionIds: ['q2'], destination: 'main' })
      ]
    })
    expect(checkSplitPlan(twoMain)).toBe('multiple-main-groups')

    const mainWorktree = validPlan({
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main', workspace: 'worktree' }),
        group({ id: 'g2', questionIds: ['q2'] })
      ]
    })
    expect(checkSplitPlan(mainWorktree)).toBe('worktree-on-main')
  })

  it('validates project targets and per-project worktree availability', () => {
    const unknown = validPlan({
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main', projectPath: '/other' }),
        group({ id: 'g2', questionIds: ['q2'] })
      ]
    })
    expect(checkSplitPlan(unknown)).toBe('unknown-project')

    const unavailable = validPlan({
      projects: [project({ worktreeAvailable: false, worktreeReason: '只读' })],
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main' }),
        group({ id: 'g2', title: '改代码', questionIds: ['q2'], needsCodeChange: true, workspace: 'worktree' })
      ]
    })
    expect(checkSplitPlan(unavailable)).toBe('worktree-unavailable')

    const secondProject = validPlan({
      projects: [project(), project({ path: '/other', name: 'other', worktreeAvailable: false })],
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main' }),
        group({ id: 'g2', questionIds: ['q2'], projectPath: '/other', needsCodeChange: true, workspace: 'worktree' })
      ]
    })
    expect(checkSplitPlan(secondProject)).toBe('worktree-unavailable')
  })

  it('validates reuse targets for existing conversations and workspaces', () => {
    const existing = work()
    const reuseConversation = validPlan({
      existingWork: [existing],
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main' }),
        group({
          id: 'g2',
          questionIds: ['q2'],
          existingConversationId: existing.conversationId,
          workspace: 'shared'
        })
      ]
    })
    expect(checkSplitPlan(reuseConversation)).toBeNull()

    const staleConversation = validPlan({
      existingWork: [],
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main' }),
        group({ id: 'g2', questionIds: ['q2'], existingConversationId: existing.conversationId })
      ]
    })
    expect(checkSplitPlan(staleConversation)).toBe('unknown-existing-work')

    const workspaceWork = work({
      id: 'task:1',
      kind: 'task',
      title: '任务',
      workspacePath: '/worktree/a',
      conversationId: null,
      state: 'running'
    })
    const reuseWorkspace = validPlan({
      existingWork: [workspaceWork],
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main' }),
        group({
          id: 'g2',
          questionIds: ['q2'],
          existingConversationId: null,
          workspace: 'existing',
          existingWorktreePath: '/worktree/a'
        })
      ]
    })
    expect(checkSplitPlan(reuseWorkspace)).toBeNull()

    const unknownWorkspace = validPlan({
      existingWork: [workspaceWork],
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main' }),
        group({
          id: 'g2',
          questionIds: ['q2'],
          existingConversationId: null,
          workspace: 'existing',
          existingWorktreePath: '/worktree/missing'
        })
      ]
    })
    expect(checkSplitPlan(unknownWorkspace)).toBe('unknown-existing-work')

    const conflict = validPlan({
      existingWork: [existing],
      groups: [
        group({ id: 'g1', questionIds: ['q1'], destination: 'main' }),
        group({
          id: 'g2',
          questionIds: ['q2'],
          existingConversationId: existing.conversationId,
          workspace: 'worktree',
          needsCodeChange: true
        })
      ]
    })
    expect(checkSplitPlan(conflict)).toBe('existing-conversation-conflict')
  })
})

describe('split batch schemas and RPC surface', () => {
  it('parses batches with new child states and defaults', () => {
    const batch = ConversationSplitBatch.parse({
      id: crypto.randomUUID(),
      parentConversationId: crypto.randomUUID(),
      ref: crypto.randomUUID(),
      createdAt: 1,
      main: { groupId: null, sent: true, error: null },
      children: [
        {
          id: crypto.randomUUID(),
          groupId: 'g1',
          title: '子会话',
          conversationId: crypto.randomUUID(),
          state: 'waiting_approval',
          pendingRequest: { kind: 'approval', title: '运行命令', requestId: 'req-1' },
          summary: null,
          error: null
        }
      ]
    })
    expect(batch.version).toBe(1)
    expect(batch.children[0]).toMatchObject({
      state: 'waiting_approval',
      pendingRequest: { kind: 'approval', title: '运行命令' },
      waitReason: null
    })
  })

  it('is advertised and the request schemas accept both sources and new options', () => {
    expect(CORE_FEATURES).toContain('conversation-split')
    expect(rpcNotifications['conversations.splitChanged']).toBeDefined()
    const conversation = rpcMethods['conversations.splitPlan'].params.safeParse({
      source: { kind: 'conversation', id: crypto.randomUUID() },
      text: '1. 问题一？\n2. 问题二？'
    })
    expect(conversation.success).toBe(true)
    const draft = rpcMethods['conversations.splitPlan'].params.safeParse({
      source: {
        kind: 'draft',
        configuration: {
          agent: 'claude',
          projectPaths: ['/repo'],
          modelProvider: null,
          profileId: null,
          account: null,
          permissionMode: 'ask',
          model: null,
          effort: null
        },
        allowBypass: false
      },
      text: '1. 问题一？\n2. 问题二？'
    })
    expect(draft.success).toBe(true)
    expect(
      rpcMethods['conversations.splitApply'].params.safeParse({
        ref: crypto.randomUUID(),
        source: { kind: 'conversation', id: crypto.randomUUID() },
        plan: validPlan()
      }).success
    ).toBe(true)
    expect(
      rpcMethods['conversations.splitRetry'].params.safeParse({
        ref: crypto.randomUUID(),
        expectedVersion: 2
      }).success
    ).toBe(true)
    expect(
      rpcMethods['conversations.splitFollowUpPlan'].params.safeParse({
        id: crypto.randomUUID(),
        text: '继续看一下那个问题'
      }).success
    ).toBe(true)
    expect(
      rpcMethods['conversations.splitFollowUpSend'].params.safeParse({
        id: crypto.randomUUID(),
        childId: crypto.randomUUID(),
        text: '补充说明',
        ref: crypto.randomUUID(),
        expectedVersion: 3
      }).success
    ).toBe(true)
    expect(
      rpcMethods['conversations.splitProjectBriefSave'].params.safeParse({
        projectPath: '/repo',
        text: '项目长期背景',
        expectedVersion: null
      }).success
    ).toBe(true)
    expect(
      rpcMethods['conversations.splitEvents'].params.safeParse({ batchId: crypto.randomUUID() }).success
    ).toBe(true)
  })
})
