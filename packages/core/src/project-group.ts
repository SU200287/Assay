import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  MAX_TASK_REPOS,
  PROJECT_GROUP_MAX_DEPTH,
  PROJECT_GROUP_MAX_REPOS,
  type ProjectGroupInfo,
  type ProjectGroupRepo,
  type ProjectGroupScanOptions
} from '@antumi/protocol'
import { ProjectGroupStore } from './project-group-store'
import { projectHead } from './workspace'

// Folders that never hold a project repository worth listing: VCS metadata, build output and
// caches. Dot folders below the root are skipped as well, so `.config`/`.idea` never becomes a
// member; a repository named like one of these would be hidden, which is the same rule Orca uses.
const VCS_DIRECTORIES = new Set(['.git', '.svn', '.hg', '.jj', '.sl', '.repo', 'CVS'])
const BUILD_DIRECTORIES = new Set([
  'node_modules',
  '.next',
  'dist',
  'build',
  'out',
  '.cache',
  '.turbo',
  '.parcel-cache',
  'vendor',
  '__pycache__',
  'target',
  'coverage',
  '.venv',
  'venv'
])

// A scan reads folders and `.git` markers only, so a short budget is plenty; a pathologically large
// tree stops here and reports that it did not finish instead of holding up chats and tasks.
const SCAN_BUDGET_MS = 4_000
const STATUS_CONCURRENCY = 8
const CACHE_MS = 15_000

export type NestedRepoCandidate = {
  path: string
  name: string
  relative: string
  depth: number
}

export type ProjectGroupScan = {
  root: string
  name: string
  rootIsRepo: boolean
  candidates: NestedRepoCandidate[]
  truncated: boolean
  timedOut: boolean
}

type Folder = {
  path: string
  depth: number
  segments: string[]
  rules: IgnoreRule[]
}

type IgnoreRule = {
  // Folder segments, from the group root, where the `.gitignore` declaring the rule sits.
  base: string[]
  regex: RegExp
  // A pattern without `/` applies to any segment below its `.gitignore`, not just the same path.
  basenameOnly: boolean
  negate: boolean
}

async function isDirectory(value: string): Promise<boolean> {
  try {
    return (await stat(value)).isDirectory()
  } catch {
    return false
  }
}

// What a folder is, going only by what is on disk: a normal checkout has a `.git` directory, a
// submodule or linked worktree a `.git` file. A linked worktree is not a repository of its own here:
// the repository it belongs to is already found (or is the root), and listing both would lay two
// worktrees for one repository.
async function gitMarker(dir: string): Promise<'repo' | 'worktree' | null> {
  const marker = path.join(dir, '.git')
  try {
    const entry = await lstat(marker)
    if (entry.isDirectory()) return 'repo'
    if (entry.isFile()) {
      // 链接工作树的 .git 文件指向仓库的 worktrees/ 元数据；它属于已有仓库，不能再算一个成员。
      const text = await readFile(marker, 'utf8').catch(() => '')
      return /(^|[\\/])worktrees[\\/]/i.test(text) ? 'worktree' : 'repo'
    }
  } catch {
    // No `.git` marker: a plain folder, unless it exists but is unreadable, in which case it is
    // still not safe to call it a repository.
  }
  return null
}

function shouldSkipDirectory(name: string, depth: number): boolean {
  if (VCS_DIRECTORIES.has(name)) return true
  if (BUILD_DIRECTORIES.has(name.toLowerCase())) return true
  // A dot folder directly inside the root may be a project (`.github` is not, but nothing below it
  // is a repository either); deeper dot folders are hidden by convention.
  return depth > 0 && name.startsWith('.')
}

// A small gitignore matcher: `**`, `*`, `?`, `/` anchoring, trailing `/` and `!` negation. It runs
// on directory names only, which is all a repository scan needs.
function globRegex(pattern: string): RegExp {
  let source = ''
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') {
          // `**/foo` also matches `foo` directly at the `.gitignore`'s folder.
          source += '(?:.*/)?'
          index += 2
        } else {
          source += '.*'
          index += 1
        }
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else {
      source += char.replace(/[|\\{}()[\]^$+*?.-]/g, '\\$&')
    }
  }
  return new RegExp(`^${source}$`)
}

function ignoreRules(content: string, base: string[]): IgnoreRule[] {
  const rules: IgnoreRule[] = []
  for (const raw of content.split(/\r?\n/)) {
    let line = raw.trim()
    if (!line || line.startsWith('#')) continue
    // A leading backslash keeps a `#` or `!` from being read as a comment or a negation.
    if (line.startsWith('\\#') || line.startsWith('\\!')) line = line.slice(1)
    const negate = line.startsWith('!')
    const pattern = (negate ? line.slice(1) : line).replace(/^\/+/, '').replace(/\/+$/, '')
    if (!pattern) continue
    rules.push({
      base,
      regex: globRegex(pattern),
      basenameOnly: !pattern.includes('/'),
      negate
    })
  }
  return rules
}

async function inheritedRules(folder: Folder, names: readonly string[]): Promise<IgnoreRule[]> {
  if (!names.includes('.gitignore')) return folder.rules
  const content = await readFile(path.join(folder.path, '.gitignore'), 'utf8').catch(() => null)
  return content === null ? folder.rules : [...folder.rules, ...ignoreRules(content, folder.segments)]
}

function isIgnoredDirectory(name: string, segments: string[], rules: readonly IgnoreRule[]): boolean {
  if (shouldSkipDirectory(name, segments.length - 1)) return true
  let ignored = false
  for (const rule of rules) {
    if (segments.length <= rule.base.length) continue
    const below = segments.slice(rule.base.length)
    const hit = rule.basenameOnly
      ? below.some((segment) => rule.regex.test(segment))
      : rule.regex.test(below.join('/'))
    if (hit) ignored = !rule.negate
  }
  return ignored
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, Math.floor(value)))
}

// Walks a project folder breadth-first and reports the repositories directly inside it. The root
// itself being a repository is answered without looking below it: that project is a single repo.
export async function scanProjectGroup(input: string, options: ProjectGroupScanOptions = {}): Promise<ProjectGroupScan> {
  const root = path.normalize(path.resolve(input))
  const name = path.basename(root) || root
  const maxDepth = clamp(options.maxDepth ?? PROJECT_GROUP_MAX_DEPTH, 1, 8)
  const maxRepos = clamp(options.maxRepos ?? PROJECT_GROUP_MAX_REPOS, 1, 500)
  const markerAtRoot = await gitMarker(root)
  if (markerAtRoot) {
    // 根目录本身就是仓库：它是单仓库项目，保持原样，不再把子目录当成员。
    return { root, name, rootIsRepo: true, candidates: [], truncated: false, timedOut: false }
  }
  if (!(await isDirectory(root))) {
    return { root, name, rootIsRepo: false, candidates: [], truncated: false, timedOut: false }
  }
  // Git names a folder by its real path; relative member paths follow that same shape.
  const canonicalRoot = await realpath(root).catch(() => root)
  const startedAt = Date.now()
  const queue: Folder[] = [{ path: root, depth: 0, segments: [], rules: [] }]
  const candidates: NestedRepoCandidate[] = []
  const seen = new Set<string>()
  let truncated = false
  let timedOut = false
  let index = 0

  while (index < queue.length) {
    if (candidates.length >= maxRepos) {
      truncated = true
      break
    }
    if (Date.now() - startedAt > SCAN_BUDGET_MS) {
      timedOut = true
      break
    }
    const folder = queue[index++]!
    // The queue only holds folders above maxDepth; its children are where the next repositories are.
    if (folder.depth >= maxDepth) continue
    let entries
    try {
      entries = await readdir(folder.path, { withFileTypes: true })
    } catch {
      continue
    }
    const rules = await inheritedRules(folder, entries.map((entry) => entry.name))
    const directories = entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right))
    for (const childName of directories) {
      if (candidates.length >= maxRepos) {
        truncated = true
        break
      }
      if (Date.now() - startedAt > SCAN_BUDGET_MS) {
        timedOut = true
        break
      }
      const segments = [...folder.segments, childName]
      if (isIgnoredDirectory(childName, segments, rules)) continue
      const childPath = path.join(folder.path, childName)
      const marker = await gitMarker(childPath)
      if (marker === 'repo') {
        const canonical = await realpath(childPath).catch(() => childPath)
        if (!seen.has(canonical)) {
          seen.add(canonical)
          candidates.push({
            path: canonical,
            name: childName,
            relative: path.relative(canonicalRoot, canonical).split(path.sep).join('/'),
            depth: folder.depth + 1
          })
        }
        // Nothing below a repository is a separate member: its own submodules and nested commits
        // belong to it, and following them would duplicate worktrees.
        continue
      }
      if (marker === 'worktree') continue
      if (folder.depth + 1 < maxDepth) {
        queue.push({ path: childPath, depth: folder.depth + 1, segments, rules })
      }
    }
  }

  return { root, name, rootIsRepo: false, candidates, truncated, timedOut }
}

async function describeCandidate(candidate: NestedRepoCandidate): Promise<ProjectGroupRepo> {
  const head = await projectHead(candidate.path)
  return {
    path: candidate.path,
    name: candidate.name,
    relative: candidate.relative,
    depth: candidate.depth,
    branch: head.branch,
    detached: head.detached,
    changes: head.changes,
    ahead: head.ahead,
    behind: head.behind
  }
}

// The scan plus each member's live branch and uncommitted count. Read on every call so a group's
// member rows stay truthful; the service caches this for a few seconds at a time.
export async function describeProjectGroup(input: string, options: ProjectGroupScanOptions = {}): Promise<ProjectGroupInfo> {
  const scan = await scanProjectGroup(input, options)
  const repos: ProjectGroupRepo[] = []
  for (let offset = 0; offset < scan.candidates.length; offset += STATUS_CONCURRENCY) {
    const chunk = scan.candidates.slice(offset, offset + STATUS_CONCURRENCY)
    repos.push(...await Promise.all(chunk.map(describeCandidate)))
  }
  return {
    root: scan.root,
    name: scan.name,
    rootIsRepo: scan.rootIsRepo,
    group: repos.length > 1,
    repos,
    truncated: scan.truncated,
    timedOut: scan.timedOut
  }
}

// What a chat or task opened from one picked path should use instead: every repository found in a
// multi-repo folder, capped by what a task may hold. A single-repo project, a folder with fewer
// than two repositories, or an explicit list of several paths is left exactly as picked.
export async function expandProjectGroup(paths: readonly string[]): Promise<{ root: string; repos: string[] } | null> {
  // 只有“用户只选了一个文件夹”时才可能扩展；显式多选保持用户的选择。
  if (paths.length !== 1 || !paths[0]) return null
  const scan = await scanProjectGroup(paths[0])
  // 根是仓库、或只找到一个仓库时，单仓库项目语义不变。
  if (scan.rootIsRepo || scan.candidates.length < 2) return null
  return {
    root: scan.root,
    // 任务和会话都受 MAX_TASK_REPOS 限制；超出的成员仍在侧栏显示，只是不进入这一次创建。
    repos: scan.candidates.slice(0, MAX_TASK_REPOS).map((candidate) => candidate.path)
  }
}

// Answers the project-group RPCs: scans, keeps the short-lived result that the sidebar asks for
// while drawing a list, and records what was found in project-group storage. Persistence is best
// effort: a locked database must never stop a chat or task from using the repositories it found.
export class ProjectGroupService {
  private readonly cache = new Map<string, { at: number; info: ProjectGroupInfo }>()
  private store: ProjectGroupStore | null | undefined

  constructor(
    private readonly database: string | null,
    private readonly now: () => number = Date.now
  ) {}

  async describe(
    root: string,
    options?: ProjectGroupScanOptions,
    refresh = false
  ): Promise<ProjectGroupInfo> {
    // 同一路径的不同拼写共用一个缓存；带扫描参数时结果可能不同，直接重扫。
    const key = path.normalize(path.resolve(root))
    const cached = options ? undefined : this.cache.get(key)
    if (!refresh && cached && this.now() - cached.at < CACHE_MS) return cached.info
    const info = await describeProjectGroup(key, options)
    if (!options) this.cache.set(key, { at: this.now(), info })
    this.remember(info)
    return info
  }

  async list(paths: readonly string[], refresh = false): Promise<ProjectGroupInfo[]> {
    const unique = [...new Set(paths)]
    const infos: ProjectGroupInfo[] = []
    for (let offset = 0; offset < unique.length; offset += 4) {
      const chunk = unique.slice(offset, offset + 4)
      infos.push(...await Promise.all(chunk.map((root) => this.describe(root, undefined, refresh))))
    }
    return infos
  }

  close(): void {
    try {
      this.store?.close()
    } finally {
      this.store = undefined
    }
  }

  private remember(info: ProjectGroupInfo): void {
    const store = this.openStore()
    if (!store) return
    try {
      store.replace(info.root, info.repos.map(({ path, depth }) => ({ path, depth })))
    } catch {
      // A locked or read-only database only loses the cache of membership; the response still stands.
    }
  }

  private openStore(): ProjectGroupStore | null {
    if (this.store !== undefined) return this.store
    try {
      this.store = this.database ? new ProjectGroupStore(this.database) : null
    } catch {
      this.store = null
    }
    return this.store
  }
}
