import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Task, type PullRequestLink, type PullRequestStatus } from '@antumi/protocol'
import { Rejection } from './rejection'
import {
  MAX_GUIDE_EXCERPT_LINES,
  MAX_GUIDE_EXCERPTS,
  MAX_GUIDE_EXCERPTS_PER_STOP,
  MAX_GUIDE_PROMPT_CHARS,
  MAX_GUIDE_STOPS,
  PullRequestReviewGuideService,
  parseGuideChange,
  reviewGuideFromAnswer,
  reviewGuidePrompt,
  type GuideChange,
  type ReviewGuideSummary
} from './pull-request-review-guide-service'

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,4 @@',
  ' const a = 1',
  '+const added = 2',
  ' const b = 3',
  ' const c = 4',
  'diff --git a/deleted.txt b/deleted.txt',
  'deleted file mode 100644',
  'index 3333333..0000000',
  '--- a/deleted.txt',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-old one',
  '-old two',
  'diff --git a/image.png b/image.png',
  'index 4444444..5555555 100644',
  'Binary files a/image.png and b/image.png differ'
].join('\n')

const summary: ReviewGuideSummary = {
  number: 7,
  title: 'Add a guide',
  headSha: 'a'.repeat(40),
  headBranch: 'feature/guide',
  base: 'main',
  taskTitle: 'Write the guide'
}

const answer = (overrides: Record<string, unknown> = {}): string => JSON.stringify({
  stops: [
    {
      title: 'Start at the added line',
      summary: 'The added line changes the value.',
      attention: null,
      excerpts: [{ path: 'src/a.ts', side: 'new', start: 2, end: 2, caption: 'The new value' }],
      files: [],
      notes: [],
      questions: [],
      ...overrides
    }
  ]
})

describe('parseGuideChange', () => {
  it('keeps paths, the real line numbers on both sides, and files without textual hunks', () => {
    const change = parseGuideChange(PATCH)
    expect(change.files.map((file) => file.path)).toEqual(['src/a.ts', 'deleted.txt', 'image.png'])
    expect(change.files[0]?.hunks[0]).toMatchObject({ oldStart: 1, oldEnd: 3, newStart: 1, newEnd: 4 })
    expect(change.files[0]?.hunks[0]?.lines).toEqual([
      { kind: 'context', oldLine: 1, newLine: 1, text: 'const a = 1' },
      { kind: 'addition', oldLine: null, newLine: 2, text: 'const added = 2' },
      { kind: 'context', oldLine: 2, newLine: 3, text: 'const b = 3' },
      { kind: 'context', oldLine: 3, newLine: 4, text: 'const c = 4' }
    ])
    expect(change.files[1]?.hunks[0]?.lines.map((line) => line.oldLine)).toEqual([1, 2])
    expect(change.files[2]?.hunks).toEqual([])
  })

  it('includes changed names git reports without a patch (binary or mode-only)', () => {
    const change = parseGuideChange('', ['a.bin', 'b.txt'])
    expect(change.files.map((file) => file.path)).toEqual(['a.bin', 'b.txt'])
    expect(change.files.every((file) => file.hunks.length === 0)).toBe(true)
  })
})

describe('reviewGuidePrompt', () => {
  it('asks for the bounded JSON shape and fences the real diff as data', () => {
    const change = parseGuideChange(PATCH)
    const prompt = reviewGuidePrompt(summary, change)
    expect(prompt).toContain('只输出一个 JSON 对象')
    expect(prompt).toContain('"excerpts"')
    expect(prompt).toContain('"questions"')
    expect(prompt).toContain('<diff>')
    expect(prompt).toContain('src/a.ts')
    expect(prompt).toContain('+const added = 2')
    expect(prompt).toContain('不要声称测试通过')
    expect(prompt).toContain('PR #7')
    expect(prompt.length).toBeLessThanOrEqual(MAX_GUIDE_PROMPT_CHARS)
  })

  it('caps a huge diff and still lists the changed files', () => {
    const files = Array.from({ length: 200 }, (_, index) => ({
      path: `src/f${index}.ts`,
      oldPath: null,
      patch: `diff --git a/src/f${index}.ts b/src/f${index}.ts\n+${'x'.repeat(1000)}`,
      additions: 1,
      deletions: 0,
      hunks: []
    }))
    const change: GuideChange = { files }
    const prompt = reviewGuidePrompt(summary, change)
    expect(prompt.length).toBeLessThanOrEqual(MAX_GUIDE_PROMPT_CHARS)
    expect(prompt).toContain('src/f0.ts')
    expect(prompt).toContain('另有')
    expect(prompt).toContain('diff 因长度省略')
  })
})

describe('reviewGuideFromAnswer', () => {
  it('accepts a bare stop array as well as the requested object', () => {
    const change = parseGuideChange(PATCH)
    const stop = {
      title: 'Array stop',
      summary: '',
      attention: null,
      excerpts: [{ path: 'src/a.ts', side: 'new', start: 2, end: 2, caption: 'Added' }],
      files: [],
      notes: [],
      questions: []
    }
    const guide = reviewGuideFromAnswer(JSON.stringify([stop]), change, { headSha: summary.headSha, generatedAt: 1, model: null })
    expect(guide.stops[0]?.title).toBe('Array stop')
  })

  it('attaches the code that is actually in the diff and drops invented paths', () => {
    const change = parseGuideChange(PATCH)
    const guide = reviewGuideFromAnswer(
      answer({ excerpts: [
        { path: 'src/a.ts', side: 'new', start: 2, end: 2, caption: 'The new value' },
        { path: 'src/not-here.ts', side: 'new', start: 1, end: 1, caption: 'Invented' }
      ] }),
      change,
      { headSha: summary.headSha, generatedAt: 1, model: 'small' }
    )
    expect(guide.headSha).toBe(summary.headSha)
    expect(guide.model).toBe('small')
    expect(guide.stops[0]?.excerpts).toEqual([
      { path: 'src/a.ts', side: 'new', start: 2, end: 2, caption: 'The new value', code: '   2 const added = 2' }
    ])
  })

  it('clamps ranges to the hunk and refuses a guide with no grounded excerpt', () => {
    const change = parseGuideChange(PATCH)
    const guide = reviewGuideFromAnswer(
      answer({ excerpts: [{ path: 'src/a.ts', side: 'new', start: 2, end: 30, caption: 'out' }] }),
      change,
      { headSha: summary.headSha, generatedAt: 1, model: null }
    )
    expect(guide.stops[0]?.excerpts[0]).toMatchObject({ start: 2, end: 4 })
    expect(guide.stops[0]?.excerpts[0]?.code).toContain('const added = 2')

    expect(() => reviewGuideFromAnswer(
      answer({ excerpts: [{ path: 'src/a.ts', side: 'new', start: 99, end: 100, caption: 'gone' }] }),
      change,
      { headSha: summary.headSha, generatedAt: 1, model: null }
    )).toThrow(expect.objectContaining<Partial<Rejection>>({ reason: 'pull-request-guide-invalid' }))
  })

  it('caps stops, excerpts, notes, questions and excerpt length', () => {
    const lines = ['diff --git a/src/big.ts b/src/big.ts', '--- a/src/big.ts', '+++ b/src/big.ts', '@@ -1,80 +1,80 @@']
    for (let line = 1; line <= 80; line++) lines.push(`+line ${line}`)
    const change = parseGuideChange(lines.join('\n'))
    const stops = Array.from({ length: 20 }, (_, index) => ({
      title: `Stop ${index}`,
      summary: 'summary',
      attention: null,
      excerpts: Array.from({ length: 8 }, (_, excerpt) => ({
        path: 'src/big.ts',
        side: 'new',
        start: Math.min(80, excerpt * 10 + 1),
        end: 80,
        caption: 'range'
      })),
      files: [],
      notes: Array.from({ length: 12 }, (_, note) => ({
        path: 'src/big.ts',
        side: 'new',
        line: 1,
        title: `Note ${note}`,
        body: 'body'
      })),
      questions: Array.from({ length: 12 }, (_, question) => `Question ${question}`)
    }))
    const guide = reviewGuideFromAnswer(JSON.stringify({ stops }), change, { headSha: summary.headSha, generatedAt: 1, model: null })
    expect(guide.stops.length).toBeLessThanOrEqual(MAX_GUIDE_STOPS)
    expect(guide.stops.every((stop) => stop.excerpts.length <= MAX_GUIDE_EXCERPTS_PER_STOP)).toBe(true)
    expect(guide.stops.reduce((sum, stop) => sum + stop.excerpts.length, 0)).toBeLessThanOrEqual(MAX_GUIDE_EXCERPTS)
    expect(guide.stops.every((stop) => stop.notes.length <= 6)).toBe(true)
    expect(guide.stops.every((stop) => stop.questions.length <= 4)).toBe(true)
    expect(guide.stops.every((stop) => stop.excerpts.every((excerpt) => excerpt.code.split('\n').length <= MAX_GUIDE_EXCERPT_LINES))).toBe(true)
  })
})

describe('PullRequestReviewGuideService', () => {
  let root: string | null = null
  let repo = ''
  let worktree = ''
  let task: Task
  let link: PullRequestLink
  let ask: ReturnType<typeof vi.fn<(task: Task, prompt: string) => Promise<{ text: string; model: string | null }>>>

  const status = (headSha: string): PullRequestStatus => ({
    state: 'open',
    draft: false,
    title: 'Guide',
    headSha,
    base: 'main',
    mergeable: 'unknown',
    checks: [],
    reviews: [],
    comments: [],
    mergedAt: null,
    updatedAt: 0
  })

  const makeRepo = (withChange: boolean) => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-review-guide-')))
    repo = path.join(root, 'repo')
    worktree = path.join(root, 'wt')
    git(root, 'init', '-q', '-b', 'main', repo)
    git(repo, 'config', 'user.name', 'T')
    git(repo, 'config', 'user.email', 't@example.com')
    writeFileSync(path.join(repo, 'base.txt'), 'base\n')
    git(repo, 'add', '--', 'base.txt')
    git(repo, 'commit', '-q', '-m', 'base')
    const base = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature/guide', worktree)
    git(worktree, 'config', 'user.name', 'T')
    git(worktree, 'config', 'user.email', 't@example.com')
    if (withChange) {
      writeFileSync(path.join(worktree, 'work.txt'), 'first\n')
      git(worktree, 'add', '--', 'work.txt')
      git(worktree, 'commit', '-q', '-m', 'work')
    }
    const headSha = git(worktree, 'rev-parse', 'HEAD')
    task = Task.parse({
      id: 'task-1',
      title: 'Guide task',
      details: '',
      status: 'review',
      repos: [{ path: repo, worktreePath: worktree, branch: 'feature/guide', startRef: null, start: { ref: 'main', commit: base, note: null, at: 0 } }],
      dependsOn: [],
      agent: 'claude',
      createdAt: 0,
      updatedAt: 0
    })
    link = {
      taskId: task.id,
      repoPath: repo,
      repo: { host: 'github', owner: 'o', name: 'r' },
      number: 1,
      url: 'https://github.com/o/r/pull/1',
      headBranch: 'feature/guide',
      base: 'main',
      status: status(headSha),
      problem: null,
      fetchedAt: 1,
      refreshing: false
    }
  }

  const service = () => new PullRequestReviewGuideService({
    tasks: { get: (id) => { if (id !== task.id) throw new Error('missing task'); return task } },
    link: () => link,
    refresh: async () => link,
    ask,
    now: () => 1000
  })

  const waitForGuide = async (guides: ReturnType<typeof service>, headSha: string) => {
    await vi.waitFor(() => {
      expect(guides.get(task.id, repo).guide?.headSha).toBe(headSha)
    }, { timeout: 3000 })
    return guides.get(task.id, repo)
  }

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = null
  })

  it('caches by head, never treats an old guide as current, and regenerates for a new head', async () => {
    makeRepo(true)
    ask = vi.fn(async () => ({
      text: answer({ excerpts: [{ path: 'work.txt', side: 'new', start: 1, end: 1, caption: 'The new file' }] }),
      model: 'small'
    }))
    const guides = service()
    const firstHead = link.status?.headSha
    if (!firstHead) throw new Error('test repo has no head')
    const first = await guides.generate(task.id, repo)
    expect(first).toMatchObject({ started: true, currentHeadSha: firstHead })
    const ready = await waitForGuide(guides, firstHead)
    expect(ready.guide?.headSha).toBe(firstHead)
    expect(ask).toHaveBeenCalledTimes(1)

    // Same head is the cache: no second model call.
    const cached = await guides.generate(task.id, repo)
    expect(cached.started).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)

    // A push moves the head. The old guide stays readable, but is explicitly not current.
    writeFileSync(path.join(worktree, 'second.txt'), 'second\n')
    git(worktree, 'add', '--', 'second.txt')
    git(worktree, 'commit', '-q', '-m', 'second')
    const secondHead = git(worktree, 'rev-parse', 'HEAD')
    link = { ...link, status: status(secondHead) }
    ask.mockImplementation(async () => ({
      text: answer({ excerpts: [{ path: 'second.txt', side: 'new', start: 1, end: 1, caption: 'The second change' }] }),
      model: 'small'
    }))
    const stale = guides.get(task.id, repo)
    expect(stale.currentHeadSha).toBe(secondHead)
    expect(stale.guide?.headSha).not.toBe(secondHead)

    const next = await guides.generate(task.id, repo)
    expect(next.started).toBe(true)
    const refreshed = await waitForGuide(guides, secondHead)
    expect(refreshed.guide?.headSha).toBe(secondHead)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(ask.mock.calls[1]?.[1]).toContain('second.txt')
  })

  it('keeps a failed run and never invents a guide when the model is unavailable', async () => {
    makeRepo(true)
    ask = vi.fn(async () => { throw new Rejection('quick-unsupported', '没有可用的小模型') })
    const guides = service()
    const started = await guides.generate(task.id, repo)
    expect(started).toMatchObject({ started: true, guide: null, run: { state: 'running' } })
    await vi.waitFor(() => {
      expect(guides.get(task.id, repo).run?.state).toBe('failed')
    }, { timeout: 3000 })
    const failed = guides.get(task.id, repo)
    expect(failed.guide).toBeNull()
    expect(failed.run?.detail).toContain('没有可用的小模型')
  })

  it('records a refusal when the head has no diff to tour', async () => {
    makeRepo(false)
    ask = vi.fn(async () => ({ text: answer(), model: 'small' }))
    const guides = service()
    await guides.generate(task.id, repo)
    await vi.waitFor(() => {
      expect(guides.get(task.id, repo).run?.state).toBe('failed')
    }, { timeout: 3000 })
    expect(guides.get(task.id, repo).run?.detail).toContain('没有可导览的改动')
    expect(ask).not.toHaveBeenCalled()
  })
})
