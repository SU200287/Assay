import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PullRequestLink,
  PullRequestRepo,
  PullRequestReviewCapabilities,
  PullRequestReviewCommentDraft,
  PullRequestReviewThread,
  Task
} from '@antumi/protocol'
import type { HostPull, HostReviewFiles, PullRequestHost } from './pull-request-host'
import { PullRequestService } from './pull-request-service'
import { PullRequestStore } from './pull-request-store'
import { TaskStore } from './task-store'

const SHA = 'a'.repeat(40)
const repo: PullRequestRepo = { host: 'github', owner: 'flyhero', name: 'antumi' }

const capabilities = (overrides: Partial<PullRequestReviewCapabilities> = {}): PullRequestReviewCapabilities => ({
  reply: true,
  resolve: true,
  inlineComment: true,
  submitReview: true,
  verdicts: ['comment', 'approve', 'request-changes'],
  ...overrides
})

const pull: HostPull = {
  number: 7,
  url: 'https://github.com/flyhero/antumi/pull/7',
  state: 'open',
  draft: false,
  title: 'Review actions',
  headSha: SHA,
  headRef: 'antumi/review',
  headOwner: 'flyhero',
  base: 'main',
  mergeable: 'mergeable',
  mergedAt: null,
  updatedAt: 1_000
}

const thread: PullRequestReviewThread = {
  id: 'PRRT_thread',
  path: 'src/app.ts',
  line: 12,
  side: 'new',
  resolved: false,
  canResolve: true,
  comments: [{ id: 'diff:42', author: 'ann', body: 'Rename this', url: 'https://github.com/c/42', createdAt: 900 }]
}

const draft: PullRequestReviewCommentDraft = { path: 'src/app.ts', line: 12, side: 'new', body: 'Please rename' }

function fakeHost(overrides: Partial<PullRequestHost> = {}): PullRequestHost {
  const base: PullRequestHost = {
    available: async () => true,
    accountFor: () => 'flyhero',
    defaultBranch: async () => 'main',
    pull: async () => pull,
    pullsByHead: async () => [pull],
    createPull: async () => pull,
    checks: async () => [],
    reviews: async () => [],
    comments: async () => [],
    jobLogTail: async () => null,
    rerunChecks: async () => 0,
    merge: async () => {},
    reviewCapabilities: () => capabilities(),
    reviewThreads: async () => ({ threads: [thread] }),
    reviewFiles: async () => ({ files: [] }),
    replyToThread: async () => {},
    resolveThread: async () => {},
    submitReview: async () => {}
  }
  return { ...base, ...overrides }
}

function linkOf(task: Task): PullRequestLink {
  return {
    taskId: task.id,
    repoPath: '/repo',
    repo,
    number: 7,
    url: pull.url,
    headBranch: pull.headRef,
    base: pull.base,
    status: {
      state: 'open', draft: false, title: pull.title, headSha: SHA, base: 'main', mergeable: 'mergeable',
      checks: [], reviews: [], comments: [], mergedAt: null, updatedAt: 1_000
    },
    problem: null,
    fetchedAt: null,
    refreshing: false
  }
}

describe('PullRequestService review actions', () => {
  let root: string
  let tasks: TaskStore
  let store: PullRequestStore
  let task: Task
  let host: PullRequestHost
  let service: PullRequestService

  const makeService = (next: PullRequestHost = host) => new PullRequestService(
    { get: (id: string) => { if (id !== task.id) throw new Error('task missing'); return task } },
    { status: async () => { throw new Error('unused') }, execute: async () => { throw new Error('unused') } },
    store,
    next,
    { now: () => 1_000_000 }
  )

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-pr-review-'))
    const database = path.join(root, 'antumi.db')
    tasks = new TaskStore(database)
    store = new PullRequestStore(database)
    task = tasks.create('Review this PR')
    store.put(linkOf(task))
    host = fakeHost()
    service = makeService()
  })

  afterEach(() => {
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('reads threads at the refreshed head with the host capabilities that gate each action', async () => {
    const reviewThreads = vi.fn(async () => ({ threads: [thread] }))
    const next = makeService(fakeHost({ reviewThreads, reviewCapabilities: () => capabilities({ verdicts: ['comment', 'approve'] }) }))
    const result = await next.reviewThreads(task.id, '/repo')
    expect(reviewThreads).toHaveBeenCalledWith(repo, 7)
    expect(result).toMatchObject({ headSha: SHA, threads: [thread], capabilities: { verdicts: ['comment', 'approve'] } })
  })

  it('passes a reply to the host trimmed, and refuses an empty one', async () => {
    const replyToThread = vi.fn(async () => {})
    const next = makeService(fakeHost({ replyToThread }))
    await next.replyToThread(task.id, '/repo', thread.id, '  thanks  ')
    expect(replyToThread).toHaveBeenCalledWith(repo, 7, thread.id, 'thanks')
    await expect(next.replyToThread(task.id, '/repo', thread.id, '   ')).rejects.toMatchObject({ reason: 'pull-request-review-empty' })
    expect(replyToThread).toHaveBeenCalledTimes(1)
  })

  it('resolves a thread only where the host supports it', async () => {
    const resolveThread = vi.fn(async () => {})
    await makeService(fakeHost({ resolveThread })).resolveThread(task.id, '/repo', thread.id, true)
    expect(resolveThread).toHaveBeenCalledWith(repo, 7, thread.id, true)

    const unsupported = vi.fn(async () => {})
    const next = makeService(fakeHost({ resolveThread: unsupported, reviewCapabilities: () => capabilities({ resolve: false }) }))
    await expect(next.resolveThread(task.id, '/repo', thread.id, true)).rejects.toMatchObject({ reason: 'pull-request-review-unsupported' })
    expect(unsupported).not.toHaveBeenCalled()
  })

  it('submits the verdict, summary and inline comments at the head the drafts were written on', async () => {
    const submitReview = vi.fn(async () => {})
    const next = makeService(fakeHost({ submitReview }))
    const result = await next.submitReview(task.id, '/repo', {
      expectedHeadSha: SHA,
      verdict: 'request-changes',
      body: 'Please adjust this',
      comments: [draft]
    })
    expect(submitReview).toHaveBeenCalledWith(repo, 7, {
      expectedHeadSha: SHA,
      verdict: 'request-changes',
      body: 'Please adjust this',
      comments: [draft]
    })
    expect(result.status?.headSha).toBe(SHA)
  })

  it('refuses a draft written against an older head before anything reaches the host', async () => {
    const submitReview = vi.fn(async () => {})
    const next = makeService(fakeHost({ submitReview }))
    await expect(next.submitReview(task.id, '/repo', {
      expectedHeadSha: 'b'.repeat(40),
      verdict: 'comment',
      body: 'One comment',
      comments: [draft]
    })).rejects.toMatchObject({ reason: 'pull-request-head-moved' })
    expect(submitReview).not.toHaveBeenCalled()
  })

  it('refuses a verdict the provider does not offer, such as request-changes on GitLab', async () => {
    const submitReview = vi.fn(async () => {})
    const next = makeService(fakeHost({ submitReview, reviewCapabilities: () => capabilities({ verdicts: ['comment', 'approve'] }) }))
    await expect(next.submitReview(task.id, '/repo', {
      expectedHeadSha: SHA,
      verdict: 'request-changes',
      body: 'No',
      comments: []
    })).rejects.toMatchObject({ reason: 'pull-request-review-verdict-unsupported' })
    expect(submitReview).not.toHaveBeenCalled()
  })

  it('refuses an empty comment review and inline comments where the provider has none', async () => {
    const submitReview = vi.fn(async () => {})
    const next = makeService(fakeHost({ submitReview }))
    await expect(next.submitReview(task.id, '/repo', { expectedHeadSha: SHA, verdict: 'comment', body: '  ', comments: [] }))
      .rejects.toMatchObject({ reason: 'pull-request-review-empty' })

    const noInline = makeService(fakeHost({ submitReview, reviewCapabilities: () => capabilities({ inlineComment: false }) }))
    await expect(noInline.submitReview(task.id, '/repo', { expectedHeadSha: SHA, verdict: 'comment', body: 'x', comments: [draft] }))
      .rejects.toMatchObject({ reason: 'pull-request-review-unsupported' })
    expect(submitReview).not.toHaveBeenCalled()
  })

  it('posts one review when submit is asked twice at once', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const submitReview = vi.fn(async () => { await gate })
    const next = makeService(fakeHost({ submitReview }))
    const fields = { expectedHeadSha: SHA, verdict: 'comment' as const, body: 'One review', comments: [draft] }
    const first = next.submitReview(task.id, '/repo', fields)
    const second = next.submitReview(task.id, '/repo', fields).catch((error: unknown) => error)
    await expect(second).resolves.toMatchObject({ reason: 'pull-request-review-busy' })
    release()
    await first
    expect(submitReview).toHaveBeenCalledTimes(1)
  })

  it('refuses review actions on a merged pull request', async () => {
    const open = linkOf(task)
    store.put({ ...open, status: open.status ? { ...open.status, state: 'merged' } : null })
    await expect(service.replyToThread(task.id, '/repo', thread.id, 'late')).rejects.toMatchObject({ reason: 'pull-request-not-open' })
    await expect(service.submitReview(task.id, '/repo', { expectedHeadSha: SHA, verdict: 'approve', body: '', comments: [] }))
      .rejects.toMatchObject({ reason: 'pull-request-not-open' })
  })

  it('refuses files where inline comments are unsupported instead of showing a dead diff', async () => {
    const reviewFiles = vi.fn(async (): Promise<HostReviewFiles> => ({ files: [] }))
    const next = makeService(fakeHost({ reviewFiles, reviewCapabilities: () => capabilities({ inlineComment: false }) }))
    await expect(next.reviewFiles(task.id, '/repo')).rejects.toMatchObject({ reason: 'pull-request-review-unsupported' })
    expect(reviewFiles).not.toHaveBeenCalled()
  })

  it('returns review files at the stored head', async () => {
    const files = [{ path: 'src/app.ts', oldPath: null, additions: 1, deletions: 0, hunks: [] }]
    const next = makeService(fakeHost({ reviewFiles: async (): Promise<HostReviewFiles> => ({ files, truncated: true }) }))
    await expect(next.reviewFiles(task.id, '/repo')).resolves.toEqual({ headSha: SHA, files, truncated: true })
  })

  it('refuses an unavailable review view without a status instead of inventing threads', async () => {
    store.put({ ...linkOf(task), status: null, fetchedAt: 1_000_000 })
    await expect(service.reviewThreads(task.id, '/repo')).rejects.toMatchObject({ reason: 'pull-request-status-unknown' })
    await expect(service.replyToThread(task.id, '/repo', 'thread', 'x')).rejects.toMatchObject({ reason: 'pull-request-not-found' })
  })
})
