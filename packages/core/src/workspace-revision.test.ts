import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { workspaceRevision } from './workspace-revision'

const run = promisify(execFile)

describe('workspaceRevision', () => {
  let root: string | null = null

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
    root = null
  })

  it('changes when the content of the same untracked file changes', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'assay-revision-'))
    await run('git', ['init', '-q'], { cwd: root })
    await writeFile(path.join(root, 'tracked.txt'), 'tracked\n')
    await run('git', ['add', 'tracked.txt'], { cwd: root })
    await run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init'], { cwd: root })

    const newFile = path.join(root, 'new.txt')
    await writeFile(newFile, 'first\n')
    const first = await workspaceRevision(root)
    await writeFile(newFile, 'second\n')
    const second = await workspaceRevision(root)

    expect(first.head).toBe(second.head)
    expect(first.diffHash).not.toBe(second.diffHash)
  })
})
