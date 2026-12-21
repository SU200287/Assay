import { realpath } from 'node:fs/promises'
import path from 'node:path'
import type { ChangedFile, Commit, FileDiff } from '@antumi/protocol'
import { execFileAsync } from './hidden-exec'


const MAX_COMMITS = 50
const MAX_DIFF_CHARS = 256 * 1024
// Large enough for a big diff to be cut on our terms rather than failing inside execFile.
const MAX_BUFFER = 16 * 1024 * 1024

// Resolve the parent, since deleted files and tracked symlinks still name entries in git.
async function canonicalFilePath(file: string): Promise<string> {
  let parent = path.dirname(file)
  while (true) {
    const canonical = await realpath(parent).catch(() => null)
    if (canonical) return path.join(canonical, path.relative(parent, file))
    const next = path.dirname(parent)
    if (next === parent) return file
    parent = next
  }
}

export async function changedFileAt(root: string, files: readonly ChangedFile[], file: string): Promise<ChangedFile | undefined> {
  if (!path.isAbsolute(file)) return files.find((each) => each.path === file)
  const [canonicalRoot, canonicalFile] = await Promise.all([realpath(root), canonicalFilePath(file)])
  const relative = path.relative(canonicalRoot, canonicalFile).split(path.sep).join('/')
  return files.find((each) => each.path === relative)
}

// Reads past this many wait their turn: hundreds of git at once slow every one of them down.
const MAX_READS = 8
let reading = 0
const waiting: Array<() => void> = []

async function readSlot<T>(run: () => Promise<T>): Promise<T> {
  if (reading < MAX_READS) reading++
  else await new Promise<void>((resolve) => waiting.push(resolve))
  try {
    return await run()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else reading--
  }
}

// --no-optional-locks keeps every read off index.lock, which the agent's own git would trip on.
export async function git(dir: string, args: readonly string[]): Promise<string> {
  const { stdout } = await readSlot(() => execFileAsync('git', ['--no-optional-locks', '-C', dir, ...args], { maxBuffer: MAX_BUFFER }))
  return stdout
}

export async function gitOrNull(dir: string, args: readonly string[]): Promise<string | null> {
  try {
    return (await git(dir, args)).trim() || null
  } catch {
    return null
  }
}

// One `git diff --raw --numstat -z -M` carries statuses then counts, halving full-tree git scans.
function parseDiffSummary(output: string): ChangedFile[] {
  const tokens = output.split('\0')
  const files: Array<Pick<ChangedFile, 'kind' | 'path' | 'oldPath'>> = []
  const counts = new Map<string, Pick<ChangedFile, 'additions' | 'deletions'>>()
  let i = 0
  while (i < tokens.length - 1 && (tokens[i] ?? '').startsWith(':')) {
    const token = tokens[i] ?? ''
    const status = token.slice(token.lastIndexOf(' ') + 1)
    if (status.startsWith('R') || status.startsWith('C')) {
      const renamed = status.startsWith('R')
      files.push({ kind: renamed ? 'renamed' : 'added', oldPath: renamed ? (tokens[i + 1] ?? '') : null, path: tokens[i + 2] ?? '' })
      i += 3
    } else {
      const kind = status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified'
      files.push({ kind, oldPath: null, path: tokens[i + 1] ?? '' })
      i += 2
    }
  }
  // `--numstat -z` puts a rename's two paths in their own fields after an empty one; "-" marks binary.
  for (; i < tokens.length - 1; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(tokens[i] ?? '')
    if (!match) continue
    let file = match[3] ?? ''
    if (file === '') {
      file = tokens[i + 2] ?? ''
      i += 2
    }
    const count = (value: string | undefined) => (value === undefined || value === '-' ? null : Number(value))
    counts.set(file, { additions: count(match[1]), deletions: count(match[2]) })
  }
  return files.map((file) => ({ ...file, ...(counts.get(file.path) ?? { additions: null, deletions: null }) }))
}

// 工作区每一行的暂存状态：X 位是暂存区相对 HEAD 的改动，Y 位是工作区相对暂存区的改动。
// 传 --untracked-files=no 避免与 ls-files 重复扫描；未跟踪文件由调用方统一记为未暂存。
function parseStatus(output: string): Map<string, { staged: boolean; unstaged: boolean }> {
  const states = new Map<string, { staged: boolean; unstaged: boolean }>()
  const tokens = output.split('\0')
  for (let index = 0; index < tokens.length; index++) {
    const entry = tokens[index]
    if (!entry) continue
    const x = entry[0] ?? ' '
    const y = entry[1] ?? ' '
    const file = entry.slice(3)
    // -z 下重命名/复制的原路径紧跟在后；记录里的路径已经是新路径，与 diff 结果一致。
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') index += 1
    if (x === '?') {
      states.set(file, { staged: false, unstaged: true })
      continue
    }
    if (x === '!' || (!x.trim() && !y.trim())) continue
    states.set(file, { staged: x !== ' ', unstaged: y !== ' ' })
  }
  return states
}

// Everything in the working tree that differs from `base`, committed or not, plus untracked files.
// With no base (a repo without commits yet) staged additions and untracked files count.
export async function changedFiles(root: string, base: string | null): Promise<ChangedFile[]> {
  const [summary, untracked, status] = await Promise.all([
    git(root, base ? ['diff', '--raw', '--numstat', '-z', '-M', base] : ['diff', '--cached', '--raw', '--numstat', '-z', '-M']),
    git(root, ['ls-files', '--others', '--exclude-standard', '-z']),
    git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no']).catch(() => '')
  ])
  const states = parseStatus(status)
  const stagedOf = (file: string) => states.get(file) ?? { staged: false, unstaged: false }
  const tracked = parseDiffSummary(summary).map((file) => ({ ...file, ...stagedOf(file.path) }))
  const added = untracked.split('\0').filter(Boolean)
    .map((file) => ({ kind: 'untracked' as const, path: file, oldPath: null, additions: null, deletions: null, staged: false, unstaged: true }))
  return [...tracked, ...added].sort((a, b) => a.path.localeCompare(b.path))
}

// 两个提交之间改动的文件；回合里 Agent 自己提交的改动不在工作区快照里，需要单独按提交区间补齐。
export async function changedFilesInRange(root: string, from: string, to: string): Promise<ChangedFile[]> {
  const summary = await git(root, ['diff', '--raw', '--numstat', '-z', '-M', from, to])
  return parseDiffSummary(summary).sort((a, b) => a.path.localeCompare(b.path))
}

export async function commitsSince(root: string, base: string): Promise<Commit[]> {
  const log = await git(root, ['log', `--max-count=${MAX_COMMITS}`, '--format=%h%x00%s', `${base}..HEAD`])
  return log.split('\n').filter(Boolean).map((line) => {
    const [sha = '', subject = ''] = line.split('\0')
    return { sha, subject }
  })
}

// `file` must come from `changedFiles` for the same root and base, which keeps its path inside the tree.
export async function diffOf(root: string, base: string | null, file: ChangedFile): Promise<FileDiff> {
  let diff: string
  if (file.kind === 'untracked' || !base) {
    // --no-index exits 1 whenever the files differ, which for a new file is always.
    diff = await git(root, ['diff', '--no-index', '--', '/dev/null', file.path]).catch((error: unknown) => {
      if (error instanceof Error && 'stdout' in error && typeof error.stdout === 'string' && error.stdout) return error.stdout
      throw error
    })
  } else {
    diff = await git(root, ['diff', '-M', base, '--', ...(file.oldPath ? [file.oldPath] : []), file.path])
  }
  return diff.length > MAX_DIFF_CHARS ? { diff: diff.slice(0, MAX_DIFF_CHARS), truncated: true } : { diff, truncated: false }
}
