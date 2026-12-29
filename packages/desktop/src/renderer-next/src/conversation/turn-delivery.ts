import {
  isBrowserTool,
  type ChatDiff,
  type ChatImage,
  type ChatItem,
  type TaskCheckStatus,
  type TaskRepo,
  type TurnWorkspaceChange
} from '@antumi/protocol'
import { durationLabel as formatDurationLabel } from './duration-text'
import { isTestCodePath } from './test-code-path'

type TurnItem = Extract<ChatItem, { kind: 'turn' }>

export type TurnFileChange = {
  path: string
  // 相对打开的项目文件夹或工作区根的展示路径，统一用 / 分隔；文件在所有文件夹之外时退回完整路径。
  // 行内只放相对路径，否则 Windows 盘符前缀会把文件名挤出可视区域。
  displayPath: string
  // core 接受的仓库路径：任务取用户选择的 repo.path，自由会话取项目目录。
  // 任务文件匹配不到仓库时为 null，调用方不能拿别的路径去试探，否则 core 会拒绝。
  project: string | null
  // 实际包含该文件的检出根（任务的 worktree 或自由会话项目目录）；相对路径按它解析。
  root: string | null
  change: ChatDiff['change']
  additions: number
  deletions: number
}

// 比较路径前缀时统一分隔符；Windows 盘符路径大小写不敏感。
function comparablePath(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

function isUnder(root: string, file: string): boolean {
  const parent = comparablePath(root)
  const child = comparablePath(file)
  return child === parent || child.startsWith(`${parent}/`)
}

// 同一文件在不同工具调用里可能上报正反斜杠或盘符大小写不同的路径，按规范化路径合并。
function filePathKey(filePath: string): string {
  return comparablePath(filePath).replace(/\/+/g, '/').replace(/\/\.\//g, '/')
}

// 文件行按展示路径稳定排序，不依赖工具调用顺序或 git 输出顺序；多仓库同名文件用完整路径兜底。
function compareTurnFiles(left: TurnFileChange, right: TurnFileChange): number {
  return (
    left.displayPath.localeCompare(right.displayPath, undefined, { numeric: true, sensitivity: 'base' }) ||
    left.path.localeCompare(right.path)
  )
}

type RepoMatch = {
  // core 接受的仓库路径。
  project: string
  // 实际包含文件的检出目录，用于把绝对路径还原成相对路径。
  root: string
  length: number
}

// Agent 的 cwd 是任务主 worktree，所以相对路径归主仓库；
// 绝对路径按 worktree / 仓库路径的最长前缀匹配，避免同名目录选错仓库。
function matchTaskRepo(filePath: string, repos: readonly TaskRepo[]): RepoMatch | null {
  const isAbsolute = /^(?:[A-Za-z]:[\\/]|\\\\|[\\/])/.test(filePath)
  if (!isAbsolute) {
    const primary = repos.find((repo) => !repo.reference) ?? repos[0]
    return primary ? { project: primary.path, root: primary.worktreePath || primary.path, length: 0 } : null
  }
  let match: RepoMatch | null = null
  for (const repo of repos) {
    for (const root of [repo.worktreePath, repo.path]) {
      if (!root || !isUnder(root, filePath)) continue
      const length = comparablePath(root).length
      if (!match || length > match.length) match = { project: repo.path, root, length }
    }
  }
  return match
}

export function taskRepoForFile(filePath: string, repos: readonly TaskRepo[]): string | null {
  return matchTaskRepo(filePath, repos)?.project ?? null
}

// 展示路径统一成正斜杠，剥掉匹配的打开文件夹/工作区根前缀；多个嵌套根取最长匹配。
// 比较时忽略盘符大小写，切片仍保留原大小写；绝对路径落在所有打开文件夹之外时保留完整路径，
// 由行内省略号处理（至少文件名还能单独显示）。
function displayPathFor(filePath: string, roots: readonly (string | null | undefined)[]): string {
  const normalized = filePath.replace(/\\/g, '/')
  const isAbsolute = /^(?:[A-Za-z]:[\\/]|\\\\|[\\/])/.test(filePath)
  if (!isAbsolute) return normalized
  const comparableFile = comparablePath(normalized)
  let matched: string | null = null
  for (const root of roots) {
    if (!root) continue
    const parent = comparablePath(root)
    if (comparableFile !== parent && !comparableFile.startsWith(`${parent}/`)) continue
    if (!matched || parent.length > matched.length) matched = parent
  }
  if (!matched) return normalized
  return comparableFile === matched ? '' : normalized.slice(matched.length + 1)
}

// 交付卡展示路径可剥的根：打开的项目文件夹、工作区，以及任务各仓库与其 worktree。
function displayRootsFor(
  projectPath: string,
  taskRepos: readonly TaskRepo[] | null | undefined,
  projectFolders: readonly string[] | undefined
): string[] {
  const roots = new Set<string>()
  if (projectPath) roots.add(projectPath)
  for (const folder of projectFolders ?? []) {
    if (folder) roots.add(folder)
  }
  for (const repo of taskRepos ?? []) {
    if (repo.path) roots.add(repo.path)
    if (repo.worktreePath) roots.add(repo.worktreePath)
  }
  return [...roots]
}

function patchCounts(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
  }
  return { additions, deletions }
}

// 回合项在回合结束时落库，排在它所在阶段的所有工具之后；最后一个即最新回合。
export function latestTurn(items: readonly ChatItem[]): TurnItem | null {
  let latest: TurnItem | null = null
  for (const item of items) {
    if (item.kind === 'turn') latest = item
  }
  return latest
}

// 一轮的条目范围：上一条 turn 之后到本轮 turn 之前。
// 同一 CLI 会话（stage）可以连续跑多轮，只按 stageId 归属会把更早轮次的工具和文件算进本轮。
export function turnItems(items: readonly ChatItem[], turn: TurnItem): ChatItem[] {
  const end = items.findIndex((item) => item.kind === 'turn' && item.id === turn.id)
  if (end < 0) return []
  let start = 0
  for (let index = end - 1; index >= 0; index--) {
    if (items[index]?.kind === 'turn') {
      start = index + 1
      break
    }
  }
  return items.slice(start, end)
}

// 只归集本轮改动；工作区里其他未提交改动归 Git 页，不在这里重复。
// taskRepos 有值表示任务会话：文件要映射回用户选择的仓库；null/undefined 表示自由会话。
export function turnFileChanges(
  items: readonly ChatItem[],
  turn: TurnItem,
  projectPath: string,
  taskRepos?: readonly TaskRepo[] | null,
  projectFolders?: readonly string[]
): TurnFileChange[] {
  const displayRoots = displayRootsFor(projectPath, taskRepos, projectFolders)
  const routeOf = (path: string): { project: string | null; root: string | null } => {
    if (!taskRepos) return { project: projectPath || null, root: projectPath || null }
    const match = matchTaskRepo(path, taskRepos)
    return { project: match?.project ?? null, root: match?.root ?? null }
  }
  const byPath = new Map<string, TurnFileChange>()
  for (const item of turnItems(items, turn)) {
    if (item.kind !== 'tool' || item.stageId !== turn.stageId) continue
    for (const diff of item.diffs) {
      // 测试文件不进入「本轮交付」；Orca 同类规则按目录与文件名判断。
      if (isTestCodePath(diff.path)) continue
      const counts = patchCounts(diff.patch)
      const key = filePathKey(diff.path)
      const existing = byPath.get(key)
      if (existing) {
        existing.additions += counts.additions
        existing.deletions += counts.deletions
        existing.change = diff.change
      } else {
        const route = routeOf(diff.path)
        byPath.set(key, {
          path: diff.path,
          displayPath: displayPathFor(diff.path, displayRoots),
          project: route.project,
          root: route.root,
          change: diff.change,
          additions: counts.additions,
          deletions: counts.deletions
        })
      }
    }
  }
  return [...byPath.values()].sort(compareTurnFiles)
}

function isAbsoluteFilePath(value: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\|[\\/])/.test(value)
}

// core 记录的工作区路径相对检查根目录；统一用 `/` 拼回绝对路径，供仓库匹配与打开文件使用。
function workspaceFilePath(root: string, filePath: string): string {
  if (isAbsoluteFilePath(filePath)) return filePath
  if (!root) return filePath.replace(/\\/g, '/')
  return `${root.replace(/[\\/]+$/, '')}/${filePath.replace(/^[\\/]+/, '')}`
}

// 把 core 记录的本轮工作区实际改动转换成交付卡使用的文件行。
// 数据来自工作区前后对比（Git/TFVC），脚本生成的文件也会包含；测试文件按 Orca 规则隐藏。
export function workspaceTurnFileChanges(
  change: TurnWorkspaceChange,
  projectPath: string,
  taskRepos?: readonly TaskRepo[] | null,
  projectFolders?: readonly string[]
): TurnFileChange[] {
  const displayRoots = displayRootsFor(projectPath, taskRepos, projectFolders)
  const files: TurnFileChange[] = []
  for (const file of change.files) {
    if (isTestCodePath(file.path)) continue
    const absolute = workspaceFilePath(file.root, file.path)
    if (taskRepos) {
      const match = matchTaskRepo(absolute, taskRepos)
      const root = match?.root ?? (file.root || null)
      files.push({
        path: absolute,
        displayPath: displayPathFor(absolute, displayRoots),
        project: match?.project ?? null,
        root,
        change: file.change,
        additions: file.additions,
        deletions: file.deletions
      })
      continue
    }
    const root = file.root || projectPath || null
    files.push({
      path: absolute,
      displayPath: displayPathFor(absolute, displayRoots),
      project: root,
      root,
      change: file.change,
      additions: file.additions,
      deletions: file.deletions
    })
  }
  return files.sort(compareTurnFiles)
}

// 浏览器证据只认浏览器工具带回来的截图；同一次调用可能重复列出同一张图，按附件 id 去重。
export function turnBrowserEvidence(items: readonly ChatItem[], turn: TurnItem): ChatImage[] {
  const seen = new Set<string>()
  const evidence: ChatImage[] = []
  for (const item of turnItems(items, turn)) {
    if (item.kind !== 'tool' || item.stageId !== turn.stageId) continue
    if (!isBrowserTool(item.name)) continue
    for (const image of item.images ?? []) {
      if (seen.has(image.id)) continue
      seen.add(image.id)
      evidence.push(image)
    }
  }
  return evidence
}

// 一轮的交付物：改动文件 + 浏览器证据。按 turn 计算，供每一轮的交付卡各自使用。
export type TurnDelivery = {
  files: TurnFileChange[]
  evidence: ChatImage[]
}

export function turnDelivery(
  items: readonly ChatItem[],
  turn: Extract<ChatItem, { kind: 'turn' }>,
  projectPath: string,
  taskRepos?: readonly TaskRepo[] | null,
  projectFolders?: readonly string[]
): TurnDelivery {
  return {
    files: turnFileChanges(items, turn, projectPath, taskRepos, projectFolders),
    evidence: turnBrowserEvidence(items, turn)
  }
}

export function compactTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (count >= 100_000) return `${Math.round(count / 1000)}k`
  if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(count)
}

export function durationLabel(ms: number): string {
  return formatDurationLabel(ms)
}

export function turnDurationLabel(turn: TurnItem): string | null {
  return turn.durationMs === null ? null : durationLabel(turn.durationMs)
}

// 回合的 input 含每次请求重复命中的缓存读取（一轮 30 次请求可达几百万）；展示消耗时
// 只算真正新发送/写入的输入，缓存命中单独留在提示里。
export function turnUsageCacheRead(turn: TurnItem): number {
  const usage = turn.usage
  // Claude Code 的 modelUsage 是整个 session 的累计值，不能拿来拆单轮缓存；
  // 优先用回合自带的 cacheRead，其余 Agent 的 metering 是单轮的。累计值超过本轮输入时忽略。
  if (usage && 'cacheRead' in usage && usage.cacheRead !== undefined) return usage.cacheRead
  const cached = (turn.metering?.models ?? []).reduce((total, model) => total + (model.cacheRead ?? 0), 0)
  const totalInput = usage && 'input' in usage ? usage.input : (turn.metering?.models ?? []).reduce((total, model) => total + model.input, 0)
  return cached > 0 && cached <= totalInput ? cached : 0
}

// 有分项时显示输入/输出；只有总量（部分 Agent 只报总量）时显示总量。
export function turnUsageLabel(turn: TurnItem): string | null {
  const usage = turn.usage
  const models = turn.metering?.models ?? []
  if (usage) {
    if ('input' in usage) {
      const input = Math.max(0, usage.input - turnUsageCacheRead(turn))
      return `↑${compactTokens(input)} ↓${compactTokens(usage.output)}`
    }
    return `共 ${compactTokens(usage.total)} tokens`
  }
  if (!models.length) return null
  const raw = models.reduce((total, model) => total + model.input, 0)
  const input = Math.max(0, raw - turnUsageCacheRead(turn))
  const output = models.reduce((total, model) => total + model.output, 0)
  return input > 0 || output > 0 ? `↑${compactTokens(input)} ↓${compactTokens(output)}` : null
}

const CHECK_STATUS_LABELS: Record<TaskCheckStatus, string> = {
  passed: '通过',
  failed: '失败',
  stopped: '已停止',
  stale: '已过期'
}

export function checkStatusLabel(status: TaskCheckStatus): string {
  return CHECK_STATUS_LABELS[status]
}
