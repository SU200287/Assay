import { rm } from 'node:fs/promises'
import path from 'node:path'
import { git, gitOrNull } from './git-changes'
import { writeGit } from './git-repository'
import { Rejection } from './rejection'

// status --porcelain=v1 -z：路径是否为未跟踪；重命名/复制的原路径紧跟在后需跳过。
function statusPaths(output: string): Map<string, boolean> {
  const paths = new Map<string, boolean>()
  const tokens = output.split('\0')
  for (let index = 0; index < tokens.length; index++) {
    const entry = tokens[index]
    if (!entry) continue
    const x = entry[0] ?? ' '
    const y = entry[1] ?? ' '
    const file = entry.slice(3)
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') index += 1
    if (x === '!') continue
    if (x === '?') {
      paths.set(file, true)
      continue
    }
    if (x.trim() || y.trim()) paths.set(file, false)
  }
  return paths
}

// 取消更改：已跟踪文件恢复到 HEAD（同时清掉暂存区），未跟踪文件从磁盘删除；
// 只接受 Git 当前确实报告为改动的路径，避免误删列表之外的文件。
export async function discardChanges(dir: string, files: readonly string[]): Promise<void> {
  const root = await gitOrNull(dir, ['rev-parse', '--show-toplevel'])
  if (!root) throw new Rejection('repo-not-git')
  const status = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const changed = statusPaths(status)
  const targets = files.filter((file) => changed.has(file))
  if (targets.length === 0) throw new Rejection('file-not-changed', '文件没有可取消的更改。')
  const untracked = targets.filter((file) => changed.get(file) === true)
  const tracked = targets.filter((file) => changed.get(file) !== true)
  const head = await gitOrNull(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
  if (tracked.length > 0) {
    if (head) {
      await writeGit(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked])
    } else {
      // 没有提交的仓库还没有 HEAD，restore 不可用；先移除暂存区条目，再把文件从磁盘删掉。
      await writeGit(root, ['rm', '--cached', '-r', '--', ...tracked])
    }
  }
  // HEAD 存在时 restore 已能删除暂存新增的文件；无 HEAD 时 tracked 也需从磁盘移除。
  const removeFromDisk = head ? untracked : [...untracked, ...tracked]
  for (const file of removeFromDisk) {
    await rm(path.resolve(root, ...file.split('/')), { force: true })
  }
}
