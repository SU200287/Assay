import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SplitPlan,
  type ChatItem,
  type Conversation,
  type ConversationConfiguration,
  type ConversationSplitBatch,
  type SplitExistingWork,
  type SplitGroup,
  type SplitPlan as SplitPlanValue
} from '@antumi/protocol'
import {
  ConversationSplitService,
  type AskSplitQuick,
  type CreateSplitConversation,
  type SendSplitMessage
} from './conversation-split-service'
import { ConversationSplitStore } from './conversation-split-store'
import { Rejection } from './rejection'

const REPO = '/repo'
const OTHER = '/other'
const WORKTREE = '/worktree/a'

function chat(id: string, title = '会话', extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title,
    titleLocked: false,
    agent: 'claude',
    workspacePath: REPO,
    projectPaths: [REPO],
    managedWorkspace: false,
    sessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...extra
  }
}

function config(overrides: Partial<ConversationConfiguration> = {}): ConversationConfiguration {
  return {
    agent: 'claude',
    projectPaths: [REPO],
    modelProvider: null,
    profileId: null,
    account: null,
    permissionMode: 'ask',
    model: null,
    effort: null,
    ...overrides
  }
}

function group(overrides: Partial<SplitGroup> = {}): SplitGroup {
  return {
    id: 'g1',
    title: '标题1',
    questionIds: ['q1'],
    destination: 'new',
    needsCodeChange: false,
    workspace: 'shared',
    projectPath: REPO,
    existingConversationId: null,
    existingWorktreePath: null,
    doneMeans: '',
    ...overrides
  }
}

function projectOption(pathValue: string, available = true, reason: string | null = null) {
  return {
    path: pathValue,
    name: pathValue.split('/').filter(Boolean).at(-1) ?? pathValue,
    worktreeAvailable: available,
    worktreeReason: reason
  }
}

function plan(
  groups: Array<Partial<SplitGroup>>,
  questions?: string[],
  overrides: Partial<SplitPlanValue> = {}
): SplitPlanValue {
  const texts = questions ?? ['问题一？', '问题二？', '问题三？'].slice(0, groups.length)
  const parsedGroups = groups.map((item, index) => {
    const id = item.id ?? `g${index + 1}`
    const title = item.title ?? `标题${index + 1}`
    const questionIds = item.questionIds ?? [`q${index + 1}`]
    return group({
      id,
      title,
      questionIds,
      doneMeans: item.doneMeans ?? `完成${title}`,
      ...item
    })
  })
  return SplitPlan.parse({
    questions: texts.map((text, index) => ({ id: `q${index + 1}`, text })),
    groups: parsedGroups,
    sharedBrief: '',
    needsSplit: groups.length > 1,
    worktree: { available: true, reason: null },
    projects: [projectOption(REPO), projectOption(OTHER, false, '当前会话是只读模式')],
    existingWork: [],
    projectBrief: null,
    sourceRevision: 'placeholder-revision',
    ...overrides
  })
}

function assistant(id: string, text: string): ChatItem {
  return { id, stageId: 'stage-1', revision: 1, at: 1, kind: 'assistant', text, streaming: false }
}

function usageLimitItem(status: 'waiting' | 'retrying' | 'continued' | 'cancelled', message: string): ChatItem {
  return {
    id: 'usage:1',
    stageId: 'stage-1',
    revision: 1,
    at: 1,
    kind: 'usageLimit',
    message,
    resetsAt: null,
    autoContinue: true,
    status,
    continueAt: null,
    continuedAt: null,
    error: null
  }
}

const flush = async () => {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setImmediate(resolve))
}

function harness() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-split-'))
  const store = new ConversationSplitStore(path.join(dir, 'antumi.db'))
  const conversations = new Map<string, Conversation>()
  const configurations = new Map<string, ConversationConfiguration>()
  const bypass = new Map<string, boolean>()
  const stageItems = new Map<string, ChatItem[]>()
  const created: Array<{ id: string; input: Parameters<CreateSplitConversation>[0] }> = []
  const sent: Array<{ id: string; text: string; ref: string; queue: boolean }> = []
  const asks: Parameters<AskSplitQuick>[0][] = []
  const changes: ConversationSplitBatch[] = []
  let workspace: SplitExistingWork[] = []
  let projects = [REPO, OTHER]
  let createFailure: ((input: Parameters<CreateSplitConversation>[0]) => boolean) | null = null
  let sendFailure: ((input: Parameters<SendSplitMessage>[0]) => boolean) | null = null
  let sendWait: (() => Promise<void>) | null = null
  let answer: (input: Parameters<AskSplitQuick>[0]) => string | Promise<string> = () =>
    JSON.stringify({
      groups: [
        { title: '主组', items: [1], destination: 'main', needsCodeChange: false, doneMeans: '主组完成标准' },
        { title: '子组', items: [2], destination: 'new', needsCodeChange: false, doneMeans: '子组完成标准' }
      ]
    })
  let next = 0

  const addChat = (id: string, title?: string, extra?: Partial<Conversation>) => {
    const value = chat(id, title, extra)
    conversations.set(id, value)
    configurations.set(id, config({ projectPaths: value.projectPaths }))
    return value
  }
  const updateChat = (id: string, patch: Partial<Conversation>) => {
    const current = conversations.get(id)
    if (!current) throw new Error(`no chat ${id}`)
    const nextValue = { ...current, ...patch }
    conversations.set(id, nextValue)
    return nextValue
  }

  const chats = {
    get: (id: string): Conversation => {
      const found = conversations.get(id)
      if (!found) throw new Rejection('conversation-not-found', 'missing')
      return found
    },
    configuration: (id: string): ConversationConfiguration => {
      const found = configurations.get(id)
      if (!found) throw new Rejection('conversation-not-found', 'missing')
      return found
    },
    allowsBypass: (id: string) => bypass.get(id) ?? false,
    stageChatItems: (id: string) => stageItems.get(id) ?? [],
    latestStageId: (id: string) => (stageItems.get(id)?.length ? 'stage-1' : null)
  }

  const ask: AskSplitQuick = async (input) => {
    asks.push(input)
    return answer(input)
  }
  const createConversation: CreateSplitConversation = async (input) => {
    if (createFailure?.(input)) throw new Error('create failed')
    const id = randomUUID()
    next += 1
    const value = chat(id, input.title ?? `新会话${next}`, {
      agent: input.configuration.agent,
      projectPaths: [...input.configuration.projectPaths],
      workspacePath: input.configuration.projectPaths[0] ?? `/workspace/${id}`
    })
    conversations.set(id, value)
    configurations.set(id, input.configuration)
    bypass.set(id, input.allowBypass)
    created.push({ id, input })
    return value
  }
  const sendMessage: SendSplitMessage = async (input) => {
    if (sendWait) await sendWait()
    if (sendFailure?.(input)) throw new Error('send failed')
    sent.push(input)
  }
  const service = new ConversationSplitService({
    store,
    chats,
    ask,
    createConversation,
    sendMessage,
    changed: (batch) => changes.push(batch),
    registeredProjects: () => projects,
    existingWork: () => workspace,
    now: () => 1000
  })

  return {
    dir,
    store,
    conversations,
    configurations,
    bypass,
    stageItems,
    created,
    sent,
    asks,
    changes,
    service,
    addChat,
    updateChat,
    setAnswer: (next: typeof answer) => { answer = next },
    setWorkspace: (next: SplitExistingWork[]) => { workspace = next },
    setProjects: (next: string[]) => { projects = next },
    setCreateFailure: (next: typeof createFailure) => { createFailure = next },
    setSendFailure: (next: typeof sendFailure) => { sendFailure = next },
    setSendWait: (next: (() => Promise<void>) | null) => { sendWait = next },
    close: () => {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

async function applyPlan(
  env: ReturnType<typeof harness>,
  ref: string,
  source: Parameters<ConversationSplitService['apply']>[0]['source'],
  planValue: SplitPlanValue,
  preserveRevision = false
) {
  const sourceRevision = preserveRevision ? planValue.sourceRevision : await env.service.sourceRevision(source)
  const created = await env.service.apply({ ref, source, plan: { ...planValue, sourceRevision } })
  await env.service.whenIdle(created.id)
  return env.store.get(created.id)?.batch ?? created
}

let env: ReturnType<typeof harness> | null = null
afterEach(() => {
  env?.close()
  env = null
})

describe('ConversationSplitService plan and project targeting', () => {
  it('classifies numbered questions with projects, existing work and done criteria', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    env.setWorkspace([
      {
        id: 'conversation:old',
        kind: 'conversation',
        title: '已有缓存排查',
        projectPath: REPO,
        workspacePath: null,
        branch: null,
        state: 'idle',
        conversationId: randomUUID()
      }
    ])
    const result = await env.service.plan(
      { kind: 'conversation', id: source.id },
      '1. 缓存为什么失效？\n2. 登录页为什么错位？'
    )
    expect(result.needsSplit).toBe(true)
    expect(result.sourceRevision).toBe(await env.service.sourceRevision({ kind: 'conversation', id: source.id }))
    expect(result.groups[0]).toMatchObject({
      destination: 'main',
      title: '主组',
      doneMeans: '主组完成标准',
      projectPath: REPO,
      existingConversationId: null
    })
    expect(result.groups[1]).toMatchObject({ destination: 'new', title: '子组', doneMeans: '子组完成标准' })
    expect(result.projects.map((option) => option.path)).toEqual([REPO, OTHER])
    expect(result.projects[1]).toMatchObject({ path: OTHER, worktreeAvailable: true })
    expect(result.existingWork).toHaveLength(1)
    expect(env.asks[0]).toMatchObject({ agent: 'claude', conversationId: source.id })
    expect(env.asks[0]?.prompt).toContain('/repo')
    expect(env.asks[0]?.prompt).toContain('/other')
    expect(env.asks[0]?.prompt).toContain('doneMeans')
    expect(env.asks[0]?.prompt).toContain('已有缓存排查')
  })

  it('falls back to no split on malformed output but surfaces missing quick support', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    env.setAnswer(() => '不是 JSON')
    const fallback = await env.service.plan({ kind: 'conversation', id: source.id }, '1. 甲？\n2. 乙？')
    expect(fallback.needsSplit).toBe(false)
    expect(fallback.questions[0]?.text).toBe('1. 甲？\n2. 乙？')
    expect(fallback.groups[0]).toMatchObject({ projectPath: REPO, workspace: 'shared' })

    env.setAnswer(() => {
      throw new Rejection('quick-unsupported', 'no quick')
    })
    await expect(env.service.plan({ kind: 'conversation', id: source.id }, '1. 甲？\n2. 乙？')).rejects.toMatchObject({
      reason: 'quick-unsupported'
    })

    env.setAnswer(() => {
      throw new Error('timeout')
    })
    expect((await env.service.plan({ kind: 'conversation', id: source.id }, '1. 甲？\n2. 乙？')).needsSplit).toBe(false)
  })

  it('rejects conversations that are not ordinary free chats', async () => {
    env = harness()
    const task = env.addChat(randomUUID(), '任务会话', { taskId: randomUUID() })
    await expect(env.service.plan({ kind: 'conversation', id: task.id }, '1. 甲？\n2. 乙？')).rejects.toMatchObject({
      reason: 'split-unsupported'
    })
  })

  it('maps model existingWork selections to conversation and workspace reuse', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const existingConversation = env.addChat(randomUUID(), '已有讨论')
    env.setWorkspace([
      {
        id: `conversation:${existingConversation.id}`,
        kind: 'conversation',
        title: '已有讨论',
        projectPath: REPO,
        workspacePath: null,
        branch: null,
        state: 'idle',
        conversationId: existingConversation.id
      },
      {
        id: 'task:1',
        kind: 'task',
        title: '已有任务',
        projectPath: REPO,
        workspacePath: WORKTREE,
        branch: 'fix/a',
        state: 'running',
        conversationId: null
      }
    ])
    env.setAnswer(() =>
      JSON.stringify({
        groups: [
          { title: '追问', items: [1], destination: 'new', needsCodeChange: false, existingWork: 1, doneMeans: '继续' },
          { title: '续作', items: [2], destination: 'new', needsCodeChange: true, existingWork: 2, doneMeans: '改完' }
        ]
      })
    )
    const result = await env.service.plan({ kind: 'conversation', id: source.id }, '1. 继续讨论？\n2. 继续修？')
    expect(result.groups[0]).toMatchObject({
      existingConversationId: existingConversation.id,
      workspace: 'shared'
    })
    expect(result.groups[1]).toMatchObject({
      existingConversationId: null,
      workspace: 'existing',
      existingWorktreePath: WORKTREE
    })
  })
})

describe('ConversationSplitService apply', () => {
  it('creates child conversations, sends each group, and is idempotent by ref', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const ref = randomUUID()
    const planValue = plan([
      { destination: 'main', doneMeans: '给出主结论' },
      { destination: 'new', title: '只读子会话', doneMeans: '只读完成标准' },
      { destination: 'new', title: '改代码', needsCodeChange: true, workspace: 'shared', doneMeans: '改代码完成标准' }
    ])
    const batch = await applyPlan(env, ref, { kind: 'conversation', id: source.id }, planValue)
    expect(batch.main).toMatchObject({ groupId: 'g1', sent: true, error: null })
    expect(batch.version).toBeGreaterThan(1)
    expect(batch.children).toHaveLength(2)
    expect(
      batch.children.every(
        (child) =>
          child.state === 'sent' &&
          child.conversationId &&
          child.error === null &&
          child.pendingRequest === null &&
          child.waitReason === null
      )
    ).toBe(true)
    expect(env.created).toHaveLength(2)
    expect(env.created[0]?.input).toMatchObject({ title: '只读子会话' })
    expect(env.created[1]?.input).toMatchObject({ title: '改代码' })
    expect(env.created.every((entry) => !('worktree' in entry.input))).toBe(true)
    expect(env.sent.map((entry) => entry.text[0])).toEqual(expect.arrayContaining(['问']))
    expect(env.sent).toHaveLength(3)
    expect(env.sent[0]?.id).toBe(source.id)
    // 新会话首条消息带结构化任务说明、完成标准和结果回报要求。
    const childMessage = env.sent[1]?.text ?? ''
    expect(childMessage).toContain('任务：只读子会话')
    expect(childMessage).toContain('完成标准：只读完成标准')
    expect(childMessage).toContain('结果回报要求')
    expect(new Set(env.sent.map((entry) => entry.ref)).size).toBe(3)
    expect(env.service.list(source.id)[0]?.id).toBe(batch.id)

    const again = await applyPlan(
      env,
      ref,
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'main' }, { destination: 'new' }])
    )
    expect(again.id).toBe(batch.id)
    expect(env.created).toHaveLength(2)
    expect(env.sent).toHaveLength(3)
    const events = env.service.events(batch.id)
    expect(events.map((event) => event.kind)).toEqual(
      expect.arrayContaining(['created', 'main-sent', 'child-created', 'child-sent'])
    )
  })

  it('flows from a model classification plan straight into apply', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const planValue = await env.service.plan(
      { kind: 'conversation', id: source.id },
      '1. 缓存为什么失效？\n2. 帮我修复登录页样式'
    )
    expect(planValue.needsSplit).toBe(true)
    const created = await env.service.apply({
      ref: randomUUID(),
      source: { kind: 'conversation', id: source.id },
      plan: planValue
    })
    await env.service.whenIdle(created.id)
    const batch = env.store.get(created.id)?.batch ?? created
    expect(batch.children).toHaveLength(1)
    expect(batch.children[0]?.state).toBe('sent')
    expect(env.created).toHaveLength(1)
    expect(env.sent.map((entry) => entry.text).join('\n')).toContain('缓存为什么失效？')
    expect(env.sent.map((entry) => entry.text).join('\n')).toContain('帮我修复登录页样式')
  })

  it('returns the batch immediately and finishes creation and sending in the background', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const sourceRef = { kind: 'conversation' as const, id: source.id }
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    env.setSendWait(() => gate)
    const ref = randomUUID()
    const planValue = {
      ...plan([{ destination: 'main' }, { destination: 'new', title: '后台子会话' }]),
      sourceRevision: await env.service.sourceRevision(sourceRef)
    }
    const pending = await env.service.apply({ ref, source: sourceRef, plan: planValue })
    expect(pending.main).toMatchObject({ sent: false, error: null })
    expect(pending.children[0]).toMatchObject({ state: 'pending', error: null, conversationId: null })

    // 同一 ref 在后台流程进行中重复提交不会重复建会话或重复发送。
    const duplicate = await env.service.apply({ ref, source: sourceRef, plan: planValue })
    expect(duplicate.id).toBe(pending.id)
    expect(env.created).toHaveLength(0)
    expect(env.sent).toHaveLength(0)

    release()
    await env.service.whenIdle(pending.id)
    const settled = env.store.get(pending.id)?.batch
    expect(settled?.main).toMatchObject({ sent: true, error: null })
    expect(settled?.children[0]).toMatchObject({ state: 'sent', error: null })
    expect(env.created).toHaveLength(1)
    expect(env.sent).toHaveLength(2)
    expect(env.changes.length).toBeGreaterThan(1)
  })

  it('rejects a stale plan after the source conversation changes', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const sourceRef = { kind: 'conversation' as const, id: source.id }
    const planValue = { ...plan([{ destination: 'main' }, { destination: 'new' }]), sourceRevision: await env.service.sourceRevision(sourceRef) }
    // 会话配置变化（而不是运行状态/启动过程）让旧计划过期。
    env.configurations.set(source.id, config({ projectPaths: [REPO], permissionMode: 'bypass' }))
    await expect(env.service.apply({ ref: randomUUID(), source: sourceRef, plan: planValue })).rejects.toMatchObject({
      reason: 'split-plan-stale'
    })
  })

  it('routes groups to a different project and reuses an existing conversation or workspace', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const existingConversation = env.addChat(randomUUID(), '已有会话')
    env.setWorkspace([
      {
        id: `conversation:${existingConversation.id}`,
        kind: 'conversation',
        title: '已有会话',
        projectPath: REPO,
        workspacePath: null,
        branch: null,
        state: 'idle',
        conversationId: existingConversation.id
      },
      {
        id: 'task:1',
        kind: 'task',
        title: '已有任务',
        projectPath: REPO,
        workspacePath: WORKTREE,
        branch: 'fix/a',
        state: 'running',
        conversationId: null
      }
    ])
    const planValue = plan(
      [
        { destination: 'main' },
        { destination: 'new', title: '其他项目', projectPath: OTHER, needsCodeChange: false },
        { destination: 'new', title: '追问已有', existingConversationId: existingConversation.id },
        { destination: 'new', title: '复用工作区', workspace: 'existing', existingWorktreePath: WORKTREE }
      ],
      ['问题一？', '问题二？', '问题三？', '问题四？'],
      {
        projects: [projectOption(REPO), projectOption(OTHER)],
        existingWork: [
          {
            id: `conversation:${existingConversation.id}`,
            kind: 'conversation',
            title: '已有会话',
            projectPath: REPO,
            workspacePath: null,
            branch: null,
            state: 'idle',
            conversationId: existingConversation.id
          },
          {
            id: 'task:1',
            kind: 'task',
            title: '已有任务',
            projectPath: REPO,
            workspacePath: WORKTREE,
            branch: 'fix/a',
            state: 'running',
            conversationId: null
          }
        ]
      }
    )
    const batch = await applyPlan(env, randomUUID(), { kind: 'conversation', id: source.id }, planValue)
    expect(batch.children).toHaveLength(3)
    const other = batch.children.find((child) => child.title === '其他项目')
    expect(other?.conversationId).toBeTruthy()
    const createdOther = env.created.find((entry) => entry.input.title === '其他项目')
    expect(createdOther?.input.configuration.projectPaths).toEqual([OTHER])
    const reusedConversation = batch.children.find((child) => child.title === '追问已有')
    expect(reusedConversation?.conversationId).toBe(existingConversation.id)
    expect(env.sent.some((entry) => entry.id === existingConversation.id)).toBe(true)
    const reusedWorkspace = batch.children.find((child) => child.title === '复用工作区')
    const createdWorkspace = env.created.find((entry) => entry.input.title === '复用工作区')
    expect(createdWorkspace?.input.configuration.projectPaths).toEqual([WORKTREE])
    expect(reusedWorkspace?.state).toBe('sent')
    expect(env.service.events(batch.id).map((event) => event.kind)).toEqual(
      expect.arrayContaining(['child-created', 'child-follow-up'])
    )
  })

  it('shares the main conversation worktree and branch instead of creating new ones', async () => {
    env = harness()
    const source = env.addChat(randomUUID(), '主会话', { workspacePath: WORKTREE, projectPaths: [WORKTREE] })
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([
        { destination: 'main', projectPath: WORKTREE },
        { destination: 'new', title: '子会话', projectPath: WORKTREE },
        { destination: 'new', title: '其他项目', projectPath: OTHER }
      ])
    )
    expect(batch.children).toHaveLength(2)
    const sharedChild = env.created.find((entry) => entry.input.title === '子会话')
    expect(sharedChild?.input.configuration.projectPaths).toEqual([WORKTREE])
    expect(sharedChild?.input).not.toHaveProperty('worktree')
    expect(env.conversations.get(sharedChild?.id ?? '')?.workspacePath).toBe(WORKTREE)
    const otherChild = env.created.find((entry) => entry.input.title === '其他项目')
    expect(otherChild?.input.configuration.projectPaths).toEqual([OTHER])
  })

  it('rejects forged or stale reuse targets and unknown projects', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const sourceRef = { kind: 'conversation' as const, id: source.id }
    const forgedConversation = plan(
      [
        { destination: 'main' },
        { destination: 'new', existingConversationId: randomUUID() }
      ],
      undefined,
      { existingWork: [] }
    )
    await expect(applyPlan(env, randomUUID(), sourceRef, forgedConversation)).rejects.toMatchObject({
      reason: 'split-plan-invalid'
    })

    const forgedWorkspace = plan(
      [
        { destination: 'main' },
        { destination: 'new', workspace: 'existing', existingWorktreePath: '/worktree/missing' }
      ],
      undefined,
      { existingWork: [] }
    )
    await expect(applyPlan(env, randomUUID(), sourceRef, forgedWorkspace)).rejects.toMatchObject({
      reason: 'split-plan-invalid'
    })

    const unknownProject = plan(
      [
        { destination: 'main' },
        { destination: 'new', projectPath: '/not-allowed' }
      ],
      undefined,
      { projects: [projectOption(REPO)] }
    )
    await expect(applyPlan(env, randomUUID(), sourceRef, unknownProject)).rejects.toMatchObject({
      reason: 'split-plan-invalid'
    })
  })

  it('rejects duplicate question groups already split into children', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const sourceRef = { kind: 'conversation' as const, id: source.id }
    const planValue = plan([
      { destination: 'main' },
      { destination: 'new', title: '缓存排查' }
    ])
    await applyPlan(env, randomUUID(), sourceRef, planValue)
    await expect(applyPlan(env, randomUUID(), sourceRef, planValue)).rejects.toMatchObject({
      reason: 'split-duplicate-existing'
    })
  })

  it('rejects a plan that asks a child conversation to create its own worktree', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    env.setProjects([REPO])
    env.configurations.set(source.id, config({ projectPaths: [REPO], permissionMode: 'plan' }))
    const forged = plan([
      { destination: 'main' },
      { destination: 'new', needsCodeChange: true, workspace: 'worktree' }
    ])
    forged.projects = [projectOption(REPO, true)]
    forged.worktree = { available: true, reason: null }
    await expect(applyPlan(env, randomUUID(), { kind: 'conversation', id: source.id }, forged)).rejects.toMatchObject({
      reason: 'split-plan-invalid'
    })
  })

  it('retries a failed send without recreating the conversation', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    env.setSendFailure((input) => input.id !== source.id)
    const sourceRef = { kind: 'conversation' as const, id: source.id }
    const ref = randomUUID()
    const first = await applyPlan(env, ref, sourceRef, plan([{ destination: 'main' }, { destination: 'new', title: '子会话' }]))
    expect(first.main.sent).toBe(true)
    expect(first.children[0]).toMatchObject({ state: 'pending', error: 'send failed' })
    expect(first.children[0]?.conversationId).toBeTruthy()
    expect(env.created).toHaveLength(1)
    expect(env.sent).toHaveLength(1)

    env.setSendFailure(null)
    const retried = await env.service.retry(ref, first.version)
    expect(retried.id).toBe(first.id)
    await env.service.whenIdle(first.id)
    const afterRetry = env.store.get(first.id)?.batch
    expect(afterRetry?.children[0]).toMatchObject({ state: 'sent', error: null })
    expect(env.created).toHaveLength(1)
    expect(env.sent).toHaveLength(2)
    expect(env.sent.filter((entry) => entry.id === source.id)).toHaveLength(1)
    expect(env.service.events(first.id).some((event) => event.kind === 'retry' && event.actor === 'user')).toBe(true)
  })

  it('retries a failed creation and rejects a stale expectedVersion', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    let failed = false
    env.setCreateFailure(() => {
      if (failed) return false
      failed = true
      return true
    })
    const sourceRef = { kind: 'conversation' as const, id: source.id }
    const ref = randomUUID()
    const first = await applyPlan(env, ref, sourceRef, plan([{ destination: 'main' }, { destination: 'new', title: '子会话' }]))
    expect(first.children[0]).toMatchObject({ state: 'pending', conversationId: null, error: 'create failed' })
    await expect(env.service.retry(ref, first.version - 1)).rejects.toMatchObject({ reason: 'split-batch-stale' })
    const retried = await env.service.retry(ref, first.version)
    expect(retried.id).toBe(first.id)
    await env.service.whenIdle(first.id)
    const afterRetry = env.store.get(first.id)?.batch
    expect(afterRetry?.children[0]).toMatchObject({ state: 'sent', error: null })
    expect(env.created).toHaveLength(1)
  })

  it('creates a parent conversation for a draft source and uses the main group title', async () => {
    env = harness()
    const planValue = plan([
      { destination: 'main', title: '缓存排查' },
      { destination: 'new', title: '登录页修复', needsCodeChange: true, workspace: 'shared' }
    ])
    planValue.sharedBrief = '公共背景'
    const batch = await applyPlan(env, randomUUID(), { kind: 'draft', configuration: config(), allowBypass: false }, planValue)
    expect(env.created).toHaveLength(2)
    expect(env.created[0]?.input).toMatchObject({ title: '缓存排查', allowBypass: false })
    expect(batch.parentConversationId).toBe(env.created[0]?.id)
    expect(batch.main.sent).toBe(true)
    expect(env.sent[0]).toMatchObject({ id: batch.parentConversationId })
    expect(env.sent[0]?.text).toContain('背景：公共背景\n\n问题一？')
    expect(env.sent[0]?.text).toContain('完成标准：')
    expect(env.sent[1]?.text).toContain('本次背景：\n公共背景')
  })

  it('creates an empty hub parent when every group goes to a new conversation', async () => {
    env = harness()
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'draft', configuration: config(), allowBypass: true },
      plan([{ destination: 'new' }, { destination: 'new' }], ['问题一？', '问题二？'])
    )
    expect(env.created[0]?.input).toMatchObject({ title: '问题分流', allowBypass: true })
    expect(batch.main).toMatchObject({ groupId: null, sent: true })
    expect(env.sent.every((entry) => entry.id !== batch.parentConversationId)).toBe(true)
    expect(env.sent).toHaveLength(2)
  })
})

describe('ConversationSplitService follow-up routing and waiting states', () => {
  async function setupChild(h: ReturnType<typeof harness>) {
    const source = h.addChat(randomUUID(), '主会话')
    const sourceRef = { kind: 'conversation' as const, id: source.id }
    const batch = await applyPlan(
      h,
      randomUUID(),
      sourceRef,
      plan([{ destination: 'main' }, { destination: 'new', title: '缓存排查', doneMeans: '给出根因' }])
    )
    const child = batch.children[0]!
    return { source, sourceRef, batch, child, childId: child.conversationId! }
  }

  it('finds and sends a follow-up to an existing child conversation and re-summarizes the new turn', async () => {
    env = harness()
    const { source, batch, childId } = await setupChild(env)
    env.stageItems.set(childId, [assistant('a:1', '之前的回答')])
    env.setAnswer(() => JSON.stringify({ match: 1, confidence: 'high', reason: '同一个缓存问题' }))
    const route = await env.service.followUpPlan(source.id, '缓存那个问题再补充一下')
    expect(route).toMatchObject({
      batchId: batch.id,
      childId: batch.children[0]?.id,
      conversationId: childId,
      title: '缓存排查',
      confidence: 'high'
    })
    env.sent.length = 0
    const updated = await env.service.followUpSend({
      parentId: source.id,
      childId: route!.childId,
      text: '再补充一下缓存问题',
      ref: randomUUID(),
      expectedVersion: batch.version
    })
    expect(updated.children[0]).toMatchObject({
      state: 'sent',
      error: null,
      pendingRequest: null,
      waitReason: null
    })
    expect(env.sent).toHaveLength(1)
    expect(env.sent[0]).toMatchObject({ id: childId, text: '再补充一下缓存问题' })

    env.setAnswer(() => '新摘要：已补充结论')
    env.stageItems.set(childId, [assistant('a:2', '补充后的最终回答')])
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    const after = env.service.list(source.id)[0]?.children[0]
    expect(after).toMatchObject({ state: 'done', summary: '新摘要：已补充结论' })
    const events = env.service.events(batch.id)
    expect(events.some((event) => event.kind === 'child-follow-up' && event.actor === 'user')).toBe(true)
    expect(events.some((event) => event.kind === 'child-done')).toBe(true)
  })

  it('returns no follow-up route when there are no children or the model matches nothing', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    expect(await env.service.followUpPlan(source.id, '继续')).toBeNull()
    expect(env.asks).toHaveLength(0)

    const { source: childSource, batch, childId } = await setupChild(env)
    const asksBefore = env.asks.length
    env.setAnswer(() => JSON.stringify({ match: null, confidence: 'low', reason: '新问题' }))
    expect(await env.service.followUpPlan(childSource.id, '一个全新的问题')).toBeNull()
    expect(env.asks).toHaveLength(asksBefore + 1)
    expect(env.service.events(batch.id).length).toBeGreaterThan(0)
    expect(childId).toBeTruthy()
  })

  it('rejects stale follow-up sends and missing children', async () => {
    env = harness()
    const { source, batch } = await setupChild(env)
    await expect(
      env.service.followUpSend({
        parentId: source.id,
        childId: batch.children[0]!.id,
        text: '补充',
        expectedVersion: batch.version - 1
      })
    ).rejects.toMatchObject({ reason: 'split-batch-stale' })
    await expect(
      env.service.followUpSend({ parentId: source.id, childId: randomUUID(), text: '补充' })
    ).rejects.toMatchObject({ reason: 'split-child-not-found' })
  })

  it('tracks approval/question and quota waits in child state and clears them when work resumes', async () => {
    env = harness()
    const { source, batch, childId } = await setupChild(env)
    const request = {
      requestId: 'req-1',
      kind: 'approval' as const,
      tool: null,
      title: '运行测试命令',
      open: 1,
      decisions: ['allow' as const, 'deny' as const]
    }
    env.updateChat(childId, {
      chat: { turn: 'awaiting', request }
    })
    env.service.observeConversation(env.conversations.get(childId)!)
    let updated = env.service.list(source.id)[0]!
    expect(updated.children[0]).toMatchObject({
      state: 'waiting_approval',
      pendingRequest: { kind: 'approval', title: '运行测试命令', requestId: 'req-1' },
      waitReason: null
    })

    env.updateChat(childId, { chat: { turn: 'running', request: null } })
    env.service.observeConversation(env.conversations.get(childId)!)
    updated = env.service.list(source.id)[0]!
    expect(updated.children[0]).toMatchObject({ state: 'sent', pendingRequest: null, waitReason: null })

    env.updateChat(childId, {
      chat: { turn: 'awaiting', request: { ...request, requestId: 'req-2', kind: 'question', title: '要保留缓存吗？' } }
    })
    env.service.observeConversation(env.conversations.get(childId)!)
    updated = env.service.list(source.id)[0]!
    expect(updated.children[0]).toMatchObject({
      state: 'waiting_answer',
      pendingRequest: { kind: 'question', title: '要保留缓存吗？', requestId: 'req-2' }
    })

    env.updateChat(childId, { chat: { turn: 'idle', request: null } })
    env.stageItems.set(childId, [usageLimitItem('waiting', '额度已用尽，等待恢复')])
    env.service.observeConversation(env.conversations.get(childId)!)
    updated = env.service.list(source.id)[0]!
    expect(updated.children[0]).toMatchObject({
      state: 'waiting_quota',
      pendingRequest: null,
      waitReason: '额度已用尽，等待恢复'
    })
    const events = env.service.events(batch.id)
    expect(events.filter((event) => event.kind === 'child-waiting').length).toBeGreaterThanOrEqual(3)
    // 状态等待只更新面板，不额外唤醒主会话 Agent。
    expect(env.sent.filter((entry) => entry.id === source.id)).toHaveLength(1)
  })

  it('keeps unknown state conservative when a child conversation cannot be read', async () => {
    env = harness()
    const { source, childId } = await setupChild(env)
    env.conversations.delete(childId)
    const batch = env.service.list(source.id)[0]!
    expect(batch.children[0]).toMatchObject({
      state: 'unknown',
      waitReason: '状态无法确认，稍后重试'
    })
    expect(batch.children[0]?.state).not.toBe('failed')
    // 会话恢复可读后回到正常状态，不一直停在未知。
    env.conversations.set(childId, chat(childId, '缓存排查', { agent: 'claude' }))
    const recovered = env.service.list(source.id)[0]!
    expect(recovered.children[0]?.state).toBe('sent')
  })

  it('does not mark a turn failed while the child is waiting on quota', async () => {
    env = harness()
    const { source, childId } = await setupChild(env)
    env.updateChat(childId, { chat: { turn: 'idle', request: null } })
    env.stageItems.set(childId, [usageLimitItem('waiting', '等待额度恢复')])
    env.service.observeTurn(childId, 'stage-1', 'failed')
    await flush()
    expect(env.service.list(source.id)[0]?.children[0]).toMatchObject({
      state: 'waiting_quota',
      waitReason: '等待额度恢复'
    })
  })
})

describe('ConversationSplitService summaries, integration, briefs and persistence', () => {
  it('summarizes with done criteria and never repeats the same completed turn', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'main' }, { destination: 'new', title: '子问题', doneMeans: '必须给出根因' }])
    )
    const childId = batch.children[0]?.conversationId
    expect(childId).toBeTruthy()
    if (!childId) return
    env.stageItems.set(childId, [assistant('a:1', '这是子会话的完整回答')])
    env.setAnswer((input) => (input.prompt.includes('概括成不超过 200 字') ? '摘要：结论完成' : '{}'))
    const before = env.asks.length
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    const updated = env.service.list(batch.parentConversationId)[0]?.children[0]
    expect(updated).toMatchObject({ state: 'done', summary: '结论完成', error: null })
    expect(env.asks.length).toBe(before + 1)
    expect(env.asks.at(-1)?.prompt).toContain('必须给出根因')
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    await env.service.whenIdle(batch.id)
    expect(env.asks.length).toBe(before + 1)
    expect(env.service.events(batch.id).some((event) => event.kind === 'child-done')).toBe(true)
    // 全部子会话完成后自动向主会话发送一次整合请求，重复观察同一完成回合不会再次发送。
    const mainSent = env.sent.filter((entry) => entry.id === source.id)
    expect(mainSent).toHaveLength(2)
    expect(mainSent[1]?.text).toContain('结论完成')
    const afterAuto = env.service.list(source.id)[0]!
    expect(afterAuto.integration).toMatchObject({ auto: true })
    expect(afterAuto.version).toBeGreaterThan(batch.version)
    expect(env.service.events(batch.id).some((event) => event.kind === 'integrate' && event.actor === 'system')).toBe(true)
  })

  it('auto-integrates once after all children settle, waiting for the last one', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan(
        [
          { destination: 'new', title: '子一' },
          { destination: 'new', title: '子二' }
        ],
        ['问题一？', '问题二？']
      )
    )
    const [first, second] = batch.children
    if (!first?.conversationId || !second?.conversationId) throw new Error('missing children')
    env.stageItems.set(first.conversationId, [assistant('a:1', '第一个回答')])
    env.setAnswer(() => '摘要一')
    env.service.observeTurn(first.conversationId, 'stage-1', 'completed')
    await flush()
    await env.service.whenIdle(batch.id)
    expect(env.sent.filter((entry) => entry.id === source.id)).toHaveLength(0)
    expect(env.service.list(source.id)[0]?.integration).toBeNull()

    env.stageItems.set(second.conversationId, [assistant('a:2', '第二个回答')])
    env.setAnswer(() => '摘要二')
    env.service.observeTurn(second.conversationId, 'stage-1', 'completed')
    await flush()
    await env.service.whenIdle(batch.id)
    const mainSent = env.sent.filter((entry) => entry.id === source.id)
    expect(mainSent).toHaveLength(1)
    expect(mainSent[0]?.text).toContain('摘要一')
    expect(mainSent[0]?.text).toContain('摘要二')
    const final = env.service.list(source.id)[0]!
    expect(final.integration).toMatchObject({ auto: true })

    // 同一组摘要只自动整合一次；后续事件触发也不会重复发送。
    env.service.observeConversation(env.conversations.get(first.conversationId)!)
    await flush()
    await env.service.whenIdle(batch.id)
    expect(env.sent.filter((entry) => entry.id === source.id)).toHaveLength(1)
  })

  it('does not auto-integrate again after the user continues in a child conversation directly', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'new', title: '子问题' }])
    )
    const childId = batch.children[0]?.conversationId
    if (!childId) throw new Error('missing child')
    env.stageItems.set(childId, [assistant('a:1', '首次回答')])
    env.setAnswer(() => '首次摘要')
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    await env.service.whenIdle(batch.id)
    expect(env.sent.filter((entry) => entry.id === source.id)).toHaveLength(1)

    // 用户直接打开子会话继续提问：子会话恢复运行并完成后，只更新自身摘要，不再唤醒主会话。
    env.updateChat(childId, { chat: { turn: 'running', request: null } })
    env.service.observeConversation(env.conversations.get(childId)!)
    expect(env.service.list(source.id)[0]?.children[0]?.state).toBe('sent')
    env.updateChat(childId, { chat: { turn: 'idle', request: null } })
    env.stageItems.set(childId, [assistant('a:2', '子会话里追加后的回答')])
    env.setAnswer(() => '追加摘要')
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    await env.service.whenIdle(batch.id)
    expect(env.service.list(source.id)[0]?.children[0]).toMatchObject({
      state: 'done',
      summary: '追加摘要'
    })
    expect(env.sent.filter((entry) => entry.id === source.id)).toHaveLength(1)
    expect(
      env.service.events(batch.id).filter((event) => event.kind === 'integrate')
    ).toHaveLength(1)
  })

  it('auto-integrates after a child failure once every child is terminal', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan(
        [
          { destination: 'new', title: '成功的子会话' },
          { destination: 'new', title: '失败的子会话' }
        ],
        ['问题一？', '问题二？']
      )
    )
    const [first, second] = batch.children
    if (!first?.conversationId || !second?.conversationId) throw new Error('missing children')
    env.stageItems.set(first.conversationId, [assistant('a:1', '第一个回答')])
    env.setAnswer(() => '成功摘要')
    env.service.observeTurn(first.conversationId, 'stage-1', 'completed')
    await flush()
    await env.service.whenIdle(batch.id)
    expect(env.sent.filter((entry) => entry.id === source.id)).toHaveLength(0)

    env.service.observeTurn(second.conversationId, 'stage-1', 'failed')
    await flush()
    await env.service.whenIdle(batch.id)
    const mainSent = env.sent.filter((entry) => entry.id === source.id)
    expect(mainSent).toHaveLength(1)
    expect(mainSent[0]?.text).toContain('成功摘要')
    expect(mainSent[0]?.text).toContain('failed')
    expect(env.service.list(source.id)[0]?.integration).toMatchObject({ auto: true })
  })

  it('falls back to an excerpt and marks interrupted/failed turns as failed', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'main' }, { destination: 'new', title: '子问题' }])
    )
    const childId = batch.children[0]?.conversationId
    if (!childId) throw new Error('missing child')
    env.stageItems.set(childId, [assistant('a:1', '这是子会话的完整回答')])
    env.setAnswer(() => {
      throw new Error('summary down')
    })
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    expect(env.service.list(source.id)[0]?.children[0]).toMatchObject({ state: 'done', summary: '这是子会话的完整回答' })

    const batch2 = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'main' }, { destination: 'new', title: '另一组' }], ['另一问题', '再一问题'], {
        questions: [
          { id: 'q1', text: '主问题？' },
          { id: 'q2', text: '另一问题？' }
        ]
      })
    )
    const child2 = batch2.children[0]?.conversationId
    if (!child2) throw new Error('missing child 2')
    env.updateChat(child2, { chat: { turn: 'idle', request: null } })
    env.service.observeTurn(child2, 'stage-1', 'interrupted')
    await flush()
    expect(env.service.list(source.id).find((entry) => entry.id === batch2.id)?.children[0]).toMatchObject({
      state: 'failed',
      error: '子会话回合结束：interrupted'
    })
  })

  it('marks failed when no assistant text, and refuses integrate without done summaries', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'main' }, { destination: 'new', title: '子问题' }])
    )
    const childId = batch.children[0]?.conversationId
    if (!childId) throw new Error('missing child')
    await expect(env.service.integrate(source.id, batch.id)).rejects.toMatchObject({ reason: 'split-no-results' })
    env.stageItems.set(childId, [])
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    expect(env.service.list(source.id)[0]?.children[0]).toMatchObject({
      state: 'failed',
      error: '子会话没有返回内容'
    })
  })

  it('integrates completed summaries manually with expectedVersion while other children are active', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan(
        [
          { destination: 'new', title: '子问题' },
          { destination: 'new', title: '仍在运行' }
        ],
        ['问题一？', '问题二？']
      )
    )
    const childId = batch.children[0]?.conversationId
    if (!childId) throw new Error('missing child')
    env.stageItems.set(childId, [assistant('a:1', '完整回答')])
    env.setAnswer(() => '已完成')
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    await env.service.whenIdle(batch.id)
    const current = env.service.list(source.id)[0]!
    env.sent.length = 0
    await expect(env.service.integrate(source.id, batch.id, current.version - 1)).rejects.toMatchObject({
      reason: 'split-batch-stale'
    })
    await env.service.integrate(source.id, batch.id, current.version)
    await env.service.whenIdle(batch.id)
    expect(env.sent).toHaveLength(1)
    expect(env.sent[0]?.id).toBe(source.id)
    expect(env.sent[0]?.text).toContain('已完成')
    expect(env.sent[0]?.text).toContain('子问题')
    const after = env.service.list(source.id)[0]!
    expect(after.version).toBe(current.version + 1)
    expect(after.integration).toMatchObject({ auto: false })
    expect(env.service.events(batch.id).some((event) => event.kind === 'integrate' && event.actor === 'user')).toBe(true)
  })

  it('does not duplicate a legacy integration event after the last child result', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'new', title: '子问题' }])
    )
    const childId = batch.children[0]?.conversationId
    if (!childId) throw new Error('missing child')
    env.stageItems.set(childId, [assistant('a:1', '完整回答')])
    env.setAnswer(() => '已完成')
    env.service.observeTurn(childId, 'stage-1', 'completed')
    await flush()
    await env.service.whenIdle(batch.id)
    // 模拟升级前的旧批次：没有 integration 字段，但已有最后一次结果之后的整合事件。
    const stored = env.store.get(batch.id)!
    env.store.save({ ...stored, batch: { ...stored.batch, integration: null } })
    env.sent.length = 0
    await env.service.resumePending()
    await flush()
    await env.service.whenIdle(batch.id)
    expect(env.sent.filter((entry) => entry.id === source.id)).toHaveLength(0)
    expect(env.service.list(source.id)[0]?.integration).toMatchObject({ auto: true })
  })

  it('stores, versions and applies per-project long-lived briefs', async () => {
    env = harness()
    const h = env
    const source = h.addChat(randomUUID())
    expect(h.service.briefGet(REPO)).toBeNull()
    const first = h.service.briefSave(REPO, '长期项目背景 v1', null, 'split-preview')
    expect(first).toMatchObject({ projectPath: REPO, text: '长期项目背景 v1', version: 1, source: 'split-preview' })
    expect(h.service.briefGet(REPO)).toEqual(first)
    expect(() => h.service.briefSave(REPO, '冲突', 0)).toThrow(expect.objectContaining({ reason: 'split-brief-conflict' }))
    const second = h.service.briefSave(REPO, '长期项目背景 v2', 1)
    expect(second.version).toBe(2)

    // plan 时返回当前背景；apply 时重新读取最新背景并放入结构化首条消息。
    h.setAnswer(() =>
      JSON.stringify({
        sharedBrief: '本次背景',
        groups: [
          { title: '主', items: [1], destination: 'main', needsCodeChange: false },
          { title: '子', items: [2], destination: 'new', needsCodeChange: false }
        ]
      })
    )
    const planValue = await h.service.plan({ kind: 'conversation', id: source.id }, '1. 问题一？\n2. 问题二？')
    expect(planValue.projectBrief?.text).toBe('长期项目背景 v2')
    h.service.briefSave(REPO, '长期项目背景 v3', 2)
    const applied = await h.service.apply({
      ref: randomUUID(),
      source: { kind: 'conversation', id: source.id },
      plan: planValue
    })
    await h.service.whenIdle(applied.id)
    const childMessage = h.sent.find((entry) => entry.id !== source.id)?.text ?? ''
    expect(childMessage).toContain('长期项目背景 v3')
    expect(childMessage).toContain('本次背景')
  })

  it('resumes pending sends and offline-completed summaries from persisted state', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    env.setSendFailure((input) => input.id !== source.id)
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'main' }, { destination: 'new', title: '离线完成' }])
    )
    expect(batch.children[0]?.state).toBe('pending')
    env.setSendFailure(null)
    const current = env
    const restarted = new ConversationSplitService({
      store: current.store,
      chats: {
        get: (id) => {
          const found = current.conversations.get(id)
          if (!found) throw new Rejection('conversation-not-found', 'missing')
          return found
        },
        configuration: (id) => current.configurations.get(id) ?? config(),
        allowsBypass: (id) => current.bypass.get(id) ?? false,
        stageChatItems: (id) => current.stageItems.get(id) ?? [],
        latestStageId: () => null
      },
      ask: async () => '离线摘要',
      createConversation: async (input) => {
        throw new Error(`unexpected create ${input.title}`)
      },
      sendMessage: async (input) => {
        current.sent.push(input)
      },
      changed: () => {},
      now: () => 2000
    })
    await restarted.resumePending()
    expect(restarted.list(source.id)[0]?.children[0]).toMatchObject({ state: 'sent', error: null })
    expect(current.sent.filter((entry) => entry.id !== source.id)).toHaveLength(1)

    const childId = restarted.list(source.id)[0]?.children[0]?.conversationId
    if (!childId) throw new Error('missing child')
    current.updateChat(childId, { lastTurn: { stageId: 'stage-1', id: 'turn:1', state: 'completed' } })
    current.stageItems.set(childId, [assistant('a:1', '离线期间完成的回答')])
    await restarted.resumePending()
    await flush()
    await restarted.whenIdle(batch.id)
    expect(restarted.list(source.id)[0]?.children[0]).toMatchObject({ state: 'done', summary: '离线摘要' })
    const integrated = current.sent.filter((entry) => entry.id === source.id)
    expect(integrated.at(-1)?.text).toContain('离线摘要')
    expect(restarted.list(source.id)[0]?.integration).toMatchObject({ auto: true })
  })

  it('cleans up records and logs removal when a child or parent conversation is deleted', async () => {
    env = harness()
    const source = env.addChat(randomUUID())
    const batch = await applyPlan(
      env,
      randomUUID(),
      { kind: 'conversation', id: source.id },
      plan([{ destination: 'main' }, { destination: 'new', title: '子一' }, { destination: 'new', title: '子二' }])
    )
    const childId = batch.children[0]?.conversationId
    if (!childId) throw new Error('missing child')
    env.service.conversationDeleted(childId)
    const remaining = env.service.list(source.id)[0]!
    expect(remaining.children).toHaveLength(1)
    expect(remaining.version).toBeGreaterThan(batch.version)
    expect(env.service.events(batch.id).some((event) => event.kind === 'child-removed')).toBe(true)

    env.service.conversationDeleted(source.id)
    expect(env.store.listByParent(source.id)).toHaveLength(0)
  })
})
