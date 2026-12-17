import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ChangedFile, TfsChangeKind, TfsDetection, TfsStatus, TurnWorkspaceFile } from '@antumi/protocol'
import { changedFiles, changedFilesInRange, gitOrNull } from './git-changes'

// Git 工作区和 TFVC 工作区读取改动的能力；未注入时只能记录 Git 工作区。
export type WorkspaceTfs = {
  detect(project: string): Promise<TfsDetection>
  status(project: string): Promise<TfsStatus>
}

type WorkspaceSnapshotFile = {
  change: TurnWorkspaceFile['change']
  additions: number
  deletions: number
  // 路径、类型、行数和文件元数据一起参与比较；任一变化都视为本轮改动过。
  fingerprint: string
  mtime: number | null
  // TFVC 挂起更改的修改时间；用于快照与 Agent 改动并发时兜底归因。
  date: number | null
}

export type WorkspaceSnapshot = {
  root: string
  backend: 'git' | 'tfs'
  head: string | null
  files: Map<string, WorkspaceSnapshotFile>
}

// 只数文本文件行数；超大或二进制文件不计，避免一次回合读入大量内容。
const MAX_COUNT_BYTES = 2 * 1024 * 1024

async function lineCount(file: string): Promise<number> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > MAX_COUNT_BYTES) return 0
    const text = await readFile(file, 'utf8')
    if (text.includes('\0')) return 0
    if (!text) return 0
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  } catch {
    return 0
  }
}

function gitChangeOf(kind: ChangedFile['kind']): TurnWorkspaceFile['change'] {
  if (kind === 'added' || kind === 'untracked') return 'add'
  if (kind === 'deleted') return 'delete'
  return 'update'
}

function tfsChangeOf(kind: TfsChangeKind): TurnWorkspaceFile['change'] {
  if (kind === 'add') return 'add'
  if (kind === 'delete') return 'delete'
  return 'update'
}

async function snapshotGit(root: string): Promise<WorkspaceSnapshot> {
  const head = await gitOrNull(root, ['rev-parse', 'HEAD'])
  const changed = await changedFiles(root, head)
  const files = new Map<string, WorkspaceSnapshotFile>()
  for (const file of changed) {
    const absolute = path.join(root, ...file.path.split('/'))
    const info = await stat(absolute).catch(() => null)
    const change = gitChangeOf(file.kind)
    // git 未跟踪文件没有 numstat 行数，这里按文件内容补上行数；二进制仍为 0。
    const additions = file.additions ?? (change === 'add' ? await lineCount(absolute) : 0)
    const deletions = file.deletions ?? 0
    files.set(file.path, {
      change,
      additions,
      deletions,
      fingerprint: `${file.kind}|${additions}|${deletions}|${info?.mtimeMs ?? ''}|${info?.size ?? ''}`,
      mtime: info?.mtimeMs ?? null,
      date: null
    })
  }
  return { root, backend: 'git', head, files }
}

async function snapshotTfs(root: string, status: TfsStatus): Promise<WorkspaceSnapshot> {
  const files = new Map<string, WorkspaceSnapshotFile>()
  for (const change of status.changes) {
    // 被 .tfignore 隐藏的挂起项不进入默认交付列表；需要时在 TFS 页签勾选查看。
    if (change.ignored) continue
    const info = await stat(change.localPath).catch(() => null)
    const kind = tfsChangeOf(change.kind)
    // TFVC 修改文件的逐行增删需要额外跑 tf diff；先只统计新增文件的行数，修改文件记 0。
    const additions = kind === 'add' && info ? await lineCount(change.localPath) : 0
    files.set(change.path, {
      change: kind,
      additions,
      deletions: 0,
      fingerprint: `${change.kind}|${change.raw}|${change.date ?? ''}|${info?.mtimeMs ?? ''}|${info?.size ?? ''}`,
      mtime: info?.mtimeMs ?? null,
      date: change.date
    })
  }
  return { root, backend: 'tfs', head: null, files }
}

// 读取一个项目目录的工作区改动快照：Git 仓库按仓库根聚合，否则尝试 TFVC 挂起更改。
export async function snapshotWorkspace(dir: string, tfs: WorkspaceTfs | null): Promise<WorkspaceSnapshot | null> {
  const top = await gitOrNull(dir, ['rev-parse', '--show-toplevel'])
  // git 在 Windows 上输出正斜杠路径；统一成本机路径形式，和任务仓库/工作区路径比较一致。
  if (top) return snapshotGit(path.resolve(top))
  if (!tfs) return null
  try {
    const detection = await tfs.detect(dir)
    if (!detection.tfs) return null
    const status = await tfs.status(detection.project)
    return snapshotTfs(detection.project, status)
  } catch {
    return null
  }
}

export async function snapshotWorkspaces(
  dirs: readonly string[],
  tfs: WorkspaceTfs | null
): Promise<WorkspaceSnapshot[]> {
  const seen = new Set<string>()
  const snapshots = await Promise.all(dirs.map((dir) => snapshotWorkspace(dir, tfs).catch(() => null)))
  return snapshots.filter((snapshot): snapshot is WorkspaceSnapshot => {
    if (!snapshot || seen.has(snapshot.root)) return false
    seen.add(snapshot.root)
    return true
  })
}

// 对比回合开始与结束的工作区快照，得到这一轮真实改动过的文件。
// 回合中提交的文件按 before/after HEAD 区间补齐；文件 mtime/date 晚于回合开始时间时也计入，
// 避免“开始快照还没读完 Agent 已开始写文件”的并发竞态漏掉文件。
export async function changedFilesBetween(
  before: readonly WorkspaceSnapshot[],
  after: readonly WorkspaceSnapshot[],
  startedAt: number
): Promise<TurnWorkspaceFile[]> {
  const beforeByRoot = new Map(before.map((snapshot) => [snapshot.root, snapshot]))
  const merged = new Map<string, TurnWorkspaceFile>()
  const keyOf = (root: string, file: string): string => `${root}\0${file}`
  for (const current of after) {
    const previous = beforeByRoot.get(current.root)
    if (current.backend === 'git' && previous?.head && current.head && previous.head !== current.head) {
      const committed = await changedFilesInRange(current.root, previous.head, current.head).catch(() => [])
      for (const file of committed) {
        const change = gitChangeOf(file.kind)
        merged.set(keyOf(current.root, file.path), {
          path: file.path,
          root: current.root,
          change,
          additions: file.additions ?? 0,
          deletions: file.deletions ?? 0
        })
      }
    }
    for (const [filePath, file] of current.files) {
      const prior = previous?.files.get(filePath)
      const changed =
        !prior ||
        prior.fingerprint !== file.fingerprint ||
        (file.mtime !== null && file.mtime >= startedAt) ||
        (file.date !== null && file.date >= startedAt)
      if (!changed) continue
      const key = keyOf(current.root, filePath)
      const existing = merged.get(key)
      merged.set(key, {
        path: filePath,
        root: current.root,
        change: file.change,
        additions: file.additions + (existing?.additions ?? 0),
        deletions: file.deletions + (existing?.deletions ?? 0)
      })
    }
  }
  return [...merged.values()].sort(
    (left, right) => left.root.localeCompare(right.root) || left.path.localeCompare(right.path)
  )
}
