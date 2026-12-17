import { z } from 'zod'
import { checkMove, type Task } from './task'

// A pull request for a task's branch in one of its repos (feature pull-requests). Core opens it on
// the host, remembers it, and keeps a copy of what the host says about it; a client never talks to
// the host itself. github.com, and GitLab (gitlab.com or an instance the user signed in to), which
// calls one a merge request.

export const PULL_REQUEST_HOSTS = ['github', 'gitlab'] as const
export const PullRequestHostKind = z.enum(PULL_REQUEST_HOSTS)
export type PullRequestHostKind = z.infer<typeof PullRequestHostKind>

// owner: the GitHub account, or GitLab's namespace, which nests (group/sub). origin: where a GitLab
// instance other than gitlab.com is (scheme, host, port and the path it is installed under), whose
// API is `<origin>/api/v4`; absent for github.com and gitlab.com. Rows from before GitLab parse as is.
export const PullRequestRepo = z.object({
  host: PullRequestHostKind,
  owner: z.string().min(1).max(500),
  name: z.string().min(1).max(255),
  origin: z.string().url().max(500).optional()
})
export type PullRequestRepo = z.infer<typeof PullRequestRepo>

// What a client reads beyond the protocol version, declared in system.hello (`reads`): core keeps
// links on a host a client does not name out of what it sends that client, as an older client's
// schema refuses them, and with them every link in the same answer.
export const PULL_REQUEST_GITLAB = 'pull-requests-gitlab'
export const CLIENT_READS = [PULL_REQUEST_GITLAB] as const

// What the host calls one, in the interface's words: GitLab's are merge requests.
export const pullRequestNoun = (host: PullRequestHostKind | undefined): 'PR' | 'MR' => (host === 'gitlab' ? 'MR' : 'PR')

// A check run or commit status on the head commit, in the terms both share.
export const PullRequestCheck = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(200),
  state: z.enum(['queued', 'running', 'success', 'failure', 'skipped', 'neutral']),
  url: z.string().max(2000).nullable(),
  completedAt: z.number().nullable(),
  // How a finished check ended as the host says it (cancelled, action_required, ...), where state
  // is too coarse to tell. Older cores leave it out.
  conclusion: z.string().max(50).optional()
})
export type PullRequestCheck = z.infer<typeof PullRequestCheck>

export const PullRequestReview = z.object({
  id: z.string().min(1).max(200),
  author: z.string().max(100),
  state: z.enum(['approved', 'changes_requested', 'commented']),
  body: z.string().max(20_000),
  submittedAt: z.number(),
  // The reviewer's standing in the repo as the host gives it (OWNER, MEMBER, COLLABORATOR, NONE, ...).
  // Older cores leave it out.
  association: z.string().max(50).optional()
})
export type PullRequestReview = z.infer<typeof PullRequestReview>

// A comment on the diff (path and line) or on the conversation (neither).
export const PullRequestComment = z.object({
  id: z.string().min(1).max(200),
  author: z.string().max(100),
  path: z.string().max(2000).nullable(),
  line: z.number().int().nullable(),
  body: z.string().max(20_000),
  url: z.string().max(2000),
  resolved: z.boolean().nullable(),
  createdAt: z.number(),
  // A comment on the diff made as part of a review, by that review's id. Older cores leave it out.
  reviewId: z.string().max(200).optional()
})
export type PullRequestComment = z.infer<typeof PullRequestComment>

// A review verdict as both hosts name it: a plain comment, an approval, or a request for changes.
// GitHub takes all three; a GitLab version that cannot ask for changes omits it from capabilities.
export const PullRequestReviewVerdict = z.enum(['comment', 'approve', 'request-changes'])
export type PullRequestReviewVerdict = z.infer<typeof PullRequestReviewVerdict>

// What the host and the account behind it let a client do in the review view. A false entry is a
// real unsupported case, so the interface never draws an action that cannot reach the host.
export const PullRequestReviewCapabilities = z.object({
  reply: z.boolean(),
  resolve: z.boolean(),
  inlineComment: z.boolean(),
  submitReview: z.boolean(),
  // The verdicts the host accepts, in display order.
  verdicts: z.array(PullRequestReviewVerdict).max(3),
  // Whether one comment may span several lines. Older cores leave it out.
  rangeComment: z.boolean().optional()
})
export type PullRequestReviewCapabilities = z.infer<typeof PullRequestReviewCapabilities>

// One comment in a review thread. Unlike PullRequestComment, it is always tied to its thread; the
// thread decides whether the host can resolve it.
export const PullRequestReviewThreadComment = z.object({
  id: z.string().min(1).max(500),
  author: z.string().max(100),
  body: z.string().max(20_000),
  url: z.string().max(2000),
  createdAt: z.number()
})
export type PullRequestReviewThreadComment = z.infer<typeof PullRequestReviewThreadComment>

// A diff thread (path and line, side old or new) or a conversation thread (neither). ids are the
// host's own thread id, which reply and resolve take; they are not comment ids.
export const PullRequestReviewThread = z.object({
  id: z.string().min(1).max(500),
  path: z.string().max(2000).nullable(),
  line: z.number().int().positive().nullable(),
  side: z.enum(['new', 'old']),
  // null when the host cannot say whether this thread is resolvable.
  resolved: z.boolean().nullable(),
  canResolve: z.boolean(),
  comments: z.array(PullRequestReviewThreadComment).max(200)
})
export type PullRequestReviewThread = z.infer<typeof PullRequestReviewThread>

export const PullRequestReviewThreads = z.object({
  // The head the threads were read at; drafts pinned to another head are shown as stale.
  headSha: z.string(),
  threads: z.array(PullRequestReviewThread).max(500),
  capabilities: PullRequestReviewCapabilities,
  // The host had more threads or comments than one read carries.
  truncated: z.boolean().optional()
})
export type PullRequestReviewThreads = z.infer<typeof PullRequestReviewThreads>

// A comment drafted in Antumi and sent with a review. It is not posted until the review is
// submitted, so the interface can keep it across a reload without pretending it exists on the host.
export const PullRequestReviewCommentDraft = z.object({
  path: z.string().trim().min(1).max(2000),
  // The path before a rename, for hosts that place comments against both diff sides.
  oldPath: z.string().trim().min(1).max(2000).optional(),
  line: z.number().int().positive(),
  side: z.enum(['new', 'old']),
  // A context line exists on both sides; GitLab places a comment on it with both counters.
  oldLine: z.number().int().positive().optional(),
  body: z.string().trim().min(1).max(65_536)
})
export type PullRequestReviewCommentDraft = z.infer<typeof PullRequestReviewCommentDraft>

export const PullRequestReviewLine = z.object({
  kind: z.enum(['context', 'addition', 'deletion']),
  // The side a line exists on: a deletion has only oldLine, an addition only newLine.
  oldLine: z.number().int().positive().nullable(),
  newLine: z.number().int().positive().nullable(),
  text: z.string().max(4000)
})
export type PullRequestReviewLine = z.infer<typeof PullRequestReviewLine>

export const PullRequestReviewHunk = z.object({
  header: z.string().max(500),
  oldStart: z.number().int().nonnegative(),
  newStart: z.number().int().nonnegative(),
  lines: z.array(PullRequestReviewLine).max(2000)
})
export type PullRequestReviewHunk = z.infer<typeof PullRequestReviewHunk>

// A changed file as the host describes it, with the hunks a client can anchor a comment on.
export const PullRequestReviewFile = z.object({
  path: z.string().min(1).max(2000),
  oldPath: z.string().max(2000).nullable(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  hunks: z.array(PullRequestReviewHunk).max(200)
})
export type PullRequestReviewFile = z.infer<typeof PullRequestReviewFile>

export const PullRequestReviewFiles = z.object({
  headSha: z.string(),
  files: z.array(PullRequestReviewFile).max(300),
  // More files or lines existed than one read carries.
  truncated: z.boolean().optional()
})
export type PullRequestReviewFiles = z.infer<typeof PullRequestReviewFiles>

export const PullRequestStatus = z.object({
  state: z.enum(['open', 'merged', 'closed']),
  draft: z.boolean(),
  title: z.string().max(500),
  headSha: z.string(),
  base: z.string(),
  // unknown while the host is still computing it, or when it did not say.
  mergeable: z.enum(['mergeable', 'conflicting', 'unknown']),
  checks: z.array(PullRequestCheck),
  reviews: z.array(PullRequestReview),
  comments: z.array(PullRequestComment),
  mergedAt: z.number().nullable(),
  updatedAt: z.number()
})
export type PullRequestStatus = z.infer<typeof PullRequestStatus>

export const PULL_REQUEST_FAILURES = ['auth-failed', 'forbidden', 'not-found', 'rate-limited', 'request-failed'] as const
export const PullRequestFailure = z.enum(PULL_REQUEST_FAILURES)
export type PullRequestFailure = z.infer<typeof PullRequestFailure>

export const PullRequestProblem = z.object({ code: PullRequestFailure, message: z.string() })
export type PullRequestProblem = z.infer<typeof PullRequestProblem>

export const PullRequestLink = z.object({
  taskId: z.string(),
  repoPath: z.string(),
  repo: PullRequestRepo,
  number: z.number().int().positive(),
  url: z.string().max(2000),
  headBranch: z.string(),
  base: z.string(),
  // What the host last said; null until first fetched.
  status: PullRequestStatus.nullable(),
  // The last fetch failed; `status` keeps what the one before it found.
  problem: PullRequestProblem.nullable(),
  fetchedAt: z.number().nullable(),
  refreshing: z.boolean()
})
export type PullRequestLink = z.infer<typeof PullRequestLink>

// Why a branch cannot have a pull request opened for it, the first that applies, in this order.
// not-github: origin is on no host Antumi can open one on (github.com, or a GitLab it has a
// credential for); the id is kept from when it was GitHub alone. auth: no credential for the host
// on this machine, which asking the host for the rest would need. existing-pr: one is open or
// merged for the branch already, given in `existing`. dirty: changes not committed, which the pull
// request would not carry. base-missing: the branch it started from is not on the remote, as a
// dependency's branch is not until pushed; `baseFallback` is the remote's default branch, offered
// instead.
export const PULL_REQUEST_BLOCKERS = ['not-github', 'detached-head', 'auth', 'head-is-default', 'existing-pr', 'dirty', 'no-commits', 'base-missing'] as const
export const PullRequestBlocker = z.enum(PULL_REQUEST_BLOCKERS)
export type PullRequestBlocker = z.infer<typeof PullRequestBlocker>

export const PullRequestEligibility = z.object({
  repoPath: z.string(),
  repo: PullRequestRepo.nullable(),
  headBranch: z.string().nullable(),
  // The base as the host names it (`main`, not `origin/main`), from where the task's branch started.
  base: z.string().nullable(),
  baseFallback: z.string().nullable(),
  // The branch has commits the remote lacks, or no upstream yet; creating pushes first.
  needsPush: z.boolean(),
  blocker: PullRequestBlocker.nullable(),
  existing: PullRequestLink.nullable(),
  // Whether the project's config asks for drafts (ProjectConfig.pullRequest.draft).
  draftDefault: z.boolean().optional()
})
export type PullRequestEligibility = z.infer<typeof PullRequestEligibility>

export const PullRequestDraft = z.object({ title: z.string(), body: z.string(), model: z.string().nullable() })
export type PullRequestDraft = z.infer<typeof PullRequestDraft>

// A generated tour of a pull request: stops in reading order, each grounded in the actual diff at
// one head. The code is read from the diff by core, never accepted from the model as evidence.
export const PullRequestReviewGuideAttentionKind = z.enum(['tradeoff', 'contract', 'product', 'risk', 'accessibility'])
export type PullRequestReviewGuideAttentionKind = z.infer<typeof PullRequestReviewGuideAttentionKind>

export const PullRequestReviewGuideAttention = z.object({
  kind: PullRequestReviewGuideAttentionKind,
  // Why this stop needs a maintainer's judgement, not just a reading.
  note: z.string().max(1000)
})
export type PullRequestReviewGuideAttention = z.infer<typeof PullRequestReviewGuideAttention>

// side is the diff side a range names: new lines for additions and context, old lines for deletions.
// code is attached by core from the diff, bounded by its own caps; a model never supplies evidence.
export const PullRequestReviewGuideExcerpt = z.object({
  path: z.string().min(1).max(2000),
  side: z.enum(['new', 'old']),
  start: z.number().int().positive(),
  end: z.number().int().positive(),
  caption: z.string().max(500),
  code: z.string().max(4000)
})
export type PullRequestReviewGuideExcerpt = z.infer<typeof PullRequestReviewGuideExcerpt>

export const PullRequestReviewGuideNote = z.object({
  path: z.string().min(1).max(2000),
  side: z.enum(['new', 'old']),
  line: z.number().int().positive(),
  title: z.string().max(200),
  body: z.string().max(2000)
})
export type PullRequestReviewGuideNote = z.infer<typeof PullRequestReviewGuideNote>

export const PullRequestReviewGuideFile = z.object({
  path: z.string().min(1).max(2000),
  note: z.string().max(500).optional()
})
export type PullRequestReviewGuideFile = z.infer<typeof PullRequestReviewGuideFile>

export const PullRequestReviewGuideStop = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(2000),
  attention: PullRequestReviewGuideAttention.nullable(),
  excerpts: z.array(PullRequestReviewGuideExcerpt).max(8),
  files: z.array(PullRequestReviewGuideFile).max(20),
  notes: z.array(PullRequestReviewGuideNote).max(12),
  questions: z.array(z.string().min(1).max(500)).max(8)
})
export type PullRequestReviewGuideStop = z.infer<typeof PullRequestReviewGuideStop>

export const PullRequestReviewGuide = z.object({
  headSha: z.string().min(1).max(100),
  generatedAt: z.number(),
  model: z.string().nullable(),
  stops: z.array(PullRequestReviewGuideStop).min(1).max(12)
})
export type PullRequestReviewGuide = z.infer<typeof PullRequestReviewGuide>

// A generation in flight or its failure, for the head it started from.
export const PullRequestReviewGuideRun = z.object({
  state: z.enum(['running', 'failed']),
  headSha: z.string().min(1).max(100),
  startedAt: z.number(),
  failedAt: z.number().nullable(),
  detail: z.string().max(4000).nullable()
})
export type PullRequestReviewGuideRun = z.infer<typeof PullRequestReviewGuideRun>

// guide may describe an earlier head; currentHeadSha says what the PR is at now, so a client can
// show the guide as before the latest push rather than pretend it is current.
export const PullRequestReviewGuideResult = z.object({
  guide: PullRequestReviewGuide.nullable(),
  run: PullRequestReviewGuideRun.nullable(),
  currentHeadSha: z.string().nullable()
})
export type PullRequestReviewGuideResult = z.infer<typeof PullRequestReviewGuideResult>

export const PullRequestReviewGuideStart = PullRequestReviewGuideResult.extend({ started: z.boolean() })
export type PullRequestReviewGuideStart = z.infer<typeof PullRequestReviewGuideStart>

export const PULL_REQUEST_MERGE_METHODS = ['squash', 'merge', 'rebase'] as const
export const PullRequestMergeMethod = z.enum(PULL_REQUEST_MERGE_METHODS)
export type PullRequestMergeMethod = z.infer<typeof PullRequestMergeMethod>

// The ways a host merges, the default first. GitLab squashes or not per merge; whether it rebases
// is the project's merge method, not the request's.
export function mergeMethodsFor(host: PullRequestHostKind): readonly PullRequestMergeMethod[] {
  return host === 'gitlab' ? ['squash', 'merge'] : PULL_REQUEST_MERGE_METHODS
}

// What of a pull request is handed to the task's agent: failed checks, or review comments.
export const PullRequestHandoffKind = z.enum(['checks', 'reviews', 'conflicts'])
export type PullRequestHandoffKind = z.infer<typeof PullRequestHandoffKind>

// Antumi's MCP tools for the agent of a task: what its pull requests stand at, and opening one,
// which the user confirms in the chat first where the agent asks nothing for MCP tools.
export const PULL_REQUEST_TOOLS = {
  status: 'antumi_pull_request_status',
  create: 'antumi_pull_request_create'
} as const

// How an agent's request to open a pull request went: opened (or found already open), waiting on
// the user, or refused by them.
export const AgentPullRequestRun = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('created'), link: PullRequestLink }),
  z.object({ outcome: z.literal('awaiting') }),
  z.object({ outcome: z.literal('denied') })
])
export type AgentPullRequestRun = z.infer<typeof AgentPullRequestRun>

export type AcceptOnMergeBlocker = 'not-finished' | 'not-merged'

// A task whose work is merged on the host can be accepted on the strength of that: it is still the
// user's move (or, by their setting, core's on their behalf), never the host's. Every repo the task
// writes to must have a merged pull request; a reference project has none.
export function checkAcceptOnMerge(task: Pick<Task, 'status' | 'repos'>, links: readonly Pick<PullRequestLink, 'repoPath' | 'status'>[]): AcceptOnMergeBlocker | null {
  if (task.status === 'pending' || checkMove(task, 'done') !== null) return 'not-finished'
  const repos = task.repos.filter((repo) => !repo.reference)
  if (repos.length === 0) return 'not-merged'
  return repos.every((repo) => links.some((link) => link.repoPath === repo.path && link.status?.state === 'merged')) ? null : 'not-merged'
}
