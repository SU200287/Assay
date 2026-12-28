import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TfsChange, TfsDetection, TfsStatus } from '@antumi/protocol'
import { changedFilesBetween, snapshotWorkspaces, type WorkspaceTfs } from './turn-changes'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const oldTime = new Date(Date.now() - 60_000)

describe('turn workspace changes', () => {
  let root: string
  let repo: string
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-turn-changes-'))
    repo = path.join(root, 'app')
    mkdirSync(path.join(repo, 'src'), { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n')
    writeFileSync(path.join(repo, 'legacy.txt'), 'old\n')
    git('add', '.')
    git('commit', '-q', '-m', 'before the turn')
    writeFileSync(path.join(repo, 'legacy-untracked.txt'), 'old\n')
    // 回合开始前就存在的未提交改动：mtime 早于开始时间，不能被算进这一轮。
    utimesSync(path.join(repo, 'legacy.txt'), oldTime, oldTime)
    utimesSync(path.join(repo, 'legacy-untracked.txt'), oldTime, oldTime)
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('lists files changed during the turn, including script-generated ones', async () => {
    const before = await snapshotWorkspaces([repo], null)
    const startedAt = Date.now()
    await wait(10)
    // 模拟 Agent 通过脚本直接写文件：核心层只看工作区前后快照，不依赖 Write/Edit 工具。
    mkdirSync(path.join(repo, 'Scripts', '2026-12-17'), { recursive: true })
    writeFileSync(
      path.join(repo, 'Scripts', '2026-12-17', 'change.sql'),
      'select 1;\nselect 2;\n'
    )
    writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\nb\n')
    writeFileSync(path.join(repo, 'src', 'a.test.ts'), 'test\n')
    const after = await snapshotWorkspaces([repo], null)

    const files = await changedFilesBetween(before, after, startedAt)
    expect(files.map((file) => file.path)).toEqual([
      'Scripts/2026-12-17/change.sql',
      'src/a.test.ts',
      'src/a.txt'
    ])
    expect(files[0]).toMatchObject({ root: repo, change: 'add', additions: 2, deletions: 0 })
    expect(files[2]).toMatchObject({ change: 'update', additions: 1, deletions: 0 })
  })

  it('includes files the agent committed during the turn', async () => {
    const before = await snapshotWorkspaces([repo], null)
    const startedAt = Date.now()
    await wait(10)
    writeFileSync(path.join(repo, 'committed.txt'), 'one\ntwo\n')
    git('add', 'committed.txt')
    git('commit', '-q', '-m', 'work in the turn')
    const after = await snapshotWorkspaces([repo], null)

    const files = await changedFilesBetween(before, after, startedAt)
    expect(files).toEqual([
      { path: 'committed.txt', root: repo, change: 'add', additions: 2, deletions: 0 }
    ])
  })

  it('lists TFVC pending changes created during the turn and skips ignored or untouched ones', async () => {
    const project = path.join(root, 'tfvc')
    mkdirSync(path.join(project, 'Scripts'), { recursive: true })
    mkdirSync(path.join(project, 'Code', 'Tests', 'Regression'), { recursive: true })
    writeFileSync(path.join(project, 'old.sql'), 'old\n')
    utimesSync(path.join(project, 'old.sql'), oldTime, oldTime)

    const detection: TfsDetection = {
      tfs: true,
      project,
      workspace: null,
      workspaceRoot: null,
      serverPath: null,
      collection: null,
      tfPath: null
    }
    let changes: TfsChange[] = [
      {
        path: 'old.sql',
        localPath: path.join(project, 'old.sql'),
        serverPath: '$/Project/old.sql',
        kind: 'edit',
        raw: 'Edit',
        date: oldTime.getTime(),
        conflict: false,
        ignored: false
      }
    ]
    const tfs: WorkspaceTfs = {
      detect: async () => detection,
      status: async (): Promise<TfsStatus> => ({ detection, changes, rules: [], busy: false })
    }
    const before = await snapshotWorkspaces([project], tfs)
    const startedAt = Date.now()
    await wait(10)
    writeFileSync(path.join(project, 'Scripts', 'delivery.sql'), 'select 1;\nselect 2;\nselect 3;\n')
    writeFileSync(path.join(project, 'Code', 'Tests', 'Regression', 'seed.sql'), 'seed\nseed\n')
    writeFileSync(path.join(project, 'bin.dll'), 'binary')
    changes = [
      ...changes,
      {
        path: 'Scripts/delivery.sql',
        localPath: path.join(project, 'Scripts', 'delivery.sql'),
        serverPath: '$/Project/Scripts/delivery.sql',
        kind: 'add',
        raw: 'Add',
        date: startedAt + 1,
        conflict: false,
        ignored: false
      },
      {
        path: 'Code/Tests/Regression/seed.sql',
        localPath: path.join(project, 'Code', 'Tests', 'Regression', 'seed.sql'),
        serverPath: '$/Project/Code/Tests/Regression/seed.sql',
        kind: 'add',
        raw: 'Add',
        date: startedAt + 1,
        conflict: false,
        ignored: false
      },
      {
        path: 'bin.dll',
        localPath: path.join(project, 'bin.dll'),
        serverPath: '$/Project/bin.dll',
        kind: 'add',
        raw: 'Add',
        date: startedAt + 1,
        conflict: false,
        ignored: true
      }
    ]
    const after = await snapshotWorkspaces([project], tfs)

    const files = await changedFilesBetween(before, after, startedAt)
    expect(files).toEqual([
      { path: 'Code/Tests/Regression/seed.sql', root: project, change: 'add', additions: 2, deletions: 0 },
      { path: 'Scripts/delivery.sql', root: project, change: 'add', additions: 3, deletions: 0 }
    ])
  })

  it('lists SQL scripts hidden by .tfignore as add, update and delete', async () => {
    const project = path.join(root, 'tfvc-ignored')
    mkdirSync(path.join(project, 'Scripts'), { recursive: true })
    mkdirSync(path.join(project, 'Tests', 'Regression'), { recursive: true })
    const oldSql = path.join(project, 'Scripts', 'old.sql')
    const untouchedSql = path.join(project, 'Scripts', 'untouched.sql')
    const removedSql = path.join(project, 'Scripts', 'removed.sql')
    writeFileSync(oldSql, 'select 1;\n')
    writeFileSync(untouchedSql, 'select 0;\n')
    writeFileSync(removedSql, 'select -1;\n')
    utimesSync(oldSql, oldTime, oldTime)
    utimesSync(untouchedSql, oldTime, oldTime)
    utimesSync(removedSql, oldTime, oldTime)

    const detection: TfsDetection = {
      tfs: true,
      project,
      workspace: null,
      workspaceRoot: null,
      serverPath: null,
      collection: null,
      tfPath: null
    }
    let ignored = ['Scripts/old.sql', 'Scripts/untouched.sql', 'Scripts/removed.sql']
    const tfs: WorkspaceTfs = {
      detect: async () => detection,
      status: async (): Promise<TfsStatus> => ({ detection, changes: [], rules: [], busy: false }),
      ignoredFiles: async () => [...ignored]
    }
    const before = await snapshotWorkspaces([project], tfs)
    const startedAt = Date.now()
    await wait(10)
    writeFileSync(oldSql, 'select 1;\nselect 2;\n')
    writeFileSync(path.join(project, 'Scripts', 'delivery.sql'), 'select 3;\n')
    writeFileSync(path.join(project, 'Tests', 'Regression', 'Verify.sql'), 'select 4;\n')
    rmSync(removedSql)
    ignored = ['Scripts/old.sql', 'Scripts/untouched.sql', 'Scripts/delivery.sql', 'Tests/Regression/Verify.sql']
    const after = await snapshotWorkspaces([project], tfs)

    const files = await changedFilesBetween(before, after, startedAt)
    expect(files).toEqual([
      { path: 'Scripts/delivery.sql', root: project, change: 'add', additions: 0, deletions: 0 },
      { path: 'Scripts/old.sql', root: project, change: 'update', additions: 0, deletions: 0 },
      { path: 'Scripts/removed.sql', root: project, change: 'delete', additions: 0, deletions: 0 },
      { path: 'Tests/Regression/Verify.sql', root: project, change: 'add', additions: 0, deletions: 0 }
    ])
  })
})
