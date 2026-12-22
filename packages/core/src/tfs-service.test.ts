import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TfsService, changeKind, detectedServerPaths, isIgnored, parseChangeset, parseStatusXml, parseWorkfold, stripTfDiffHeader } from './tfs-service'
import { TfsSettingsStore } from './tfs-settings'

describe('TFVC parsing', () => {
  it('reads the workspace, collection and every mapping from tf workfold', () => {
    const parsed = parseWorkfold([
      '===============================================================================',
      '工作区  : SKTPC050',
      '集合    : 192.168.2.100\\ProdConnection',
      '工作文件夹:',
      ' $/LeanMES_8_5_7_XJRY: E:\\代码\\星际荣耀\\LeanMES_8_5_7_XJRY',
      ' $/Other: E:\\代码\\Other'
    ].join('\r\n'))
    expect(parsed.workspace).toBe('SKTPC050')
    expect(parsed.collection).toBe('192.168.2.100\\ProdConnection')
    expect(parsed.mappings).toHaveLength(2)
    expect(parsed.mappings[0]?.server).toBe('$/LeanMES_8_5_7_XJRY')
    expect(parsed.mappings[0]?.local).toContain('LeanMES_8_5_7_XJRY')
  })

  it('turns tf status XML into project-relative changes and skips paths outside the project', () => {
    const root = path.resolve('project-status')
    const project = path.join(root, 'repo')
    const xml = [
      '<Status>',
      '  <PendingSet computer="PC" name="WS" owner="DOMAIN\\user">',
      '    <PendingChanges>',
      `      <PendingChange chg="Add Edit Encoding" date="2026-12-10T09:52:39.0000000+08:00" type="File" local="${path.join(project, 'src', 'New.cs')}" item="$/Project/src/New.cs" />`,
      `      <PendingChange chg="Edit" local="${path.join(project, 'bin', 'out.dll')}" item="$/Project/bin/out.dll" />`,
      `      <PendingChange chg="Edit" local="${path.join(root, 'outside.cs')}" item="$/Project/outside.cs" />`,
      '    </PendingChanges>',
      '  </PendingSet>',
      '</Status>'
    ].join('\n')
    const changes = parseStatusXml(xml, project)
    expect(changes).toHaveLength(2)
    expect(changes[0]).toMatchObject({ path: 'bin/out.dll', kind: 'edit', raw: 'Edit' })
    expect(changes[1]).toMatchObject({ path: 'src/New.cs', kind: 'add', raw: 'Add Edit Encoding' })
    expect(changes[1]?.date).toBe(Date.parse('2026-12-10T09:52:39.0000000+08:00'))
  })

  it('names the first change flag and reads the changeset from tf output', () => {
    expect(changeKind('Add Edit Encoding')).toBe('add')
    expect(changeKind('Delete')).toBe('delete')
    expect(changeKind('Rename')).toBe('rename')
    expect(changeKind('Conflict')).toBe('conflict')
    expect(changeKind('Edit')).toBe('edit')
    expect(changeKind('Something else')).toBe('other')
    expect(parseChangeset('已签入变更集 12345')).toBe(12345)
    expect(parseChangeset('Changeset: 42')).toBe(42)
    expect(parseChangeset('nothing here')).toBeNull()
  })

  it('keeps only the unified diff after tf own banner', () => {
    const output = [
      '编辑: E:\\代码\\project\\src\\New.cs',
      '文件: E:\\代码\\project\\src\\New.cs',
      '===================================================================',
      '--- 服务器: $/Project/src/New.cs;C1',
      '+++ 本地: E:\\代码\\project\\src\\New.cs',
      '@@ -1 +1 @@',
      '-old',
      '+new'
    ].join('\r\n')
    expect(stripTfDiffHeader(output)).toBe([
      '--- 服务器: $/Project/src/New.cs;C1',
      '+++ 本地: E:\\代码\\project\\src\\New.cs',
      '@@ -1 +1 @@',
      '-old',
      '+new'
    ].join('\n'))
    expect(stripTfDiffHeader('no unified diff here')).toBe('')
  })

  it('reads only detected server paths from tf status detailed text', () => {
    const output = [
      '-------------------------------------------------------------------------------',
      '检测到的更改:',
      '-------------------------------------------------------------------------------',
      '$/Project/src/New.cs',
      '  用户    : sujing',
      '  更改    : 添加',
      '0 个更改，1 个检测到的更改'
    ].join('\r\n')
    expect(detectedServerPaths(output)).toEqual(['$/Project/src/New.cs'])
    expect(detectedServerPaths('没有检测到的更改')).toEqual([])
  })

  it('matches defaults, path patterns and negations like tfignore', () => {
    expect(isIgnored('src/main.cs', [])).toBe(false)
    expect(isIgnored('src/a.user', ['*.user'])).toBe(true)
    expect(isIgnored('src/bin/Debug/a.dll', ['bin/'])).toBe(true)
    expect(isIgnored('Code/Web/bin/a.js', ['Code/Web/bin/'])).toBe(true)
    expect(isIgnored('Code/Web/app.js', ['Code/Web/bin/'])).toBe(false)
    expect(isIgnored('bin/keep.txt', ['bin/', '!bin/keep.txt'])).toBe(false)
    expect(isIgnored('bin/other.txt', ['bin/', '!bin/keep.txt'])).toBe(true)
    expect(isIgnored('src/deep/a.tmp', ['**/*.tmp'])).toBe(true)
  })
})

describe('TfsService', () => {
  let root: string
  let project: string
  let settings: TfsSettingsStore
  let calls: { file: string; args: string[] }[]
  let runner: (file: string, args: readonly string[], timeout: number) => Promise<{ stdout: Buffer; stderr: Buffer; code: number }>
  let xml: string
  let previewConflict: string | null
  let diffOutput: string | null

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-tfs-'))
    project = path.join(root, 'repo')
    mkdirSync(path.join(project, 'src'), { recursive: true })
    mkdirSync(path.join(project, 'bin'), { recursive: true })
    settings = new TfsSettingsStore(path.join(root, 'antumi.db'))
    calls = []
    previewConflict = null
    diffOutput = null
    xml = [
      '<Status>',
      '  <PendingSet computer="PC" name="WS" owner="DOMAIN\\user">',
      '    <PendingChanges>',
      `      <PendingChange chg="Add Edit Encoding" local="${path.join(project, 'src', 'New.cs')}" item="$/Project/src/New.cs" />`,
      `      <PendingChange chg="Edit" local="${path.join(project, 'bin', 'out.dll')}" item="$/Project/bin/out.dll" />`,
      '    </PendingChanges>',
      '  </PendingSet>',
      '</Status>'
    ].join('\n')
    runner = async (file, args) => {
      calls.push({ file, args: [...args] })
      const command = args[1]
      if (command === 'workfold') {
        return {
          stdout: Buffer.from([
            '===============================================================================',
            '工作区  : SKTPC050',
            '集合    : 192.168.2.100\\ProdConnection',
            '工作文件夹:',
            ` $/Project: ${project}`
          ].join('\r\n')),
          stderr: Buffer.alloc(0),
          code: 0
        }
      }
      if (command === 'status') {
        if (args.includes('/format:detailed')) {
          return {
            stdout: Buffer.from([
              '-------------------------------------------------------------------------------',
              '检测到的更改:',
              '-------------------------------------------------------------------------------',
              '$/Project/src/New.cs',
              '  用户    : sujing',
              '  更改    : 添加',
              '$/Project/src/Other.cs',
              '  用户    : sujing',
              '  更改    : 添加',
              '0 个更改，2 个检测到的更改'
            ].join('\r\n')),
            stderr: Buffer.alloc(0),
            code: 0
          }
        }
        return { stdout: Buffer.from(xml), stderr: Buffer.alloc(0), code: 0 }
      }
      if (command === 'get') return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), code: 0 }
      if (command === 'undo') return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), code: 0 }
      if (command === 'resolve') {
        if (args.includes('/preview') && previewConflict) {
          return { stdout: Buffer.from(`冲突:\n${previewConflict}`), stderr: Buffer.alloc(0), code: 0 }
        }
        return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), code: 0 }
      }
      if (command === 'diff') {
        const output = diffOutput ?? [
          '编辑: E:\\代码\\project\\src\\New.cs',
          '===================================================================',
          '--- 服务器: $/Project/src/New.cs;C1',
          '+++ 本地: E:\\代码\\project\\src\\New.cs',
          '@@ -1 +1 @@',
          '-old',
          '+new'
        ].join('\r\n')
        return { stdout: Buffer.from(output), stderr: Buffer.alloc(0), code: 0 }
      }
      if (command === 'add' || command === 'checkin') {
        return { stdout: Buffer.from('已签入变更集 12345'), stderr: Buffer.alloc(0), code: 0 }
      }
      return { stdout: Buffer.alloc(0), stderr: Buffer.from('unexpected command'), code: 1 }
    }
  })

  afterEach(() => {
    settings.close()
    rmSync(root, { recursive: true, force: true })
  })

  const service = () => new TfsService(settings, () => {}, {
    runner, tfPath: 'tf.exe', platform: 'win32'
  })

  it('detects the nearest mapping and scopes status to the project', async () => {
    const tfs = service()
    const detection = await tfs.detect(project)
    expect(detection).toMatchObject({
      tfs: true,
      workspace: 'SKTPC050',
      workspaceRoot: project,
      serverPath: '$/Project',
      collection: '192.168.2.100\\ProdConnection'
    })
    const status = await tfs.status(project)
    expect(status.changes.map((change) => change.path)).toEqual(['bin/out.dll', 'src/New.cs'])
    expect(status.changes.find((change) => change.path === 'bin/out.dll')?.ignored).toBe(true)
    expect(status.changes.find((change) => change.path === 'src/New.cs')?.ignored).toBe(false)
    expect(calls.some((call) => call.args.includes('/format:xml'))).toBe(true)
  })

  it('does not cache a failed workfold detection forever', async () => {
    let failing = true
    const base = runner
    const tfs = new TfsService(settings, () => {}, {
      tfPath: 'tf.exe',
      platform: 'win32',
      runner: async (file, args, timeout) => {
        if (args[1] === 'workfold' && failing) {
          return { stdout: Buffer.alloc(0), stderr: Buffer.from('temporary failure'), code: 1 }
        }
        return base(file, args, timeout)
      }
    })
    expect((await tfs.detect(project)).tfs).toBe(false)
    failing = false
    // 显式重新探测不被短暂的未命中缓存挡住。
    expect((await tfs.detect(project, true)).tfs).toBe(true)
  })

  it('leaves a Git checkout to the Git path', async () => {
    mkdirSync(path.join(project, '.git'))
    const detection = await service().detect(project)
    expect(detection.tfs).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('marks a pending change as a conflict from tf resolve /preview', async () => {
    previewConflict = path.join(project, 'src', 'New.cs')
    const status = await service().status(project)
    const conflicted = status.changes.find((change) => change.path === 'src/New.cs')
    expect(conflicted?.conflict).toBe(true)
    expect(status.changes.find((change) => change.path === 'bin/out.dll')?.conflict).toBe(false)
    expect(calls.some((call) => call.args.includes('/preview'))).toBe(true)
  })

  it('reads and writes the project .tfignore, applying it to status', async () => {
    const tfs = service()
    const missing = await tfs.ignoreFile(project)
    expect(missing.exists).toBe(false)
    expect(missing.path.endsWith('.tfignore')).toBe(true)

    const written = await tfs.writeIgnoreFile(project, 'src/\n')
    expect(written).toMatchObject({ exists: true, text: 'src/\n' })
    expect((await tfs.ignoreFile(project)).text).toBe('src/\n')

    const status = await tfs.status(project)
    expect(status.changes.find((change) => change.path === 'src/New.cs')?.ignored).toBe(true)
  })

  it('appends a file or folder rule from the pending tree and deduplicates it', async () => {
    const tfs = service()
    const file = await tfs.addIgnore(project, 'src/New.cs', false)
    expect(file).toMatchObject({ rule: 'src/New.cs', added: true })
    expect(file.file.text).toContain('src/New.cs')

    const again = await tfs.addIgnore(project, 'src/New.cs', false)
    expect(again.added).toBe(false)

    const folder = await tfs.addIgnore(project, 'src', true)
    expect(folder.rule).toBe('src/')
    expect(folder.file.text).toContain('src/\n')

    const status = await tfs.status(project)
    expect(status.changes.find((change) => change.path === 'src/New.cs')?.ignored).toBe(true)
  })

  it('adds only paths the ignore rules allow', async () => {
    const tfs = service()
    const result = await tfs.add(project, ['src/New.cs', 'bin/out.dll'])
    expect(result.added).toEqual(['src/New.cs'])
    const adds = calls.filter((call) => call.args[1] === 'add')
    expect(adds).toHaveLength(1)
    expect(adds[0]?.args).toEqual(['vc', 'add', path.join(project, 'src', 'New.cs'), '/noprompt'])
  })

  it('scans detected changes and adds the unignored ones', async () => {
    const tfs = service()
    const result = await tfs.scan(project)
    expect(result.added).toEqual(['src/New.cs', 'src/Other.cs'])
    const add = calls.find((call) => call.args[1] === 'add')
    expect(add?.args).toEqual([
      'vc', 'add',
      path.join(project, 'src', 'New.cs'),
      path.join(project, 'src', 'Other.cs'),
      '/noprompt'
    ])
  })

  it('checks in the selected files in one command and reads the changeset', async () => {
    const tfs = service()
    const result = await tfs.checkin(project, ['src/New.cs'], '修复订单')
    expect(result.changeset).toBe(12345)
    const checkin = calls.find((call) => call.args[1] === 'checkin')
    expect(checkin?.args).toEqual(['vc', 'checkin', path.join(project, 'src', 'New.cs'), '/noprompt', '/comment:修复订单'])
  })

  it('passes a multiline check-in comment through a file', async () => {
    const tfs = service()
    await tfs.checkin(project, ['src/New.cs'], '第一行\n第二行')
    const checkin = calls.find((call) => call.args[1] === 'checkin')
    const comment = checkin?.args.find((argument) => argument.startsWith('/comment:'))
    expect(comment?.startsWith('/comment:@')).toBe(true)
    expect(comment).not.toContain('\n')
  })

  it('pulls latest without autoresolve and returns the refreshed status', async () => {
    const tfs = service()
    const next = await tfs.get(project)
    expect(next.changes.map((change) => change.path)).toEqual(['bin/out.dll', 'src/New.cs'])
    const get = calls.find((call) => call.args[1] === 'get')
    expect(get?.args).toEqual(['vc', 'get', project, '/recursive', '/noprompt', '/noautoresolve'])
  })

  it('resolves a conflict with the picked strategy', async () => {
    const tfs = service()
    const next = await tfs.resolve(project, ['src/New.cs'], 'auto')
    expect(next.detection.tfs).toBe(true)
    const resolve = calls.find((call) => call.args[1] === 'resolve')
    expect(resolve?.args).toEqual(['vc', 'resolve', path.join(project, 'src', 'New.cs'), '/auto:AutoMerge', '/recursive', '/noprompt'])
  })

  it('reads a unified diff for one file', async () => {
    const tfs = service()
    const result = await tfs.diff(project, 'src/New.cs')
    expect(result.truncated).toBe(false)
    expect(result.diff.startsWith('--- 服务器:')).toBe(true)
    expect(result.diff).toContain('@@ -1 +1 @@')
    const diff = calls.find((call) => call.args[1] === 'diff')
    expect(diff?.args).toEqual(['vc', 'diff', path.join(project, 'src', 'New.cs'), '/format:Unified', '/noprompt'])
  })

  it('explains an empty diff when local content matches the server', async () => {
    diffOutput = '编辑: E:\\代码\\project\\src\\New.cs\r\n'
    const result = await service().diff(project, 'src/New.cs')
    expect(result).toEqual({ diff: '', truncated: false, emptyReason: 'identical' })
  })

  it('marks a binary file whose diff tf cannot show as text', async () => {
    diffOutput = '编辑: E:\\代码\\project\\src\\New.cs\r\n文件: New.cs 是二进制文件。\r\n'
    const result = await service().diff(project, 'src/New.cs')
    expect(result).toEqual({ diff: '', truncated: false, emptyReason: 'binary' })
  })

  it('diffs a folder recursively', async () => {
    const tfs = service()
    await tfs.diff(project, 'src', true)
    const diff = calls.find((call) => call.args[1] === 'diff')
    expect(diff?.args).toEqual(['vc', 'diff', path.join(project, 'src'), '/recursive', '/format:Unified', '/noprompt'])
  })

  it('undoes a file or a folder recursively', async () => {
    const tfs = service()
    await expect(tfs.undo(project, 'src', true)).resolves.toBeUndefined()
    const undo = calls.find((call) => call.args[1] === 'undo')
    expect(undo?.args).toEqual(['vc', 'undo', path.join(project, 'src'), '/recursive', '/noprompt'])
  })

  it('refuses a path outside the project', async () => {
    const tfs = service()
    await expect(tfs.checkin(project, ['../outside.cs'], 'x')).rejects.toMatchObject({ reason: 'tfs-file-outside' })
  })

  it('runs a manual operation before queued background work in the same workspace', async () => {
    let releaseStatus: () => void = () => {}
    const statusGate = new Promise<void>((resolve) => {
      releaseStatus = resolve
    })
    let firstStatusStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      firstStatusStarted = resolve
    })
    const order: string[] = []
    let statusCalls = 0
    const base = runner
    const tfs = new TfsService(settings, () => {}, {
      tfPath: 'tf.exe',
      platform: 'win32',
      runner: async (file, args, timeout) => {
        const command = args[1]
        if (command === 'status') {
          statusCalls += 1
          order.push(`status-${statusCalls}`)
          if (statusCalls === 1) {
            firstStatusStarted()
            await statusGate
          }
        } else if (command === 'get') {
          order.push('get')
        }
        return base(file, args, timeout)
      }
    })

    const running = tfs.status(project, true)
    await started
    const queuedBackground = tfs.status(project, true)
    const manual = tfs.get(project)
    releaseStatus()
    await Promise.all([running, queuedBackground, manual])
    // status-2 是手动 get 自己读状态；排在它后面的 status-3 才是排队中的后台刷新。
    expect(order).toEqual(['status-1', 'get', 'status-2', 'status-3'])
  })

  it('allows several sessions in the same TFVC project and watches it', async () => {
    const tfs = service()
    await expect(tfs.guardTask('current', [project])).resolves.toBeUndefined()
    tfs.close()
  })
})
