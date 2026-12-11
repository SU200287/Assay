import type { PullRequestReviewFile, PullRequestReviewHunk, PullRequestReviewLine } from '@antumi/protocol'

// A changed file's patch as the review view needs it: hunks with the line numbers a comment can be
// anchored on. GitHub and GitLab both send unified patches without the `diff --git` header here.

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
// One line is kept short enough for a dock row; the exact bytes stay in the Diff view.
const MAX_LINE_TEXT = 2000
const MAX_LINES_PER_HUNK = 2000
// The whole answer is bounded so a generated file or a huge PR cannot make the RPC unusable.
export const MAX_REVIEW_FILES = 100
export const MAX_REVIEW_LINES = 6000

function count(value: string | undefined): number {
  return value === undefined ? 1 : Number(value)
}

// Parses the hunks of one file's patch. Lines before the first `@@` (the `---`/`+++` header, a
// binary marker) carry no anchor and are skipped. `budget` is shared across files so the total
// answer stays bounded; once spent, no more lines are added.
export function reviewHunksFromPatch(patch: string | undefined, budget: { lines: number }): PullRequestReviewHunk[] {
  if (!patch || budget.lines <= 0) return []
  const hunks: PullRequestReviewHunk[] = []
  let current: PullRequestReviewHunk | null = null
  let oldLine = 0
  let newLine = 0
  for (const line of patch.split('\n')) {
    if (budget.lines <= 0) break
    const header = HUNK.exec(line)
    if (header) {
      oldLine = Number(header[1])
      newLine = Number(header[3])
      current = { header: line.slice(0, 500), oldStart: oldLine, newStart: newLine, lines: [] }
      hunks.push(current)
      continue
    }
    if (!current || current.lines.length >= MAX_LINES_PER_HUNK) continue
    // A missing newline marker and the `\ No newline at end of file` line have no side.
    if (line.startsWith('\\')) continue
    const prefix = line[0]
    let entry: PullRequestReviewLine | null = null
    if (prefix === '+') {
      entry = { kind: 'addition', oldLine: null, newLine, text: line.slice(1, MAX_LINE_TEXT + 1) }
      newLine++
    } else if (prefix === '-') {
      entry = { kind: 'deletion', oldLine, newLine: null, text: line.slice(1, MAX_LINE_TEXT + 1) }
      oldLine++
    } else if (prefix === ' ') {
      entry = { kind: 'context', oldLine, newLine, text: line.slice(1, MAX_LINE_TEXT + 1) }
      oldLine++
      newLine++
    }
    if (!entry) continue
    current.lines.push(entry)
    budget.lines--
  }
  // Counts in a hunk header can claim more lines than the host sent (a truncated patch); the
  // hunk still keeps only the lines actually present, so an anchor is always a real diff line.
  return hunks
}

// Caps what one read carries so even a generated file or a very large PR cannot make the review
// view load megabytes. The caller reports `truncated` to the client.
export function capReviewFiles(files: readonly PullRequestReviewFile[]): { files: PullRequestReviewFile[]; truncated: boolean } {
  const kept: PullRequestReviewFile[] = []
  let lines = 0
  let truncated = files.length > MAX_REVIEW_FILES
  for (const file of files) {
    if (kept.length >= MAX_REVIEW_FILES || lines >= MAX_REVIEW_LINES) {
      truncated = true
      break
    }
    const remaining = MAX_REVIEW_LINES - lines
    const hunks: PullRequestReviewHunk[] = []
    let keptLines = 0
    for (const hunk of file.hunks) {
      if (keptLines >= remaining) {
        truncated = true
        break
      }
      const room = Math.min(hunk.lines.length, remaining - keptLines)
      if (room < hunk.lines.length) truncated = true
      hunks.push(room === hunk.lines.length ? hunk : { ...hunk, lines: hunk.lines.slice(0, room) })
      keptLines += room
    }
    lines += keptLines
    kept.push({ ...file, hunks })
  }
  return { files: kept, truncated }
}
