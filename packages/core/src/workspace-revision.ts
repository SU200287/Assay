import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const MAX_BUFFER = 64 * 1024 * 1024

// What a check result belongs to: the commit it ran at, the tracked diff, the working-tree status,
// and the content of untracked files. Untracked paths alone would miss an edit to the same new file.
export async function workspaceRevision(dir: string): Promise<{ head: string | null; diffHash: string | null }> {
  try {
    const [head, diff, status, untracked] = await Promise.all([
      run('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', maxBuffer: MAX_BUFFER }),
      run('git', ['-C', dir, 'diff', '--binary', 'HEAD'], { encoding: 'utf8', maxBuffer: MAX_BUFFER }),
      run('git', ['-C', dir, 'status', '--porcelain=v1', '--untracked-files=all'], { encoding: 'utf8', maxBuffer: MAX_BUFFER }),
      run('git', ['-C', dir, 'ls-files', '--others', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: MAX_BUFFER })
    ])
    const untrackedContent = createHash('sha256')
    for (const file of untracked.stdout.split('\0').filter(Boolean).sort()) {
      untrackedContent.update(file).update('\0')
      try {
        untrackedContent.update(await readFile(path.join(dir, file)))
      } catch {
        // An unreadable new path still changes the fingerprint; its name is already included.
        untrackedContent.update('!unreadable')
      }
      untrackedContent.update('\0')
    }
    return {
      head: head.stdout.trim() || null,
      diffHash: createHash('sha256')
        .update(status.stdout)
        .update('\0')
        .update(diff.stdout)
        .update('\0')
        .update(untrackedContent.digest())
        .digest('hex')
    }
  } catch {
    return { head: null, diffHash: null }
  }
}
