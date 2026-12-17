import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Task, type PullRequestAutomation, type PullRequestLink, type PullRequestStatus } from '@antumi/protocol'
import { GitHubClient } from './github-client'
import { PullRequestAutomationStore } from './pull-request-automation'
import { PullRequestService, type PullRequestChat } from './pull-request-service'
import { PullRequestStore } from './pull-request-store'
import { TaskStore } from './task-store'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const CONVERSATION = '11111111-1111-4111-8111-111111111111'

const pull = (overrides: Record<string, unknown> = {}) => ({
  number: 7, html_url: 'https://github.com/flyhero/antumi/pull/7', state: 'open', draft: false, title: 'Add automation',
  head: { sha: SHA_A, ref: 'antumi/abc', repo: { owner: { login: 'flyhero' } } }, base: { ref: 'main' },
  mergeable: true, merged_at: null, updated_at: '2026-12-08T10:00:00Z', ...overrides
})

const check = (id: number, conclusion: string) => ({
  id, name: `check ${id}`, status: 'completed', conclusion, html_url: null, completed_at: null
})

type Call = { path: string; method: string; body: unknown }

describe('PullRequestService automation', () => {
  let dir: string
  let tasks: TaskStore
  let store: PullRequestStore
  let automation: PullRequestAutomationStore
  let task: Task
  let calls: Call[]
  let service: PullRequestService
  let headSha: string
  let pullState: 'open' | 'closed'
  let mergedAt: string | null
  let checkRuns: ReturnType<typeof check>[]
  let reviews: unknown[]
  let pullMergeable: boolean | null
  let mergeReply: () => Response
  let now: number
  let send: ReturnType<typeof vi.fn<PullRequestChat['send']>>
  let resumeChat: ReturnType<typeof vi.fn<PullRequestChat['resumeChat']>>
  let automationChanged: ReturnType<typeof vi.fn<(taskId: string, states: PullRequestAutomation[]) => void>>

  const status = (overrides: Partial<PullRequestStatus> = {}): PullRequestStatus => ({
    state: 'open', draft: false, title: 'Add automation', headSha: SHA_A, base: 'main', mergeable: 'mergeable',
    checks: [], reviews: [], comments: [], mergedAt: null, updatedAt: 0, ...overrides
  })
  const link = (overrides: Partial<PullRequestLink> = {}): PullRequestLink => ({
    taskId: task.id, repoPath: '/repo', repo: { host: 'github', owner: 'flyhero', name: 'antumi' }, number: 7,
    url: 'https://github.com/flyhero/antumi/pull/7', headBranch: 'antumi/abc', base: 'main',
    status: status(), problem: null, fetchedAt: 1, refreshing: false, ...overrides
  })

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-pr-automation-'))
    tasks = new TaskStore(path.join(dir, 'antumi.db'))
    store = new PullRequestStore(path.join(dir, 'antumi.db'))
    now = 1_000_000
    automation = new PullRequestAutomationStore(path.join(dir, 'antumi.db'), () => now)
    task = Task.parse({
      ...tasks.create('A'),
      status: 'review',
      conversationId: CONVERSATION,
      repos: [{ path: '/repo', worktreePath: '/repo-wt', branch: 'antumi/abc', startRef: null, start: null }]
    })
    calls = []
    headSha = SHA_A
    pullState = 'open'
    mergedAt = null
    checkRuns = []
    reviews = []
    pullMergeable = true
    mergeReply = () => {
      pullState = 'closed'
      mergedAt = '2026-12-08T11:00:00Z'
      return Response.json({ merged: true })
    }
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      const call: Call = { path: url.pathname, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined }
      calls.push(call)
      if (call.path === '/repos/flyhero/antumi') return Response.json({ default_branch: 'main', permissions: { push: true } })
      if (call.path === '/repos/flyhero/antumi/pulls/7') {
        return Response.json(pull({ state: pullState, merged_at: mergedAt, mergeable: pullMergeable, head: { sha: headSha, ref: 'antumi/abc', repo: { owner: { login: 'flyhero' } } } }))
      }
      if (call.path.includes('/check-runs')) return Response.json({ check_runs: checkRuns })
      if (call.path.includes('/status')) return Response.json({ statuses: [] })
      if (call.path.includes('/reviews')) return Response.json(reviews)
      if (call.path === '/repos/flyhero/antumi/pulls/7/merge' && call.method === 'PUT') return mergeReply()
      return Response.json([])
    }
    const client = new GitHubClient({ credentialsFor: () => [] }, { ghAccounts: async () => [{ login: null, token: 'gh-secret' }], fetch, now: () => now })
    send = vi.fn<PullRequestChat['send']>(async () => {})
    resumeChat = vi.fn<PullRequestChat['resumeChat']>(async () => {})
    automationChanged = vi.fn()
    service = new PullRequestService({ get: () => task }, { status: async () => { throw new Error('unused') }, execute: async () => { throw new Error('unused') } }, store, client, {
      now: () => now,
      automation,
      automationChanged,
      chat: { turnOver: () => true, resumeChat, send, putText: async () => '/tmp/checks.txt' }
    })
  })
  afterEach(() => {
    service.stop()
    automation.close()
    store.close()
    tasks.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('merges on its own once every check passed, by the method the user picked', async () => {
    store.put(link())
    service.setAutomation(task.id, '/repo', { mergeEnabled: true, mergeMethod: 'squash' })
    checkRuns = [check(1, 'success'), check(2, 'skipped')]

    const [result] = await service.refresh(task.id, '/repo', true)

    expect(calls.find((call) => call.method === 'PUT')).toMatchObject({
      path: '/repos/flyhero/antumi/pulls/7/merge',
      body: { merge_method: 'squash', sha: SHA_A }
    })
    expect(result?.status?.state).toBe('merged')
    const state = automation.state(task.id, '/repo')
    expect(state.activity.at(-1)).toMatchObject({ kind: 'merge', outcome: 'done', headSha: SHA_A })
    expect(automationChanged).toHaveBeenCalled()
  })

  it('attempts the fresh head once, records a host refusal, and does not retry the same head', async () => {
    store.put(link({ status: status({ headSha: SHA_A }) }))
    service.setAutomation(task.id, '/repo', { mergeEnabled: true, mergeMethod: 'squash' })
    headSha = SHA_B
    checkRuns = [check(1, 'success')]
    // GitHub refuses a merge whose head moved after core read it.
    mergeReply = () => new Response(JSON.stringify({ message: 'Head branch was modified. Review and try the merge again.' }), { status: 409 })

    await service.refresh(task.id, '/repo', true)

    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
    expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({ sha: SHA_B })
    const state = automation.state(task.id, '/repo')
    expect(state.activity.at(-1)).toMatchObject({ kind: 'merge', outcome: 'failed', headSha: SHA_B })
    expect(state.activity.at(-1)?.message).toContain('自动合并失败')

    await service.refresh(task.id, '/repo', true)
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
  })

  it('hands new failed checks back once, without sending the same failures again', async () => {
    store.put(link())
    service.setAutomation(task.id, '/repo', { handoffChecks: true })
    checkRuns = [check(1, 'failure'), check(2, 'success')]

    await service.refresh(task.id, '/repo', true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(String(send.mock.calls[0]?.[1])).toContain('<untrusted-source>')
    expect(automation.state(task.id, '/repo').activity.at(-1)).toMatchObject({ kind: 'handoff', outcome: 'done', headSha: SHA_A })

    // Same head and same failures: the ref already went to the agent.
    await service.refresh(task.id, '/repo', true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('hands changes-requested review feedback back once, and keeps auto-merge waiting', async () => {
    store.put(link())
    service.setAutomation(task.id, '/repo', { handoffReviews: true, mergeEnabled: true, mergeMethod: 'squash' })
    checkRuns = [check(1, 'success')]
    reviews = [{ id: 3, user: { login: 'ann' }, state: 'CHANGES_REQUESTED', body: 'Please add tests', submitted_at: '2026-12-08T10:00:00Z' }]

    await service.refresh(task.id, '/repo', true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(String(send.mock.calls[0]?.[1])).toContain('Please add tests')
    expect(automation.state(task.id, '/repo').activity.at(-1)).toMatchObject({ kind: 'handoff', outcome: 'done', headSha: SHA_A })
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0)

    // 同一 head 与同一组意见不重复回传，也仍不自动合并。
    await service.refresh(task.id, '/repo', true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0)

    // 意见解决后恢复自动合并。
    reviews = []
    store.put(link({ status: status({ checks: [{ id: 'check:1', name: 'check 1', state: 'success', url: null, completedAt: null }], reviews: [] }) }))
    await service.refresh(task.id, '/repo', true)
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
  })

  it('hands merge conflicts to the agent once and keeps auto-merge waiting', async () => {
    store.put(link())
    service.setAutomation(task.id, '/repo', { handoffConflicts: true, mergeEnabled: true, mergeMethod: 'squash' })
    pullMergeable = false
    checkRuns = [check(1, 'success')]

    await service.refresh(task.id, '/repo', true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(String(send.mock.calls[0]?.[1])).toContain('合并冲突')
    expect(automation.state(task.id, '/repo').activity.at(-1)).toMatchObject({ kind: 'handoff', outcome: 'done', headSha: SHA_A })
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0)

    await service.refresh(task.id, '/repo', true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  })

  it('keeps a failed handoff visible and retries it once the agent is free', async () => {
    store.put(link())
    service.setAutomation(task.id, '/repo', { handoffChecks: true })
    checkRuns = [check(1, 'failure')]
    send.mockRejectedValueOnce(new Error('Agent 正在处理，请等这一轮结束。'))

    await service.refresh(task.id, '/repo', true)
    expect(automation.state(task.id, '/repo').activity.at(-1)).toMatchObject({ kind: 'handoff', outcome: 'failed' })

    await service.refresh(task.id, '/repo', true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(automation.state(task.id, '/repo').activity.at(-1)).toMatchObject({ kind: 'handoff', outcome: 'done' })
  })

  it('does nothing while both switches are off, and stops after one is turned off', async () => {
    store.put(link())
    checkRuns = [check(1, 'success')]

    await service.refresh(task.id, '/repo', true)
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0)

    service.setAutomation(task.id, '/repo', { mergeEnabled: true, mergeMethod: 'squash' })
    service.setAutomation(task.id, '/repo', { mergeEnabled: false })
    await service.refresh(task.id, '/repo', true)
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0)

    checkRuns = [check(1, 'failure')]
    service.setAutomation(task.id, '/repo', { handoffChecks: true })
    service.setAutomation(task.id, '/repo', { handoffChecks: false })
    await service.refresh(task.id, '/repo', true)
    expect(send).not.toHaveBeenCalled()
    expect(automation.state(task.id, '/repo').mergeEnabled).toBe(false)
    expect(automation.state(task.id, '/repo').handoffChecks).toBe(false)
  })

  it('keeps the switches across a restart', () => {
    const file = path.join(dir, 'settings.db')
    const first = new PullRequestAutomationStore(file, () => now)
    first.save('task', '/repo', { mergeEnabled: true, mergeMethod: 'rebase', handoffChecks: true, handoffReviews: true, handoffConflicts: true })
    first.close()

    const second = new PullRequestAutomationStore(file, () => now)
    try {
      expect(second.state('task', '/repo')).toMatchObject({ mergeEnabled: true, mergeMethod: 'rebase', handoffChecks: true, handoffReviews: true, handoffConflicts: true })
      expect(second.state('task', '/missing')).toMatchObject({ mergeEnabled: false, mergeMethod: 'squash', handoffChecks: false, handoffReviews: false, handoffConflicts: false })
    } finally {
      second.close()
    }
  })
})
