import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TfsChange, TfsDetection, TfsStatus } from '@antumi/protocol'
import { syncProjectLatest } from './project-sync'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()

const detection: TfsDetection = {
  tfs: true, project: 'C:/work/Project', workspace: 'WS', workspaceRoot: 'C:/work/Project',
  serverPath: '$/Project', collection: 'server\\Collection', tfPath: 'tf.exe'
}

const change = (pathValue: string, conflict = false): TfsChange => ({
  path: pathValue, localPath: `C:/work/Project/${pathValue}`, serverPath: `$/Project/${pathValue}`,
  kind: conflict ? 'conflict' : 'edit', raw: conflict ? 'Conflict' : 'Edit', date: null, conflict, ignored: false
})

describe('project sync before a direct task starts', () => {
  let dir: string

  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-project-sync-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('pulls latest into a TFVC mapping and stops when conflicts remain', async () => {
    const calls: string[] = []
    let changes: TfsChange[] = []
    const tfs = {
      detect: async () => detection,
      get: async (project: string) => {
        calls.push(project)
        return { detection, changes, rules: [], busy: false } satisfies TfsStatus
      }
    }
    expect(await syncProjectLatest('C:/work/Project', { tfs })).toBe('tfs')
    expect(calls).toEqual(['C:/work/Project'])

    changes = [change('src/A.cs', true), change('src/B.cs', true)]
    await expect(syncProjectLatest('C:/work/Project', { tfs })).rejects.toMatchObject({ reason: 'project-sync-conflict' })
  })

  it('does nothing for a plain folder', async () => {
    expect(await syncProjectLatest(dir)).toBe('none')
  })

  it('fetches the Git remote default branch so the new task branch starts from the latest commit', async () => {
    const remote = path.join(dir, 'remote.git')
    const repo = path.join(dir, 'repo')
    const other = path.join(dir, 'other')
    mkdirSync(remote)
    git(remote, 'init', '--bare')
    mkdirSync(repo)
    git(repo, 'init')
    git(repo, 'checkout', '-b', 'main')
    git(repo, 'config', 'user.name', 'Test')
    git(repo, 'config', 'user.email', 'test@example.com')
    writeFileSync(path.join(repo, 'file.txt'), 'first\n')
    git(repo, 'add', 'file.txt')
    git(repo, 'commit', '-m', 'first')
    git(repo, 'remote', 'add', 'origin', remote)
    git(repo, 'push', '-u', 'origin', 'main')
    const before = git(repo, 'rev-parse', 'refs/remotes/origin/main')

    execFileSync('git', ['clone', '--quiet', remote, other], { encoding: 'utf8' })
    git(other, 'config', 'user.name', 'Test')
    git(other, 'config', 'user.email', 'test@example.com')
    writeFileSync(path.join(other, 'file.txt'), 'second\n')
    git(other, 'add', 'file.txt')
    git(other, 'commit', '-m', 'second')
    git(other, 'push', 'origin', 'main')
    const latest = git(other, 'rev-parse', 'HEAD')

    expect(await syncProjectLatest(repo)).toBe('git')
    expect(git(repo, 'rev-parse', 'refs/remotes/origin/main')).toBe(latest)
    expect(latest).not.toBe(before)
  })

  it('fails visibly when the Git remote cannot be fetched', async () => {
    const repo = path.join(dir, 'repo')
    mkdirSync(repo)
    git(repo, 'init')
    git(repo, 'checkout', '-b', 'main')
    git(repo, 'config', 'user.name', 'Test')
    git(repo, 'config', 'user.email', 'test@example.com')
    writeFileSync(path.join(repo, 'file.txt'), 'first\n')
    git(repo, 'add', 'file.txt')
    git(repo, 'commit', '-m', 'first')
    git(repo, 'remote', 'add', 'origin', path.join(dir, 'missing.git'))
    git(repo, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
    await expect(syncProjectLatest(repo)).rejects.toMatchObject({ reason: 'git-pull-failed' })
  })
})
