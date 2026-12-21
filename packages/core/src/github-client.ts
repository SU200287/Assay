import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { LinkPreviewGithub, PullRequestCheck, PullRequestComment, PullRequestMergeMethod, PullRequestRepo, PullRequestReview, PullRequestReviewCapabilities, PullRequestReviewFile, PullRequestReviewThread, PullRequestReviewThreadComment } from '@antumi/protocol'
import { planLaunch } from '@antumi/protocol/node'
import { HostError, isoTime as at, pullRequestProblem, readTail, type HostPull, type HostReviewFiles, type HostReviewSubmission, type HostReviewThreads, type PullRequestHost } from './pull-request-host'
import { actionsRun } from './pull-request-handoff'
import { capReviewFiles, MAX_REVIEW_LINES, reviewHunksFromPatch } from './pull-request-review-files'
import type { SourceService } from './source-service'

const execFileAsync = promisify(execFile)
const API = 'https://api.github.com'
const GRAPHQL = 'https://api.github.com/graphql'
const TIMEOUT_MS = 15_000
// A credential is looked up again this long on, or at once after it stops working.
const CREDENTIAL_MS = 5 * 60_000
// Below this many calls left in the hour, reads stop until the window resets, so that a poll
// never spends what the user's own gh and editor need; GitHub says when it resets.
const RATE_LIMIT_FLOOR = 50
// Which account a repo goes by, and its default branch, are asked again this long on.
const CHOICE_MS = 60 * 60_000
const PAGE = 100
// What of a failed job's log goes to the agent: its end, where the failure is.
const LOG_LINES = 150
const MAX_LOG_BYTES = 256 * 1024
// The review view reads at most this many files' patches in one RPC.
const REVIEW_FILE_PAGES = 3

const REVIEW_THREADS_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      reviewThreads(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          id
          isResolved
          comments(first: 100) {
            pageInfo { hasNextPage }
            nodes { databaseId body path line originalLine diffSide url createdAt author { login } }
          }
        }
      }
    }
  }
}`
// Refuses a thread id that belongs to another pull request before a reply or resolution touches it.
const THREAD_PULL_QUERY = `
query($threadId: ID!) {
  node(id: $threadId) {
    ... on PullRequestReviewThread { pullRequest { number repository { nameWithOwner } } }
  }
}`
const REPLY_TO_THREAD_MUTATION = `
mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment { id }
  }
}`
const SET_THREAD_RESOLUTION_MUTATION = `
mutation($threadId: ID!, $resolved: Boolean!) {
  resolveReviewThread(input: { threadId: $threadId }) @include(if: $resolved) { thread { isResolved } }
  unresolveReviewThread(input: { threadId: $threadId }) @include(if: $resolved) { thread { isResolved } }
}`

// Kept under their GitHub names for the callers that have them.
export { HostError as GitHubError, pullRequestProblem }
export type GitHubPull = HostPull

// An account the GitHub CLI is signed in to; login is null when gh is too old to say.
export type GhAccount = { login: string | null; token: string }
type Credential = { source: 'gh' | 'github-plugin'; instance: string | null; login: string | null; token: string }
type Dependencies = { ghAccounts?: (signal: AbortSignal) => Promise<GhAccount[]>; fetch?: typeof fetch; now?: () => number }
type Method = 'GET' | 'POST' | 'PUT'

// The official GitHub source plugin stores a token credential in this form.
const TokenCredential = z.object({ kind: z.literal('token'), payload: z.object({ token: z.string().min(1).max(16_384).regex(/^[^\s\x00-\x1f\x7f]+$/) }) })
const Token = TokenCredential.shape.payload.shape.token
const GhStatus = z.object({ hosts: z.record(z.string(), z.array(z.object({ login: z.string().min(1).max(100), active: z.boolean().optional(), state: z.string().optional() }))) })
const Repository = z.object({ default_branch: z.string().min(1), permissions: z.object({ push: z.boolean() }).partial().optional() })
const Pull = z.object({
  number: z.number().int().positive(),
  html_url: z.string(),
  state: z.enum(['open', 'closed']),
  draft: z.boolean().optional(),
  title: z.string(),
  head: z.object({ sha: z.string(), ref: z.string(), repo: z.object({ owner: z.object({ login: z.string() }) }).nullable() }),
  base: z.object({ ref: z.string() }),
  mergeable: z.boolean().nullable().optional(),
  merged_at: z.string().nullable(),
  updated_at: z.string()
})
// What a link preview reads of a pull request or issue, beside the Pull fields above.
const LinkPull = Pull.extend({
  comments: z.number().int().nonnegative().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional()
})
const LinkIssue = z.object({
  title: z.string(),
  state: z.enum(['open', 'closed']),
  comments: z.number().int().nonnegative().optional()
})
const CheckRuns = z.object({
  check_runs: z.array(z.object({
    id: z.number(),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable(),
    html_url: z.string().nullable(),
    completed_at: z.string().nullable()
  }))
})
const CombinedStatus = z.object({
  statuses: z.array(z.object({ id: z.number(), context: z.string(), state: z.string(), target_url: z.string().nullable(), updated_at: z.string() }))
})
const Review = z.object({ id: z.number(), user: z.object({ login: z.string() }).nullable(), state: z.string(), body: z.string().nullable(), submitted_at: z.string().nullable(), author_association: z.string().max(50).optional().catch(undefined) })
const ReviewComment = z.object({ id: z.number(), user: z.object({ login: z.string() }).nullable(), path: z.string(), line: z.number().nullable().optional(), body: z.string(), html_url: z.string(), created_at: z.string(), pull_request_review_id: z.number().nullable().optional().catch(undefined) })
const IssueComment = z.object({ id: z.number(), user: z.object({ login: z.string() }).nullable(), body: z.string().nullable(), html_url: z.string(), created_at: z.string() })
const PullFile = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  status: z.string().optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  patch: z.string().optional()
})
// The review view reads threads through GraphQL: REST has no resolution state and no thread id
// that reply and resolve take. Only the fields the dock draws are selected.
const GraphQlAuthor = z.object({ login: z.string() }).nullable()
const GraphQlThreadComment = z.object({
  databaseId: z.number().nullable().optional(),
  body: z.string(),
  path: z.string().nullable().optional(),
  line: z.number().nullable().optional(),
  originalLine: z.number().nullable().optional(),
  diffSide: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  createdAt: z.string(),
  author: GraphQlAuthor
})
const GraphQlReviewThread = z.object({
  id: z.string(),
  isResolved: z.boolean(),
  comments: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean() }),
    nodes: z.array(GraphQlThreadComment)
  })
})
const GraphQlThreads = z.object({
  repository: z.object({
    pullRequest: z.object({
      headRefOid: z.string(),
      reviewThreads: z.object({
        pageInfo: z.object({ hasNextPage: z.boolean() }),
        nodes: z.array(GraphQlReviewThread)
      })
    }).nullable()
  }).nullable()
})
// GitHub's error body: a summary (Validation Failed), and for a 422 what failed, one by one.
const Failure = z.object({ message: z.string().optional(), errors: z.array(z.object({ message: z.string().optional() }).catch({})).optional().catch(undefined) })
const GraphQlAnswer = z.object({
  data: z.unknown().optional(),
  errors: z.array(z.object({ message: z.string().optional() })).optional()
})

export function failureDetail(text: string): string {
  try {
    const failure = Failure.parse(JSON.parse(text))
    return [failure.message, ...(failure.errors ?? []).map((entry) => entry.message)].filter((part) => part?.trim()).join('：')
  } catch {
    return ''
  }
}

export function pullOf(data: z.infer<typeof Pull>): HostPull {
  return {
    number: data.number,
    url: data.html_url,
    state: data.merged_at ? 'merged' : data.state,
    draft: data.draft ?? false,
    title: data.title,
    headSha: data.head.sha,
    headRef: data.head.ref,
    headOwner: data.head.repo?.owner.login ?? null,
    base: data.base.ref,
    mergeable: data.mergeable === true ? 'mergeable' : data.mergeable === false ? 'conflicting' : 'unknown',
    mergedAt: at(data.merged_at),
    updatedAt: at(data.updated_at) ?? 0
  }
}

function checkState(status: string, conclusion: string | null): PullRequestCheck['state'] {
  if (status !== 'completed') return status === 'queued' || status === 'pending' || status === 'waiting' || status === 'requested' ? 'queued' : 'running'
  switch (conclusion) {
    case 'success': return 'success'
    case 'skipped': return 'skipped'
    case 'neutral': return 'neutral'
    default: return 'failure'
  }
}

function statusState(state: string): PullRequestCheck['state'] {
  switch (state) {
    case 'success': return 'success'
    case 'pending': return 'running'
    default: return 'failure'
  }
}

async function ghRun(args: string[], signal: AbortSignal): Promise<string | null> {
  try {
    const env = { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' }
    const launch = planLaunch('gh', args, process.cwd(), env)
    const pending = execFileAsync(launch.file, launch.args, {
      env: launch.env, encoding: 'utf8', windowsHide: true, timeout: 5_000, maxBuffer: 64 * 1024, signal
    })
    // Read-only probes have no input. Some Windows launchers wait for EOF before exiting.
    pending.child.stdin?.end()
    const { stdout } = await pending
    return stdout.trim() || null
  } catch {
    return null
  }
}

// Every account gh is signed in to on github.com, the active one first, each with its token: a
// person often has a work and a personal one, and a repo may take only one of them. A gh too old
// to list them gives the active account's token alone.
export async function ghAccounts(signal: AbortSignal): Promise<GhAccount[]> {
  const status = GhStatus.safeParse(JSON.parse(await ghRun(['auth', 'status', '--hostname', 'github.com', '--json', 'hosts'], signal) ?? 'null'))
  const logins = status.success
    ? (status.data.hosts['github.com'] ?? []).filter((entry) => !entry.state || entry.state === 'success').sort((a, b) => Number(b.active ?? false) - Number(a.active ?? false)).map((entry) => entry.login)
    : []
  if (logins.length === 0) {
    const token = Token.safeParse(await ghRun(['auth', 'token', '--hostname', 'github.com'], signal))
    return token.success ? [{ login: null, token: token.data }] : []
  }
  const accounts = await Promise.all(logins.map(async (login) => {
    const token = Token.safeParse(await ghRun(['auth', 'token', '--hostname', 'github.com', '--user', login], signal))
    return token.success ? { login, token: token.data } : null
  }))
  return accounts.filter((account) => account !== null)
}

// GitHub's REST API with the credentials this machine has: every account the GitHub CLI is signed
// in to, then the ones the GitHub source plugin signed in with. Each repo goes by the first that
// may push to it, the one named like its owner tried first, else the first that can read it; so
// a personal repo is never written to as a work account that can only read it. Every request is
// pinned to api.github.com, follows no redirect, and gives up after TIMEOUT_MS; tokens never leave
// this class.
export class GitHubClient implements PullRequestHost {
  private readonly readGhAccounts: NonNullable<Dependencies['ghAccounts']>
  private readonly fetch: typeof fetch
  private readonly now: () => number
  private credentials: { list: Credential[]; at: number } | null = null
  private resolving: Promise<Credential[]> | null = null
  private readonly chosen = new Map<string, { credential: Credential; defaultBranch: string; at: number }>()
  private readonly choosing = new Map<string, Promise<{ credential: Credential; defaultBranch: string }>>()
  private readonly limitedUntil = new Map<string, number>()

  constructor(private readonly sources: Pick<SourceService, 'credentialsFor'>, dependencies: Dependencies = {}) {
    this.readGhAccounts = dependencies.ghAccounts ?? ghAccounts
    this.fetch = dependencies.fetch ?? fetch
    this.now = dependencies.now ?? Date.now
  }

  // Whether any credential is at hand, without asking GitHub; the `auth` blocker.
  async available(): Promise<boolean> {
    return (await this.resolve()).length > 0
  }

  // The account a repo goes by, once chosen; null before.
  accountFor(repo: PullRequestRepo): string | null {
    return this.chosen.get(repoKey(repo))?.credential.login ?? null
  }

  async defaultBranch(repo: PullRequestRepo): Promise<string> {
    return (await this.choose(repo)).defaultBranch
  }

  // The card shown when a GitHub link is hovered in chat or a terminal. Pull requests carry their
  // checks and diff size; a failed check lookup still leaves the title and state.
  async linkPreview(owner: string, name: string, kind: 'pull' | 'issue', number: number): Promise<{ title: string; github: LinkPreviewGithub }> {
    const repo: PullRequestRepo = { host: 'github', owner, name }
    const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
    if (kind === 'issue') {
      const issue = LinkIssue.parse(await this.call(repo, 'GET', `${path}/issues/${number}`))
      return {
        title: issue.title,
        github: { kind: 'issue', number, state: issue.state, ...(issue.comments !== undefined ? { comments: issue.comments } : {}) }
      }
    }
    const pull = LinkPull.parse(await this.call(repo, 'GET', `${path}/pulls/${number}`))
    let checks: LinkPreviewGithub['checks'] = 'none'
    try {
      const list = await this.checks(repo, { headSha: pull.head.sha })
      if (list.length > 0) checks = list.some((check) => check.state === 'failure') ? 'failing' : list.some((check) => check.state === 'queued' || check.state === 'running') ? 'pending' : 'passing'
    } catch {
      checks = undefined
    }
    return {
      title: pull.title,
      github: {
        kind: 'pull', number, state: pull.merged_at ? 'merged' : pull.state, draft: pull.draft ?? false,
        ...(checks ? { checks } : {}),
        additions: pull.additions ?? null, deletions: pull.deletions ?? null,
        ...(pull.comments !== undefined ? { comments: pull.comments } : {})
      }
    }
  }

  async pull(repo: PullRequestRepo, number: number): Promise<HostPull> {
    return pullOf(Pull.parse(await this.call(repo, 'GET', `/repos/${repo.owner}/${repo.name}/pulls/${number}`)))
  }

  // Every pull request whose head is the branch in this repo (not a fork's), open or not, newest first.
  async pullsByHead(repo: PullRequestRepo, branch: string): Promise<HostPull[]> {
    const query = new URLSearchParams({ head: `${repo.owner}:${branch}`, state: 'all', sort: 'updated', direction: 'desc', per_page: '10' })
    return z.array(Pull).parse(await this.call(repo, 'GET', `/repos/${repo.owner}/${repo.name}/pulls?${query}`)).map(pullOf)
  }

  async createPull(repo: PullRequestRepo, fields: { title: string; body: string; head: string; base: string; draft: boolean }): Promise<HostPull> {
    return pullOf(Pull.parse(await this.call(repo, 'POST', `/repos/${repo.owner}/${repo.name}/pulls`, fields)))
  }

  // Check runs and the older commit statuses on a commit, as one list.
  async checks(repo: PullRequestRepo, pull: string | Pick<HostPull, 'headSha'>): Promise<PullRequestCheck[]> {
    const sha = typeof pull === 'string' ? pull : pull.headSha
    const path = `/repos/${repo.owner}/${repo.name}/commits/${sha}`
    const [runs, statuses] = await Promise.all([
      this.call(repo, 'GET', `${path}/check-runs?per_page=${PAGE}`).then((data) => CheckRuns.parse(data).check_runs),
      this.call(repo, 'GET', `${path}/status?per_page=${PAGE}`).then((data) => CombinedStatus.parse(data).statuses)
    ])
    return [
      ...runs.map((run) => ({ id: `run:${run.id}`, name: run.name, state: checkState(run.status, run.conclusion), url: run.html_url, completedAt: at(run.completed_at), ...(run.status === 'completed' && run.conclusion ? { conclusion: run.conclusion.slice(0, 50) } : {}) })),
      ...statuses.map((status) => ({ id: `status:${status.id}`, name: status.context, state: statusState(status.state), url: status.target_url, completedAt: status.state === 'pending' ? null : at(status.updated_at) }))
    ]
  }

  async reviews(repo: PullRequestRepo, number: number): Promise<PullRequestReview[]> {
    const data = z.array(Review).parse(await this.call(repo, 'GET', `/repos/${repo.owner}/${repo.name}/pulls/${number}/reviews?per_page=${PAGE}`))
    return data.flatMap((review) => {
      const state = review.state === 'APPROVED' ? 'approved' : review.state === 'CHANGES_REQUESTED' ? 'changes_requested' : review.state === 'COMMENTED' ? 'commented' : null
      return state ? [{ id: `review:${review.id}`, author: review.user?.login ?? '', state, body: review.body ?? '', submittedAt: at(review.submitted_at) ?? 0, ...(review.author_association ? { association: review.author_association } : {}) }] : []
    })
  }

  // Comments on the diff, then on the conversation; whether a diff thread is resolved is not in
  // REST, so it stays unknown.
  async comments(repo: PullRequestRepo, number: number): Promise<PullRequestComment[]> {
    const base = `/repos/${repo.owner}/${repo.name}`
    const [onDiff, onIssue] = await Promise.all([
      this.call(repo, 'GET', `${base}/pulls/${number}/comments?per_page=${PAGE}`).then((data) => z.array(ReviewComment).parse(data)),
      this.call(repo, 'GET', `${base}/issues/${number}/comments?per_page=${PAGE}`).then((data) => z.array(IssueComment).parse(data))
    ])
    return [
      ...onDiff.map((comment) => ({ id: `diff:${comment.id}`, author: comment.user?.login ?? '', path: comment.path, line: comment.line ?? null, body: comment.body, url: comment.html_url, resolved: null, createdAt: at(comment.created_at) ?? 0,
        ...(comment.pull_request_review_id ? { reviewId: `review:${comment.pull_request_review_id}` } : {}) })),
      ...onIssue.map((comment) => ({ id: `issue:${comment.id}`, author: comment.user?.login ?? '', path: null, line: null, body: comment.body ?? '', url: comment.html_url, resolved: null, createdAt: at(comment.created_at) ?? 0 }))
    ]
  }

  reviewCapabilities(): PullRequestReviewCapabilities {
    // GraphQL gives threads, replies and resolution; REST submits the review with its comments.
    return { reply: true, resolve: true, inlineComment: true, submitReview: true, verdicts: ['comment', 'approve', 'request-changes'], rangeComment: false }
  }

  // The resolution state and thread ids REST does not carry. `headRefOid` is the head the threads
  // were read at, so a client can pin drafts to it.
  async reviewThreads(repo: PullRequestRepo, number: number): Promise<HostReviewThreads> {
    const data = GraphQlThreads.parse(await this.graphql(repo, REVIEW_THREADS_QUERY, { owner: repo.owner, name: repo.name, number }))
    const pull = data.repository?.pullRequest
    if (!pull) throw new HostError('not-found', 'GitHub 上没有这个 pull request，或凭据看不到它。')
    let truncated = pull.reviewThreads.pageInfo.hasNextPage
    const threads: PullRequestReviewThread[] = pull.reviewThreads.nodes.map((thread) => {
      if (thread.comments.pageInfo.hasNextPage) truncated = true
      const comments: PullRequestReviewThreadComment[] = thread.comments.nodes.map((comment, index) => ({
        id: comment.databaseId !== null && comment.databaseId !== undefined ? `diff:${comment.databaseId}` : `${thread.id}:${index}`,
        author: comment.author?.login ?? '',
        body: comment.body,
        url: comment.url ?? '',
        createdAt: at(comment.createdAt) ?? 0
      }))
      // A thread anchors on its first comment that sits on the diff; conversation-only threads
      // have no path and stay at the conversation level.
      const anchored = thread.comments.nodes.find((comment) => comment.path)
      const side = anchored?.diffSide === 'LEFT' ? 'old' : 'new'
      const line = anchored ? (side === 'old' ? anchored.originalLine ?? anchored.line : anchored.line ?? anchored.originalLine) : null
      return {
        id: thread.id,
        path: anchored?.path ?? null,
        line: line ?? null,
        side,
        resolved: thread.isResolved,
        canResolve: true,
        comments
      }
    })
    return { threads, ...(truncated ? { truncated } : {}) }
  }

  // Changed files with hunks, read from GitHub's own patch, so a draft can only anchor on a line
  // that exists in the diff.
  async reviewFiles(repo: PullRequestRepo, number: number): Promise<HostReviewFiles> {
    const files: PullRequestReviewFile[] = []
    let truncated = false
    const budget = { lines: MAX_REVIEW_LINES }
    for (let page = 1; page <= REVIEW_FILE_PAGES; page++) {
      const batch = z.array(PullFile).parse(await this.call(repo, 'GET', `/repos/${repo.owner}/${repo.name}/pulls/${number}/files?per_page=${PAGE}&page=${page}`))
      files.push(...batch.map((file) => ({
        path: file.filename,
        oldPath: file.previous_filename ?? null,
        additions: file.additions ?? 0,
        deletions: file.deletions ?? 0,
        hunks: reviewHunksFromPatch(file.patch, budget)
      })))
      if (batch.length < PAGE) break
      if (page === REVIEW_FILE_PAGES) truncated = true
    }
    const capped = capReviewFiles(files)
    return { files: capped.files, ...(truncated || capped.truncated ? { truncated: true } : {}) }
  }

  async replyToThread(repo: PullRequestRepo, number: number, threadId: string, body: string): Promise<void> {
    await this.requireThreadOfPull(repo, number, threadId)
    await this.graphql(repo, REPLY_TO_THREAD_MUTATION, { threadId, body })
  }

  async resolveThread(repo: PullRequestRepo, number: number, threadId: string, resolved: boolean): Promise<void> {
    await this.requireThreadOfPull(repo, number, threadId)
    await this.graphql(repo, SET_THREAD_RESOLUTION_MUTATION, { threadId, resolved })
  }

  // One review, one request: GitHub posts its inline comments together with the verdict. A moved
  // head makes GitHub refuse the commit_id, so nothing lands against another head.
  async submitReview(repo: PullRequestRepo, number: number, review: HostReviewSubmission): Promise<void> {
    const event = review.verdict === 'approve' ? 'APPROVE' : review.verdict === 'request-changes' ? 'REQUEST_CHANGES' : 'COMMENT'
    await this.call(repo, 'POST', `/repos/${repo.owner}/${repo.name}/pulls/${number}/reviews`, {
      commit_id: review.expectedHeadSha,
      event,
      body: review.body,
      ...(review.comments.length > 0
        ? { comments: review.comments.map((comment) => ({ path: comment.path, line: comment.line, side: comment.side === 'old' ? 'LEFT' : 'RIGHT', body: comment.body })) }
        : {})
    })
  }

  // A thread id from the client must name a thread of this very pull request; otherwise a stale or
  // mistaken id could touch someone else's conversation in a repo the token can reach.
  private async requireThreadOfPull(repo: PullRequestRepo, number: number, threadId: string): Promise<void> {
    const data = z.object({
      node: z.object({
        pullRequest: z.object({ number: z.number(), repository: z.object({ nameWithOwner: z.string() }) })
      }).nullable()
    }).parse(await this.graphql(repo, THREAD_PULL_QUERY, { threadId }))
    const pull = data.node?.pullRequest
    if (!pull || pull.number !== number || pull.repository.nameWithOwner.toLowerCase() !== `${repo.owner}/${repo.name}`.toLowerCase()) {
      throw new HostError('not-found', '这个评审线程已经不在这个 PR 上了，请刷新。')
    }
  }

  // The end of a GitHub Actions job's log, as plain lines, or null when there is none to read.
  // GitHub answers with a redirect to a signed, short-lived URL in its log storage: that one
  // redirect is followed by hand, only to that storage, and without the token.
  async jobLogTail(repo: PullRequestRepo, jobId: string, lines = LOG_LINES): Promise<string | null> {
    if (!/^\d{1,20}$/.test(jobId)) return null
    const { credential } = await this.choose(repo)
    const limited = this.limitedUntil.get(credential.token) ?? 0
    if (this.now() < limited) return null
    let response: Response
    try {
      response = await this.fetch(`${API}/repos/${repo.owner}/${repo.name}/actions/jobs/${jobId}/logs`, {
        method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${credential.token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'Assay' }
      })
    } catch {
      return null
    }
    this.noteRateLimit(credential, response)
    await response.body?.cancel()
    const location = logLocation(response)
    if (!location) return null
    try {
      const log = await this.fetch(location, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'Assay' } })
      if (!log.ok || !log.body) { await log.body?.cancel(); return null }
      return logTail(await readTail(log.body, MAX_LOG_BYTES), lines)
    } catch {
      return null
    }
  }

  // Restarts the failed jobs of each Actions run named by a failed check. A commit status or a
  // check from another app has no run core can restart, and is left for the user.
  async rerunChecks(repo: PullRequestRepo, _number: number, checks: readonly PullRequestCheck[]): Promise<number> {
    const runs = new Set<string>()
    for (const check of checks) {
      if (check.state !== 'failure') continue
      const run = actionsRun(check.url)
      if (run) runs.add(run)
    }
    if (runs.size === 0) return 0
    await Promise.all([...runs].map((run) =>
      this.call(repo, 'POST', `/repos/${repo.owner}/${repo.name}/actions/runs/${run}/rerun-failed-jobs`)))
    return runs.size
  }

  // Merges only while the head is still `sha`; GitHub refuses (409) when it moved.
  async merge(repo: PullRequestRepo, number: number, method: PullRequestMergeMethod, sha: string): Promise<void> {
    await this.call(repo, 'PUT', `/repos/${repo.owner}/${repo.name}/pulls/${number}/merge`, { merge_method: method, sha })
  }

  private async resolve(): Promise<Credential[]> {
    if (this.credentials && this.now() - this.credentials.at < CREDENTIAL_MS) return this.credentials.list
    this.resolving ??= this.resolveInner().finally(() => { this.resolving = null })
    return this.resolving
  }

  private async resolveInner(): Promise<Credential[]> {
    const accounts = await this.readGhAccounts(AbortSignal.timeout(TIMEOUT_MS)).catch(() => [])
    const list: Credential[] = [
      ...accounts.map(({ login, token }) => ({ source: 'gh' as const, instance: null, login, token })),
      ...this.sources.credentialsFor('github').flatMap(({ instance, credential }) => {
        const parsed = TokenCredential.safeParse(credential)
        return parsed.success ? [{ source: 'github-plugin' as const, instance, login: null, token: parsed.data.payload.token }] : []
      })
    ].filter((credential, index, all) => all.findIndex((other) => other.token === credential.token) === index)
    this.credentials = { list, at: this.now() }
    return list
  }

  private async choose(repo: PullRequestRepo): Promise<{ credential: Credential; defaultBranch: string }> {
    const key = repoKey(repo)
    const cached = this.chosen.get(key)
    if (cached && this.now() - cached.at < CHOICE_MS) return cached
    const running = this.choosing.get(key)
    if (running) return running
    const work = this.chooseInner(repo).finally(() => this.choosing.delete(key))
    this.choosing.set(key, work)
    return work
  }

  private async chooseInner(repo: PullRequestRepo): Promise<{ credential: Credential; defaultBranch: string }> {
    const list = await this.resolve()
    if (list.length === 0) throw new HostError('auth-failed', '这台电脑上没有 GitHub 凭据：登录 gh，或在 设置 → 集成 → GitHub 登录。')
    const owner = repo.owner.toLowerCase()
    const ordered = [...list].sort((a, b) => Number(b.login?.toLowerCase() === owner) - Number(a.login?.toLowerCase() === owner))
    let readable: { credential: Credential; defaultBranch: string } | null = null
    let failure: unknown = null
    for (const credential of ordered) {
      try {
        const data = Repository.parse(await this.json(credential, 'GET', `/repos/${repo.owner}/${repo.name}`))
        const found = { credential, defaultBranch: data.default_branch }
        if (data.permissions?.push) return this.keepChoice(repo, found)
        readable ??= found
      } catch (error) {
        // Out of calls is no answer about access: say so rather than settle for another account.
        if (error instanceof HostError && error.code === 'rate-limited') throw error
        failure ??= error
      }
    }
    if (readable) return this.keepChoice(repo, readable)
    throw failure ?? new HostError('not-found', 'GitHub 上没有这个仓库，或凭据看不到它。')
  }

  private keepChoice(repo: PullRequestRepo, found: { credential: Credential; defaultBranch: string }): { credential: Credential; defaultBranch: string } {
    this.chosen.set(repoKey(repo), { ...found, at: this.now() })
    return found
  }

  // A request about the repo, as the account it goes by. One that account is refused for drops
  // the choice, so the next call chooses again.
  private async call(repo: PullRequestRepo, method: Method, path: string, body?: unknown): Promise<unknown> {
    const { credential } = await this.choose(repo)
    try {
      return await this.json(credential, method, path, body)
    } catch (error) {
      if (error instanceof HostError && error.code === 'auth-failed') this.chosen.delete(repoKey(repo))
      throw error
    }
  }

  // GitHub's GraphQL API at the same host and with the same account as the REST calls. Errors may
  // come with HTTP 200, so the body's `errors` are checked before `data` is used.
  private async graphql(repo: PullRequestRepo, query: string, variables: Record<string, unknown>): Promise<unknown> {
    const { credential } = await this.choose(repo)
    const limited = this.limitedUntil.get(credential.token) ?? 0
    if (this.now() < limited) throw new HostError('rate-limited', `GitHub 的请求额度用完了，${new Date(limited).toLocaleTimeString()} 后恢复。`)
    let response: Response
    try {
      response = await this.fetch(GRAPHQL, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${credential.token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'Assay', 'content-type': 'application/json' },
        body: JSON.stringify({ query, variables })
      })
    } catch (error) {
      throw new HostError('request-failed', error instanceof Error ? error.message : String(error))
    }
    this.noteRateLimit(credential, response)
    const text = await response.text()
    if (!response.ok) throw this.failure(credential, response, failureDetail(text))
    let parsed: z.infer<typeof GraphQlAnswer>
    try {
      parsed = GraphQlAnswer.parse(text ? JSON.parse(text) : null)
    } catch {
      throw new HostError('request-failed', 'GitHub GraphQL 返回了无法解析的响应。')
    }
    const messages = (parsed.errors ?? []).flatMap((error) => (error.message?.trim() ? [error.message.trim()] : []))
    if (messages.length > 0) throw new HostError('request-failed', `GitHub GraphQL：${messages.join('；').slice(0, 500)}`)
    return parsed.data ?? null
  }

  private async json(credential: Credential, method: Method, path: string, body?: unknown): Promise<unknown> {
    const limited = this.limitedUntil.get(credential.token) ?? 0
    if (this.now() < limited) throw new HostError('rate-limited', `GitHub 的请求额度用完了，${new Date(limited).toLocaleTimeString()} 后恢复。`)
    let response: Response
    try {
      response = await this.fetch(`${API}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${credential.token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'Assay', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
    } catch (error) {
      throw new HostError('request-failed', error instanceof Error ? error.message : String(error))
    }
    this.noteRateLimit(credential, response)
    if (response.ok) {
      // 204 and some 201 answers (a rerun) carry no body.
      if (response.status === 204) return null
      const text = await response.text()
      return text ? JSON.parse(text) : null
    }
    const text = await response.text().catch(() => '')
    const detail = failureDetail(text)
    throw this.failure(credential, response, detail)
  }

  private limit(credential: Credential, until: number): void {
    this.limitedUntil.set(credential.token, Math.max(this.limitedUntil.get(credential.token) ?? 0, until))
  }

  private noteRateLimit(credential: Credential, response: Response): void {
    const remaining = Number(response.headers.get('x-ratelimit-remaining'))
    const reset = Number(response.headers.get('x-ratelimit-reset'))
    if (Number.isFinite(remaining) && response.headers.has('x-ratelimit-remaining') && remaining < RATE_LIMIT_FLOOR && reset > 0) this.limit(credential, reset * 1000)
  }

  private failure(credential: Credential, response: Response, detail: string): HostError {
    const { status } = response
    if (status === 401) {
      this.credentials = null
      return new HostError('auth-failed', detail || 'GitHub 不认这个凭据，请重新登录。')
    }
    if (status === 429 || (status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(detail)))) {
      const retry = Number(response.headers.get('retry-after'))
      if (retry > 0) this.limit(credential, this.now() + retry * 1000)
      return new HostError('rate-limited', detail || 'GitHub 的请求额度用完了，稍后再试。')
    }
    if (status === 403) return new HostError('forbidden', detail ? `GitHub 拒绝了：${detail}` : 'GitHub 拒绝了：这个凭据没有这个仓库 Pull requests 的权限。')
    if (status === 404) return new HostError('not-found', detail || 'GitHub 上没有这个仓库，或凭据看不到它。')
    return new HostError('request-failed', detail ? `GitHub 返回 ${status}：${detail}` : `GitHub 返回 ${status}。`)
  }
}

const repoKey = (repo: PullRequestRepo) => `${repo.owner}/${repo.name}`.toLowerCase()

// Where GitHub keeps Actions logs; a redirect anywhere else is not followed.
const LOG_HOSTS = ['.blob.core.windows.net', '.actions.githubusercontent.com']

function logLocation(response: Response): string | null {
  if (response.status !== 302 && response.status !== 301 && response.status !== 307) return null
  try {
    const url = new URL(response.headers.get('location') ?? '')
    return url.protocol === 'https:' && LOG_HOSTS.some((suffix) => url.hostname.endsWith(suffix)) ? url.href : null
  } catch {
    return null
  }
}

// The lines as a person reads them: no timestamps GitHub puts in front, no terminal colours. A
// job's log ends with cleanup after the step that failed; GitHub marks the failure `##[error]`,
// so the lines leading up to the last mark are kept, not the cleanup.
export function logTail(text: string, lines: number): string {
  const clean = text.split(/\r?\n/)
    .map((line) => line.replace(/^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''))
  const lastError = clean.findLastIndex((line) => line.startsWith('##[error]'))
  const upTo = lastError >= 0 ? clean.slice(0, lastError + 1) : clean
  while (upTo.length > 0 && upTo[upTo.length - 1]?.trim() === '') upTo.pop()
  return upTo.slice(-lines).join('\n')
}
