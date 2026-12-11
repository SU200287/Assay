import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProjectGroupService, describeProjectGroup, expandProjectGroup, scanProjectGroup } from './project-group'
import { ProjectGroupStore } from './project-group-store'

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' })

function makeRepo(dir: string): string {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(path.join(dir, 'README.md'), 'init\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

describe('project group scan', () => {
  let root: string

  beforeEach(() => {
    // As git names folders: a temporary directory can sit behind a symlink.
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-group-')))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('leaves a folder that is itself a repository as a single project', async () => {
    makeRepo(root)
    const scan = await scanProjectGroup(root)
    expect(scan).toMatchObject({ root, rootIsRepo: true, candidates: [] })
    expect(await expandProjectGroup([root])).toBeNull()
  })

  it('finds repositories directly and at depth, while skipping build folders and .gitignore matches', async () => {
    makeRepo(path.join(root, 'api'))
    makeRepo(path.join(root, 'web'))
    makeRepo(path.join(root, 'tools', 'inner'))
    makeRepo(path.join(root, 'node_modules', 'ghost'))
    makeRepo(path.join(root, 'generated', 'ghost'))
    mkdirSync(path.join(root, 'docs'), { recursive: true })
    writeFileSync(path.join(root, '.gitignore'), 'generated/\n')

    const scan = await scanProjectGroup(root)
    expect(scan.rootIsRepo).toBe(false)
    expect(scan.candidates.map((candidate) => candidate.relative)).toEqual(['api', 'web', 'tools/inner'])
    expect(scan.candidates.map((candidate) => candidate.depth)).toEqual([1, 1, 2])
    expect(scan.truncated).toBe(false)
    expect(scan.timedOut).toBe(false)
  })

  it('stops at the depth limit and the repository limit', async () => {
    makeRepo(path.join(root, 'deep', 'one', 'two', 'repo'))
    const shallow = await scanProjectGroup(root, { maxDepth: 3 })
    expect(shallow.candidates).toEqual([])
    const deeper = await scanProjectGroup(root, { maxDepth: 4 })
    expect(deeper.candidates.map((candidate) => candidate.relative)).toEqual(['deep/one/two/repo'])

    makeRepo(path.join(root, 'a'))
    makeRepo(path.join(root, 'b'))
    makeRepo(path.join(root, 'c'))
    const capped = await scanProjectGroup(root, { maxRepos: 2 })
    expect(capped.candidates).toHaveLength(2)
    expect(capped.truncated).toBe(true)
  })

  it('does not list a linked worktree as a second repository', async () => {
    const app = makeRepo(path.join(root, 'app'))
    git(app, 'worktree', 'add', '-q', '-b', 'wt', path.join(root, 'app-wt'))

    const scan = await scanProjectGroup(root)
    expect(scan.candidates.map((candidate) => candidate.path)).toEqual([app])
  })

  it('answers an empty result for a folder that is gone', async () => {
    expect(await scanProjectGroup(path.join(root, 'missing'))).toMatchObject({
      rootIsRepo: false,
      candidates: []
    })
  })
})

describe('project group description', () => {
  let root: string

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-group-')))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reports each repository branch and dirty count, and is a group only with two or more', async () => {
    const api = makeRepo(path.join(root, 'api'))
    const web = makeRepo(path.join(root, 'web'))
    writeFileSync(path.join(web, 'README.md'), 'changed\n')

    const info = await describeProjectGroup(root)
    expect(info.group).toBe(true)
    expect(info.repos.map((repo) => [repo.relative, repo.branch, repo.changes])).toEqual([
      ['api', 'main', 0],
      ['web', 'main', 1]
    ])
    expect(info.repos[0]?.path).toBe(api)
    expect(info.repos[1]?.detached).toBe(false)

    rmSync(web, { recursive: true, force: true })
    const single = await describeProjectGroup(root, undefined)
    expect(single.group).toBe(false)
    expect(single.repos.map((repo) => repo.relative)).toEqual(['api'])
  })
})

describe('project group expansion', () => {
  let root: string

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-group-')))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('uses every member repository for a chat or task opened from the folder', async () => {
    const api = makeRepo(path.join(root, 'api'))
    const web = makeRepo(path.join(root, 'web'))
    expect(await expandProjectGroup([root])).toEqual({ root, repos: [api, web] })
  })

  it('leaves one repository, an explicit list and a single-repo folder unchanged', async () => {
    makeRepo(path.join(root, 'only'))
    expect(await expandProjectGroup([root])).toBeNull()
    expect(await expandProjectGroup([root, path.join(root, 'only')])).toBeNull()
  })

  it('caps the repositories a chat or task may hold', async () => {
    for (let index = 0; index < 12; index++) makeRepo(path.join(root, `repo-${String(index).padStart(2, '0')}`))
    const expanded = await expandProjectGroup([root])
    expect(expanded?.repos).toHaveLength(10)
  })
})

describe('project group storage', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-group-store-')))
    file = path.join(dir, 'antumi.db')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('replaces one root as a whole and persists across reopen', () => {
    const store = new ProjectGroupStore(file)
    store.replace('/code/group', [{ path: '/code/group/api', depth: 1 }, { path: '/code/group/web', depth: 1 }])
    expect(store.members('/code/group')).toEqual([
      { path: '/code/group/api', position: 0, depth: 1 },
      { path: '/code/group/web', position: 1, depth: 1 }
    ])
    store.close()

    const reopened = new ProjectGroupStore(file)
    expect(reopened.members('/code/group').map((repo) => repo.path)).toEqual(['/code/group/api', '/code/group/web'])
    reopened.replace('/code/group', [{ path: '/code/group/api', depth: 1 }])
    expect(reopened.members('/code/group').map((repo) => repo.path)).toEqual(['/code/group/api'])
    reopened.close()
  })

  it('records what a scan found and forgets a repository that is gone', async () => {
    const root = path.join(dir, 'group')
    const api = makeRepo(path.join(root, 'api'))
    const web = makeRepo(path.join(root, 'web'))
    const database = path.join(dir, 'antumi.db')
    const service = new ProjectGroupService(database)

    await service.describe(root)
    const afterScan = new ProjectGroupStore(database)
    expect(afterScan.members(root).map((repo) => repo.path)).toEqual([api, web])
    afterScan.close()

    rmSync(web, { recursive: true, force: true })
    await service.describe(root, undefined, true)
    const afterPrune = new ProjectGroupStore(database)
    expect(afterPrune.members(root).map((repo) => repo.path)).toEqual([api])
    afterPrune.close()
    service.close()
  })

  it('answers from its short cache until asked to rescan', async () => {
    const root = path.join(dir, 'group')
    makeRepo(path.join(root, 'api'))
    const web = makeRepo(path.join(root, 'web'))
    const service = new ProjectGroupService(null)

    const first = await service.describe(root)
    writeFileSync(path.join(web, 'README.md'), 'changed\n')
    const cached = await service.describe(root)
    expect(cached.repos.find((repo) => repo.relative === 'web')?.changes).toBe(0)
    const rescanned = await service.describe(root, undefined, true)
    expect(rescanned.repos.find((repo) => repo.relative === 'web')?.changes).toBe(1)
    expect(first.group).toBe(true)
  })
})
