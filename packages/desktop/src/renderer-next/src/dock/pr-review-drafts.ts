import { z } from 'zod'
import type { PullRequestReviewCommentDraft } from '@antumi/protocol'

// Review comments written in the dock but not sent yet. They live in local storage, one key per
// task, repo and PR, and carry the head they were written against so a later head is never
// mistaken for the one they anchor on. Nothing here is presented as posted to the host.

export const PendingReviewDraft = z.object({
  id: z.string().min(1).max(200),
  path: z.string().min(1).max(2000),
  oldPath: z.string().min(1).max(2000).optional(),
  line: z.number().int().positive(),
  side: z.enum(['new', 'old']),
  // A context line's old-side number, so GitLab can anchor it against both counters.
  oldLine: z.number().int().positive().optional(),
  body: z.string().min(1).max(65_536),
  // The PR head this line was chosen on; a draft on another head is shown as stale.
  headSha: z.string().max(100),
  createdAt: z.number()
})
export type PendingReviewDraft = z.infer<typeof PendingReviewDraft>

const DraftList = z.array(z.unknown())
const STORAGE_VERSION = 1

export function reviewDraftKey(taskId: string, repoPath: string, number: number): string {
  return `antumi:pr-review-drafts:v${STORAGE_VERSION}:${taskId}:${repoPath}:${number}`
}

// Reads what was stored, keeping only well-formed drafts and one per id. A corrupt or foreign
// value is treated as no drafts rather than shown as if the user had written them.
export function parseReviewDrafts(raw: string | null): PendingReviewDraft[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const list = DraftList.safeParse(parsed)
  if (!list.success) return []
  const seen = new Set<string>()
  const drafts: PendingReviewDraft[] = []
  for (const entry of list.data) {
    const draft = PendingReviewDraft.safeParse(entry)
    if (!draft.success || seen.has(draft.data.id)) continue
    seen.add(draft.data.id)
    drafts.push(draft.data)
  }
  return drafts
}

export function loadReviewDrafts(storage: Pick<Storage, 'getItem'>, key: string): PendingReviewDraft[] {
  try {
    return parseReviewDrafts(storage.getItem(key))
  } catch {
    return []
  }
}

// An empty list removes the key, so a cleared review leaves nothing behind.
export function saveReviewDrafts(storage: Pick<Storage, 'setItem' | 'removeItem'>, key: string, drafts: readonly PendingReviewDraft[]): void {
  try {
    if (drafts.length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(drafts))
  } catch {
    // Storage can be unavailable in a private window; drafts then last for this view only.
  }
}

// Whether any draft was written against another head. Submitting those would place comments on
// moved lines, so the review view asks the user to clear them instead of guessing.
export function draftsOnOtherHead<T extends Pick<PendingReviewDraft, 'headSha'>>(drafts: readonly T[], headSha: string): T[] {
  return drafts.filter((draft) => draft.headSha !== headSha)
}

// The draft payload the submit RPC takes: no local id, head or timestamp leaves the client.
export function reviewDraftPayload(drafts: readonly PendingReviewDraft[]): PullRequestReviewCommentDraft[] {
  return drafts.map((draft) => ({
    path: draft.path,
    ...(draft.oldPath ? { oldPath: draft.oldPath } : {}),
    line: draft.line,
    side: draft.side,
    ...(draft.oldLine ? { oldLine: draft.oldLine } : {}),
    body: draft.body
  }))
}
