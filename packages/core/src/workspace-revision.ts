import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const MAX_BUFFER = 64 * 1024 * 1024

// What a check result belongs to: the commit it ran at and a hash of the tracked diff plus the
// working-tree status. Not a full snapshot of untracked file contents; enough to notice an edit.
export async function workspaceRevision(dir: string): Promise<{ head: string | null; diffHash: string | null }> {
  try {
    const [head, diff, status] = await Promise.all([
      run('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', maxBuffer: MAX_BUFFER }),
      run('git', ['-C', dir, 'diff', '--binary', 'HEAD'], { encoding: 'utf8', maxBuffer: MAX_BUFFER }),
      run('git', ['-C', dir, 'status', '--porcelain=v1', '--untracked-files=all'], { encoding: 'utf8', maxBuffer: MAX_BUFFER })
    ])
    return {
      head: head.stdout.trim() || null,
      diffHash: createHash('sha256').update(status.stdout).update('\0').update(diff.stdout).digest('hex')
    }
  } catch {
    return { head: null, diffHash: null }
  }
}
