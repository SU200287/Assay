#!/usr/bin/env node
// 核心测试长跑隔离基线：每个测试文件单独起一个 vitest 进程、单 worker 顺序运行，
// 避免并行 worker 抢占临时目录、端口或共享状态导致的连带失败。
// 用法：node scripts/run-core-baseline.mjs [--all|--list] [--out report.json] [files...]
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs')

// 默认基线覆盖主循环、会话、任务、Git 和之前出现过并行连带失败的模块。
const DEFAULT_FILES = [
  'packages/core/src/chat-queue.test.ts',
  'packages/core/src/chat-host.test.ts',
  'packages/core/src/chat-log.test.ts',
  'packages/core/src/turn-stop.test.ts',
  'packages/core/src/conversation-service.test.ts',
  'packages/core/src/conversation-store.test.ts',
  'packages/core/src/conversation-files.test.ts',
  'packages/core/src/conversation-handoff.test.ts',
  'packages/core/src/tfs-service.test.ts',
  'packages/core/src/agent-profile-service.test.ts',
  'packages/core/src/task-service.test.ts',
  'packages/core/src/git-service.test.ts',
  'packages/core/src/squad-service.test.ts',
  'packages/daemon/src/session-host.test.ts'
]

function discover(dir) {
  const found = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'out') continue
    const full = path.join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) found.push(...discover(full))
    else if (entry.endsWith('.test.ts')) found.push(path.relative(root, full).replace(/\\/g, '/'))
  }
  return found.sort()
}

function parseArgs(argv) {
  const options = { all: false, list: false, out: null, files: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--all') options.all = true
    else if (arg === '--list') options.list = true
    else if (arg === '--out') options.out = argv[++i] ?? null
    else options.files.push(arg)
  }
  return options
}

const options = parseArgs(process.argv.slice(2))
const discovered = options.all
  ? [
      ...discover(path.join(root, 'packages', 'core', 'src')),
      ...discover(path.join(root, 'packages', 'daemon', 'src')),
      ...discover(path.join(root, 'packages', 'protocol', 'src'))
    ]
  : DEFAULT_FILES
const files = options.files.length ? options.files : discovered

if (options.list) {
  for (const file of files) console.log(file)
  process.exit(0)
}

if (!existsSync(vitest)) {
  console.error('找不到 vitest，请先运行 pnpm install')
  process.exit(1)
}

const report = { startedAt: new Date().toISOString(), files: [] }
let failed = 0
for (const file of files) {
  const absolute = path.isAbsolute(file) ? file : path.join(root, file)
  if (!existsSync(absolute)) {
    console.error(`跳过不存在的测试文件：${file}`)
    continue
  }
  const started = Date.now()
  console.log(`\n=== ${file} ===`)
  const result = spawnSync(process.execPath, [
    vitest, 'run', file,
    '--maxWorkers=1',
    '--testTimeout=60000',
    '--hookTimeout=60000'
  ], { cwd: root, stdio: 'inherit', env: { ...process.env, FORCE_COLOR: '0' } })
  const ok = result.status === 0
  if (!ok) failed += 1
  report.files.push({ file, ok, exitCode: result.status, durationMs: Date.now() - started })
}
report.finishedAt = new Date().toISOString()
report.failed = failed
report.total = report.files.length
if (options.out) writeFileSync(path.resolve(root, options.out), JSON.stringify(report, null, 2))
console.log(`\n核心隔离基线：${report.total - failed}/${report.total} 个文件通过${failed ? `，${failed} 个失败` : ''}`)
process.exit(failed ? 1 : 0)
