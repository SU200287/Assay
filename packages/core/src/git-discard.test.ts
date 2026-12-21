import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { discardChanges } from './git-discard'

describe('discard changes', () => {
  let root: string
  let repo: string
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-discard-'))
    repo = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    writeFileSync(path.join(repo, 'modified.txt'), 'base\n')
    writeFileSync(path.join(repo, 'deleted.txt'), 'keep\n')
    writeFileSync(path.join(repo, 'staged.txt'), 'base\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'init')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('restores tracked files and removes untracked ones, leaving out other changes', async () => {
    writeFileSync(path.join(repo, 'modified.txt'), 'changed\n')
    unlinkSync(path.join(repo, 'deleted.txt'))
    writeFileSync(path.join(repo, 'staged.txt'), 'staged\n')
    git(repo, 'add', 'staged.txt')
    writeFileSync(path.join(repo, 'added.txt'), 'new\n')
    git(repo, 'add', 'added.txt')
    writeFileSync(path.join(repo, 'untracked.txt'), 'draft\n')
    writeFileSync(path.join(repo, 'keep-change.txt'), 'keep\n')

    await discardChanges(repo, ['modified.txt', 'deleted.txt', 'staged.txt', 'added.txt', 'untracked.txt'])

    expect(readFileSync(path.join(repo, 'modified.txt'), 'utf8').trim()).toBe('base')
    expect(readFileSync(path.join(repo, 'deleted.txt'), 'utf8').trim()).toBe('keep')
    expect(readFileSync(path.join(repo, 'staged.txt'), 'utf8').trim()).toBe('base')
    expect(existsSync(path.join(repo, 'added.txt'))).toBe(false)
    expect(existsSync(path.join(repo, 'untracked.txt'))).toBe(false)
    expect(git(repo, 'status', '--porcelain')).toBe('?? keep-change.txt')
  })

  it('discards staged and untracked files in a repository with no commit yet', async () => {
    const fresh = path.join(root, 'fresh')
    execFileSync('git', ['init', '-q', '-b', 'main', fresh])
    writeFileSync(path.join(fresh, 'staged.txt'), 'staged\n')
    git(fresh, 'add', 'staged.txt')
    writeFileSync(path.join(fresh, 'untracked.txt'), 'draft\n')

    await discardChanges(fresh, ['staged.txt', 'untracked.txt'])

    expect(git(fresh, 'status', '--porcelain')).toBe('')
    expect(existsSync(path.join(fresh, 'staged.txt'))).toBe(false)
    expect(existsSync(path.join(fresh, 'untracked.txt'))).toBe(false)
  })

  it('refuses paths that are not currently changed', async () => {
    await expect(discardChanges(repo, ['modified.txt'])).rejects.toMatchObject({ reason: 'file-not-changed' })
    await expect(discardChanges(repo, ['../outside.txt'])).rejects.toMatchObject({ reason: 'file-not-changed' })
  })
})
