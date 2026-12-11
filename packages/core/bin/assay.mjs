#!/usr/bin/env node
// A small control surface outside the app: read core's state, and create or move chats and tasks.
// It speaks the same loopback RPC as the desktop client, with the token from core.json.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { connect as connectTcp } from 'node:net'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import WebSocket from 'ws'

const PROTOCOL_VERSION = 20
// 协议规定客户端在 hello 里声明能读的扩展数据；不声明时 core 会过滤掉 GitLab 的 PR 链接。
const PROTOCOL_READS = ['pull-requests-gitlab']

async function readEndpoint() {
  const home = process.env.ANTUMI_HOME ?? join(homedir(), '.workbench')
  const endpoint = JSON.parse(await readFile(join(home, 'core.json'), 'utf8'))
  return { ...endpoint, home }
}

function connect(endpoint) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${endpoint.port}/?token=${encodeURIComponent(endpoint.token)}`)
    let sequence = 0
    const waiting = new Map()
    const call = (method, params = {}) =>
      new Promise((done, fail) => {
        const id = ++sequence
        waiting.set(id, { done, fail })
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      })
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw))
      const waiter = waiting.get(message.id)
      if (!waiter) return
      waiting.delete(message.id)
      if (message.error) waiter.fail(new Error(message.error.message ?? 'RPC failed'))
      else waiter.done(message.result)
    })
    socket.on('error', reject)
    socket.on('open', async () => {
      try {
        const hello = await call('system.hello', { protocolVersion: PROTOCOL_VERSION, reads: PROTOCOL_READS })
        if (hello.protocolVersion !== PROTOCOL_VERSION) {
          throw new Error(`protocol mismatch: cli ${PROTOCOL_VERSION}, core ${hello.protocolVersion}`)
        }
        resolve({ call, close: () => socket.close(), hello })
      } catch (error) {
        socket.close()
        reject(error)
      }
    })
  })
}

function usage() {
  console.log(`assay — 控制正在运行的 Assay core

  assay export [--out <目录>] [--full]
  assay import <目录> --yes [--force]
  assay diagnostics
  assay status
  assay chats [--all]
  assay chats new --agent <kind> --project <path> [--title <title>] [--text <text>]
  assay chats stop <conversationId>
  assay tasks
  assay tasks create --project <path> --title <title> [--details <details>] [--agent <kind>]
  assay tasks start <taskId>
  assay tasks accept <taskId>
  assay tasks return <taskId> [--reason <reason>]
  assay queue <conversationId>
  assay queue cancel <conversationId> [--ref <ref>]
  assay queue move <conversationId> <ref> up|down
  assay prs <taskId>
  assay prs create <taskId> --title <title> --base <branch> [--body <body>] [--draft] [--repo <path>]
  assay prs merge <taskId> --repo <path> --method squash|merge|rebase --head <sha>
  assay send <conversationId> <text>

环境变量 ANTUMI_HOME 可指向别的 core 目录。`)
}

// 只负责把命令行里的 --name value 拆出来；是否允许某个操作仍由 core 判断。
function parseFlags(args) {
  const flags = {}
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (!arg.startsWith('--')) continue
    const name = arg.slice(2)
    const value = args[index + 1]
    if (value === undefined || value.startsWith('--')) {
      flags[name] = true
      continue
    }
    flags[name] = value
    index += 1
  }
  return flags
}

function flagValue(flags, name) {
  const value = flags[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`--${name} 需要一个值`)
  return value
}

function requiredFlag(flags, name, hint) {
  const value = flagValue(flags, name)
  if (value === undefined || !value.trim()) throw new Error(hint)
  return value.trim()
}

// 可选的短值参数：给了就不能是空串，没给就返回 undefined。
function optionalFlag(flags, name, hint) {
  const value = flagValue(flags, name)
  if (value === undefined) return undefined
  if (!value.trim()) throw new Error(hint)
  return value.trim()
}

const MERGE_METHODS = ['squash', 'merge', 'rebase']
const COMMIT_SHA = /^[0-9a-f]{40}$/

// PR 列表和创建、合并都用同一份摘要，方便命令行直接对照。
function pullRequestSummary(link) {
  return {
    number: link.number,
    url: link.url,
    headBranch: link.headBranch,
    base: link.base,
    state: link.status?.state ?? null,
    draft: link.status?.draft ?? null
  }
}

// blocker 是 core 的判断；这里只负责把它变成人能读懂的提示。
function blockerLabel(eligibility) {
  if (eligibility.blocker === 'existing-pr' && eligibility.existing) {
    return `existing-pr #${eligibility.existing.number} ${eligibility.existing.url}`
  }
  return eligibility.blocker
}

// 一个任务可能有多个仓库；只在 core 判定可创建（blocker 为空）的仓库里选。
function pickEligibility(list, repoPath) {
  if (repoPath !== undefined) {
    const found = list.find((entry) => entry.repoPath === repoPath)
    if (!found) throw new Error(`任务没有仓库 ${repoPath}`)
    return found
  }
  const eligible = list.filter((entry) => entry.blocker === null)
  if (eligible.length === 1) return eligible[0]
  if (eligible.length === 0) {
    throw new Error(
      `没有可以创建 PR 的仓库：${list.map((entry) => `${entry.repoPath}（${blockerLabel(entry)}）`).join('；')}`
    )
  }
  throw new Error(`多个仓库都可以创建 PR，请用 --repo 指定：${eligible.map((entry) => entry.repoPath).join('，')}`)
}

// state 是每个阶段一条、不进入对话流的聊天项；队列以最新阶段的那条为准。
async function readQueue(client, conversationId) {
  const page = await client.call('conversations.watchChat', { id: conversationId })
  const states = page.items.filter((item) => item.kind === 'state')
  const state = states[states.length - 1]
  const queue = Array.isArray(state?.queue) ? state.queue : []
  return {
    conversationId,
    queue: queue.map((entry) => ({
      ref: entry.ref,
      text: entry.text,
      held: entry.held === true,
      images: Array.isArray(entry.images) ? entry.images.map((image) => image.id) : [],
      references: entry.references ?? []
    })),
    // 旧 core 只给第一条排队消息；新 core 同时给全量 queue。
    queued: state?.queued ?? null
  }
}

// 导出/导入只处理本机数据，不经过 core：导出可以在 core 运行时做，导入必须先停 core。
const DATA_FILES = [
  'chat-settings.json',
  'sources.json',
  'credentials.json',
  'mcp-servers.json',
  'model-providers.json',
  'agent-accounts.json',
  'project-trust.json',
  'awake.json',
  'worktree-roots.json'
]
const DATA_DIRS = ['sessions', 'attachments', 'agent-accounts']
const EXPORT_FILES = new Set(['antumi.db', ...DATA_FILES])
const EXPORT_FORMAT = 'assay-export'
const EXPORT_FORMAT_VERSION = 1

function assayHome() {
  return process.env.ANTUMI_HOME ?? join(homedir(), '.workbench')
}

function sqliteLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`
}

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function fileRecord(file, path) {
  const info = await stat(file)
  return { path, bytes: info.size, sha256: await sha256(file) }
}

function quickCheck(db) {
  const problem = db.prepare('PRAGMA quick_check').all().find((row) => row.quick_check !== 'ok')
  if (problem) throw new Error(`数据库检查失败：${problem.quick_check}`)
}

async function directoryRecord(dir, path) {
  let files = 0
  let bytes = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const child = await directoryRecord(full, path)
      files += child.files
      bytes += child.bytes
    } else if (entry.isFile()) {
      files += 1
      bytes += (await stat(full)).size
    }
  }
  return { path, files, bytes }
}

async function exportData(args) {
  const flags = parseFlags(args)
  const home = assayHome()
  const source = join(home, 'antumi.db')
  if (!(await stat(source).catch(() => null))?.isFile()) throw new Error(`没有找到 ${source}`)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const out = resolve(flagValue(flags, 'out') ?? join(process.cwd(), `assay-export-${stamp}`))
  const existing = await stat(out).catch(() => null)
  if (existing) {
    if (!existing.isDirectory()) throw new Error(`${out} 不是目录`)
    if ((await readdir(out)).length > 0) throw new Error(`${out} 不是空目录，请换一个位置`)
  } else {
    await mkdir(out, { recursive: true, mode: 0o700 })
  }

  const db = new DatabaseSync(source)
  let userVersion
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    quickCheck(db)
    userVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    db.exec(`VACUUM INTO ${sqliteLiteral(join(out, 'antumi.db'))}`)
  } finally {
    db.close()
  }

  const copy = new DatabaseSync(join(out, 'antumi.db'), { readOnly: true })
  try {
    quickCheck(copy)
  } finally {
    copy.close()
  }
  await chmod(join(out, 'antumi.db'), 0o600)

  const files = []
  for (const name of DATA_FILES) {
    const file = join(home, name)
    if (!(await stat(file).catch(() => null))?.isFile()) continue
    await copyFile(file, join(out, name))
    await chmod(join(out, name), 0o600)
    files.push(await fileRecord(join(out, name), name))
  }

  // 会话日志是聊天内容本体，默认一起导出；附件和账号目录可能很大，放在 --full。
  const dirs = ['sessions', ...(args.includes('--full') ? ['attachments', 'agent-accounts'] : [])]
  const directories = []
  for (const name of dirs) {
    const dir = join(home, name)
    if (!(await stat(dir).catch(() => null))?.isDirectory()) continue
    await cp(dir, join(out, name), { recursive: true })
    directories.push(await directoryRecord(join(out, name), name))
  }

  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const database = await fileRecord(join(out, 'antumi.db'), 'antumi.db')
  const manifest = {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    createdAt: Date.now(),
    appVersion: pkg.version,
    protocolVersion: PROTOCOL_VERSION,
    database: { file: 'antumi.db', bytes: database.bytes, sha256: database.sha256, userVersion },
    files,
    directories
  }
  await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  console.log(`已导出到 ${out}`)
  console.log(`antumi.db user_version=${userVersion}，配置 ${files.length} 个，目录 ${directories.map((entry) => entry.path).join('、') || '无'}`)
}

async function coreIsRunning(home) {
  const text = await readFile(join(home, 'core.json'), 'utf8').catch(() => null)
  if (!text) return false
  let endpoint
  try {
    endpoint = JSON.parse(text)
  } catch {
    return false
  }
  if (!Number.isInteger(endpoint.port)) return false
  return await new Promise((done) => {
    const socket = connectTcp({ host: '127.0.0.1', port: endpoint.port })
    let settled = false
    const finish = (running) => {
      if (settled) return
      settled = true
      socket.destroy()
      done(running)
    }
    socket.setTimeout(500)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

async function readExport(dir) {
  const text = await readFile(join(dir, 'manifest.json'), 'utf8').catch(() => null)
  if (!text) throw new Error(`${dir} 不是 Assay 导出目录（缺少 manifest.json）`)
  let manifest
  try {
    manifest = JSON.parse(text)
  } catch {
    throw new Error('manifest.json 不是有效的 JSON')
  }
  if (manifest?.format !== EXPORT_FORMAT || manifest.formatVersion !== EXPORT_FORMAT_VERSION) throw new Error('不支持的导出格式')
  if (!Number.isInteger(manifest.protocolVersion)) throw new Error('导出清单缺少协议版本')
  const database = manifest.database
  if (
    !database || database.file !== 'antumi.db'
    || !Number.isInteger(database.bytes) || typeof database.sha256 !== 'string'
    || !Number.isInteger(database.userVersion) || database.userVersion < 0
  ) {
    throw new Error('导出清单的数据库信息无效')
  }
  if (!Array.isArray(manifest.files)) throw new Error('导出清单缺少文件列表')
  for (const record of manifest.files) {
    if (!EXPORT_FILES.has(record.path) || record.path === 'antumi.db') throw new Error(`不支持的导出文件：${record.path}`)
    if (!Number.isInteger(record.bytes) || typeof record.sha256 !== 'string') throw new Error(`导出清单的 ${record.path} 无效`)
  }
  if (!Array.isArray(manifest.directories)) throw new Error('导出清单缺少目录列表')
  for (const record of manifest.directories) {
    if (!DATA_DIRS.includes(record.path)) throw new Error(`不支持的导出目录：${record.path}`)
    if (!Number.isInteger(record.files) || !Number.isInteger(record.bytes)) throw new Error(`导出清单的 ${record.path} 无效`)
  }
  return manifest
}

async function verifyExportFile(dir, record) {
  const file = join(dir, record.path)
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw new Error(`导出缺少 ${record.path}`)
  if (info.size !== record.bytes) throw new Error(`${record.path} 大小不一致`)
  if (await sha256(file) !== record.sha256) throw new Error(`${record.path} 校验失败`)
}

async function importData(args) {
  if (!args.includes('--yes')) throw new Error('导入会替换当前数据；确认后加 --yes 再执行')
  const sourceArg = args.find((arg) => !arg.startsWith('--'))
  if (!sourceArg) throw new Error('用法：assay import <导出目录> --yes [--force]')
  const force = args.includes('--force')
  const home = assayHome()
  if (await coreIsRunning(home)) throw new Error('Assay/core 正在运行；请先完全退出再导入')
  const source = resolve(sourceArg)
  const manifest = await readExport(source)
  if (manifest.protocolVersion > PROTOCOL_VERSION && !force) {
    throw new Error(`导出由更新的 Assay 生成（协议 ${manifest.protocolVersion}，当前 ${PROTOCOL_VERSION}）；升级后再导入，或加 --force`)
  }

  await verifyExportFile(source, { path: 'antumi.db', bytes: manifest.database.bytes, sha256: manifest.database.sha256 })
  for (const record of manifest.files) await verifyExportFile(source, record)
  for (const record of manifest.directories) {
    const actual = await directoryRecord(join(source, record.path), record.path)
    if (actual.files !== record.files || actual.bytes !== record.bytes) throw new Error(`${record.path} 与清单不一致`)
  }

  const importedDb = join(source, 'antumi.db')
  const imported = new DatabaseSync(importedDb, { readOnly: true })
  let importedVersion
  try {
    quickCheck(imported)
    importedVersion = Number(imported.prepare('PRAGMA user_version').get()?.user_version ?? 0)
  } finally {
    imported.close()
  }
  if (importedVersion !== manifest.database.userVersion) throw new Error('导出清单与数据库版本不一致')

  const currentDb = join(home, 'antumi.db')
  const currentInfo = await stat(currentDb).catch(() => null)
  if (currentInfo?.isFile() && !force) {
    const current = new DatabaseSync(currentDb, { readOnly: true })
    try {
      const currentVersion = Number(current.prepare('PRAGMA user_version').get()?.user_version ?? 0)
      if (importedVersion > currentVersion) throw new Error(`导出的数据库版本 ${importedVersion} 比当前 ${currentVersion} 新；升级后再导入，或加 --force`)
    } finally {
      current.close()
    }
  }

  await mkdir(home, { recursive: true, mode: 0o700 })
  const backup = join(home, 'backups', `pre-import-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  await mkdir(backup, { recursive: true, mode: 0o700 })
  try {
    if (currentInfo?.isFile()) {
      const current = new DatabaseSync(currentDb)
      try {
        current.exec(`VACUUM INTO ${sqliteLiteral(join(backup, 'antumi.db'))}`)
      } finally {
        current.close()
      }
    }
    for (const name of DATA_FILES) {
      const file = join(home, name)
      if ((await stat(file).catch(() => null))?.isFile()) await copyFile(file, join(backup, name))
    }
    for (const record of manifest.directories) {
      const target = join(home, record.path)
      if ((await stat(target).catch(() => null))?.isDirectory()) await rename(target, join(backup, basename(target)))
      await cp(join(source, record.path), target, { recursive: true })
    }

    for (const suffix of ['', '-wal', '-shm']) await rm(`${currentDb}${suffix}`, { force: true })
    await copyFile(importedDb, `${currentDb}.importing`)
    const copied = new DatabaseSync(`${currentDb}.importing`, { readOnly: true })
    try {
      quickCheck(copied)
    } finally {
      copied.close()
    }
    await chmod(`${currentDb}.importing`, 0o600)
    await rename(`${currentDb}.importing`, currentDb)
    for (const record of manifest.files) {
      const target = join(home, record.path)
      const temporary = `${target}.importing`
      await copyFile(join(source, record.path), temporary)
      await chmod(temporary, 0o600)
      await rename(temporary, target)
    }
  } catch (error) {
    throw new Error(`导入失败；导入前的数据在 ${backup}：${error instanceof Error ? error.message : String(error)}`)
  }

  console.log(`已导入 ${source}`)
  console.log(`导入前的数据保存在 ${backup}`)
  console.log('启动 Assay；core 会先检查并再备份一次。')
}

const [command, ...args] = process.argv.slice(2)
if (!command || command === '-h' || command === '--help') {
  usage()
  process.exit(0)
}

if (command === 'export' || command === 'import') {
  try {
    if (command === 'export') await exportData(args)
    else await importData(args)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  process.exit(0)
}

try {
  const endpoint = await readEndpoint()
  const client = await connect(endpoint)
  try {
    if (command === 'diagnostics') {
      const result = await client.call('diagnostics.export', {})
      console.log(result.path)
    } else if (command === 'status') {
      console.log(
        JSON.stringify(
          {
            core: { port: endpoint.port, pid: endpoint.pid, version: endpoint.version, protocolVersion: endpoint.protocolVersion, home: endpoint.home },
            hello: client.hello
          },
          null,
          2
        )
      )
    } else if (command === 'chats') {
      const sub = args[0]
      if (sub === 'new') {
        const flags = parseFlags(args.slice(1))
        const hint = '用法：assay chats new --agent <kind> --project <path> [--title <title>] [--text <text>]'
        const agent = requiredFlag(flags, 'agent', hint)
        const project = requiredFlag(flags, 'project', hint)
        const title = flagValue(flags, 'title')
        const text = flagValue(flags, 'text')
        if (title !== undefined && !title.trim()) throw new Error(hint)
        if (text !== undefined && !text.trim()) throw new Error(hint)
        // 先建一个不启动 Agent 的会话，避免仅创建就占用一个进程；规则全在 core。
        let chat = await client.call('conversations.create', {
          agent,
          projectPaths: [project],
          allowBypass: false,
          deferStart: true
        })
        if (title !== undefined) {
          chat = await client.call('conversations.rename', { id: chat.id, title })
        }
        if (text !== undefined) {
          // 与桌面端首条消息一致：先让 core 启动 Agent，再把消息交给它。
          await client.call('conversations.continue', { id: chat.id, allowBypass: false })
          await client.call('conversations.send', { id: chat.id, text })
        }
        console.log(JSON.stringify({ id: chat.id, title: chat.title, agent: chat.agent, sent: text !== undefined }, null, 2))
      } else if (sub === 'stop') {
        const id = args[1]
        if (!id) throw new Error('用法：assay chats stop <conversationId>')
        const stopped = await client.call('conversations.stop', { id })
        console.log(JSON.stringify({ stopped: true, id: stopped.id, title: stopped.title }, null, 2))
      } else {
        const list = await client.call('conversations.list', { includeTasks: true })
        console.log(
          list
            .filter((each) => args.includes('--all') || !each.archived)
            .map((each) => `${each.id}  ${each.title}`)
            .join('\n')
        )
      }
    } else if (command === 'tasks') {
      const sub = args[0]
      if (sub === 'create') {
        const flags = parseFlags(args.slice(1))
        const hint = '用法：assay tasks create --project <path> --title <title> [--details <details>] [--agent <kind>]'
        const project = requiredFlag(flags, 'project', hint)
        const title = requiredFlag(flags, 'title', hint)
        const details = flagValue(flags, 'details')
        const agent = flagValue(flags, 'agent')
        // 只组装参数；repos、状态和智能体是否可用都由 core 校验。
        const task = await client.call('tasks.create', {
          title,
          repos: [project],
          ...(details !== undefined ? { details } : {}),
          ...(agent !== undefined ? { agent } : {})
        })
        console.log(JSON.stringify({ id: task.id, title: task.title, status: task.status, repos: task.repos.map((repo) => repo.path) }, null, 2))
      } else if (sub === 'start') {
        const id = args[1]
        if (!id) throw new Error('用法：assay tasks start <taskId>')
        const task = await client.call('tasks.start', { id })
        console.log(JSON.stringify({ id: task.id, title: task.title, status: task.status }, null, 2))
      } else if (sub === 'accept') {
        const id = args[1]
        if (!id) throw new Error('用法：assay tasks accept <taskId>')
        // 接受即用户确认完成；core 会按 manualMoves 拒绝不允许的状态迁移。
        const task = await client.call('tasks.move', { id, status: 'done' })
        console.log(JSON.stringify({ id: task.id, title: task.title, status: task.status }, null, 2))
      } else if (sub === 'return') {
        const id = args[1]
        if (!id) throw new Error('用法：assay tasks return <taskId> [--reason <reason>]')
        const reason = flagValue(parseFlags(args.slice(2)), 'reason')
        const task = await client.call('tasks.redo', { id, ...(reason !== undefined ? { reason } : {}) })
        console.log(JSON.stringify({ id: task.id, title: task.title, status: task.status }, null, 2))
      } else {
        const list = await client.call('tasks.list', {})
        console.log(
          list.map((task) => `${task.id}  [${task.status}]  ${task.title}`).join('\n')
        )
      }
    } else if (command === 'queue') {
      const sub = args[0]
      if (sub === 'cancel') {
        const id = args[1]
        const hint = '用法：assay queue cancel <conversationId> [--ref <ref>]'
        if (!id) throw new Error(hint)
        const ref = optionalFlag(parseFlags(args.slice(2)), 'ref', hint)
        // 不带 ref 时由 core 丢掉全部排队消息；是否允许仍由 core 判断。
        await client.call('conversations.cancelQueued', { id, ...(ref !== undefined ? { ref } : {}) })
        console.log(JSON.stringify({ conversationId: id, cancelled: ref ?? 'all' }, null, 2))
      } else if (sub === 'move') {
        const [id, ref, direction] = args.slice(1)
        if (!id || !ref || (direction !== 'up' && direction !== 'down')) {
          throw new Error('用法：assay queue move <conversationId> <ref> up|down')
        }
        await client.call('conversations.moveQueued', { id, ref, direction })
        console.log(JSON.stringify({ conversationId: id, moved: ref, direction }, null, 2))
      } else {
        const id = sub
        if (!id) throw new Error('用法：assay queue <conversationId>')
        console.log(JSON.stringify(await readQueue(client, id), null, 2))
      }
    } else if (command === 'prs') {
      const sub = args[0]
      if (sub === 'create') {
        const taskId = args[1]
        const hint = '用法：assay prs create <taskId> --title <title> --base <branch> [--body <body>] [--draft] [--repo <path>]'
        if (!taskId) throw new Error(hint)
        const flags = parseFlags(args.slice(2))
        const title = requiredFlag(flags, 'title', hint)
        const base = requiredFlag(flags, 'base', hint)
        const body = flagValue(flags, 'body')
        const repoPath = optionalFlag(flags, 'repo', hint)
        // 协议上限，先给出清晰提示，具体能否创建仍由 core 判断。
        if (title.length > 256) throw new Error('--title 最多 256 个字符')
        if (base.length > 500) throw new Error('--base 最多 500 个字符')
        if (body !== undefined && body.length > 65_536) throw new Error('--body 最多 65536 个字符')
        const checks = await client.call('pullRequests.check', {
          taskId,
          ...(repoPath !== undefined ? { repoPath } : {})
        })
        const eligibility = pickEligibility(checks, repoPath)
        if (eligibility.blocker !== null) {
          throw new Error(`无法创建 PR（${eligibility.repoPath}）：${blockerLabel(eligibility)}`)
        }
        if (!eligibility.headBranch) throw new Error(`无法创建 PR（${eligibility.repoPath}）：core 没有给出分支`)
        // 与桌面端一致：先让 core 生成草稿补全正文；标题始终以用户给的为准。
        const draft = await client.call('pullRequests.draft', {
          taskId,
          repoPath: eligibility.repoPath,
          base
        })
        const link = await client.call('pullRequests.create', {
          taskId,
          repoPath: eligibility.repoPath,
          base,
          title,
          body: body !== undefined ? body : (draft.body ?? ''),
          // 项目配置要求草稿时，core 的 check 会给出 draftDefault。
          draft: flags.draft === true || eligibility.draftDefault === true,
          from: eligibility.headBranch
        })
        console.log(JSON.stringify(pullRequestSummary(link), null, 2))
      } else if (sub === 'merge') {
        const taskId = args[1]
        const hint = '用法：assay prs merge <taskId> --repo <path> --method squash|merge|rebase --head <sha>'
        if (!taskId) throw new Error(hint)
        const flags = parseFlags(args.slice(2))
        const repoPath = requiredFlag(flags, 'repo', hint)
        const method = requiredFlag(flags, 'method', hint)
        const head = requiredFlag(flags, 'head', hint)
        if (!MERGE_METHODS.includes(method)) throw new Error(`--method 只能是 ${MERGE_METHODS.join('、')}`)
        if (!COMMIT_SHA.test(head)) throw new Error('--head 需要 40 位十六进制提交 SHA')
        // core 只在 head 仍是客户端看到的提交时才合并，避免合并到更新的代码。
        const link = await client.call('pullRequests.merge', {
          taskId,
          repoPath,
          method,
          expectedHeadSha: head
        })
        console.log(JSON.stringify(pullRequestSummary(link), null, 2))
      } else {
        const taskId = sub
        if (!taskId) throw new Error('用法：assay prs <taskId>')
        const links = await client.call('pullRequests.list', { taskId })
        console.log(JSON.stringify(links.map(pullRequestSummary), null, 2))
      }
    } else if (command === 'send') {
      const [id, ...words] = args
      const text = words.join(' ').trim()
      if (!id || !text) throw new Error('用法：assay send <conversationId> <text>')
      const conversation = await client.call('conversations.get', { id })
      if (!conversation.sessionId && !conversation.starting) {
        await client.call('conversations.continue', { id, allowBypass: false })
      }
      await client.call('conversations.send', { id, text, queue: true })
      console.log(`已发送到 ${id}`)
    } else {
      usage()
      process.exitCode = 1
    }
  } finally {
    client.close()
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
