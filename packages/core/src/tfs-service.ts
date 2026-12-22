import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import type { FileDiff, TfsAddIgnoreResult, TfsAddResult, TfsChange, TfsChangeKind, TfsCheckinResult, TfsDetection, TfsIgnoreFile, TfsResolveMode, TfsStatus } from '@antumi/protocol'
import { Rejection } from './rejection'
import type { TfsSettingsStore } from './tfs-settings'

// TFVC has no worktree. Sessions in one project share its working copy and one pending-change set;
// several may run at once. Check-in selects files, and tf commands stay serialized per workspace.

type TfsRun = { stdout: Buffer; stderr: Buffer; code: number }
type TfsRunner = (file: string, args: readonly string[], timeout: number) => Promise<TfsRun>

const TF_TIMEOUT_MS = 60_000
const TF_STATUS_TIMEOUT_MS = 180_000
const TF_GET_TIMEOUT_MS = 600_000
const TF_CHECKIN_TIMEOUT_MS = 300_000
const TF_MAX_BUFFER = 32 * 1024 * 1024
const MAX_DIFF_CHARS = 256 * 1024
const TF_IGNORE_FILE = '.tfignore'
const MAX_IGNORE_FILE_BYTES = 64 * 1024
const WATCH_DEBOUNCE_MS = 700
const MAX_WATCHERS = 20
// 探测失败/未映射只短暂缓存，避免安装 tf 或添加映射后要重启 core 才能识别。
const DETECT_MISS_TTL_MS = 30_000

// What a TFVC project should never auto-add or tick by default. A project's .tfignore and its own
// rules are applied after these, so they can negate one.
const DEFAULT_IGNORES = [
  'bin/',
  'obj/',
  '.vs/',
  'packages/',
  'node_modules/',
  'TestResults/',
  '$tf/',
  '*.user',
  '*.suo',
  '*.userosscache'
]

type TfsWatcher = {
  watcher: FSWatcher
  project: string
  queueKey: string
  tfPath: string
  rules: string[]
  timers: Map<string, NodeJS.Timeout>
}

// 同一工作区的 tf 命令串行执行；手动操作走高优先级，可以插到排队中的后台刷新/自动 add 前面。
type QueueLane = 'high' | 'low'
type QueueTask = { lane: QueueLane; run: () => Promise<void> }
type WorkspaceQueue = { busy: boolean; tasks: QueueTask[] }

export class TfsService {
  private readonly detections = new Map<string, TfsDetection>()
  private readonly misses = new Map<string, { detection: TfsDetection; at: number }>()
  // One queue per TFVC workspace: its metadata is shared by every project it maps.
  private readonly queues = new Map<string, WorkspaceQueue>()
  private readonly watchers = new Map<string, TfsWatcher>()
  private readonly busy = new Set<string>()
  private tfPathPromise: Promise<string | null> | null = null
  private readonly runner: TfsRunner
  private readonly tfOverride: string | null
  private readonly platform: NodeJS.Platform

  constructor(
    private readonly settings: TfsSettingsStore,
    private readonly changed: (project: string) => void = () => {},
    options: { runner?: TfsRunner; tfPath?: string | null; platform?: NodeJS.Platform } = {}
  ) {
    this.runner = options.runner ?? runTf
    this.tfOverride = options.tfPath ?? null
    this.platform = options.platform ?? process.platform
  }

  // Whether the folder is inside a TFVC workspace, and where its mapping and server path are.
  // Not being mapped is a normal answer, not a failure: most projects are Git or plain folders.
  // fresh: 显式重新探测（如用户刚安装 tf 或添加映射），跳过短暂的未命中缓存。
  async detect(project: string, fresh = false): Promise<TfsDetection> {
    const dir = path.resolve(project)
    const empty = (): TfsDetection => ({
      tfs: false, project: dir, workspace: null, workspaceRoot: null, serverPath: null, collection: null, tfPath: null
    })
    if (this.platform !== 'win32') return empty()
    const cached = this.detections.get(key(dir))
    if (cached) return cached
    if (!fresh) {
      const missed = this.misses.get(key(dir))
      if (missed && Date.now() - missed.at < DETECT_MISS_TTL_MS) return missed.detection
    }
    this.misses.delete(key(dir))
    // 非成功结果只保留短暂缓存，让临时失败或后来添加的映射能够恢复。
    const miss = (detection: TfsDetection): TfsDetection => {
      this.misses.set(key(dir), { detection, at: Date.now() })
      return detection
    }
    const info = await stat(dir).catch(() => null)
    if (!info?.isDirectory()) return empty()
    // A Git checkout (including TFS Git) is the Git path's, not TFVC's; skip the tf round-trip.
    if (await hasGitMarker(dir)) {
      const result = empty()
      this.detections.set(key(dir), result)
      return result
    }
    const tfPath = await this.tfPath()
    if (!tfPath) return miss({ ...empty(), tfPath: null })
    const result = await this.runner(tfPath, ['vc', 'workfold', dir], TF_TIMEOUT_MS)
    if (result.code !== 0) return miss({ ...empty(), tfPath })
    const parsed = parseWorkfold(decode(result.stdout))
    // The workspace maps many customer projects below one root; the nearest mapping is this one.
    const mapping = parsed.mappings
      .filter((entry) => isInside(entry.local, dir))
      .sort((left, right) => right.local.length - left.local.length)[0]
    if (!mapping) return miss({ ...empty(), tfPath })
    const detection: TfsDetection = {
      tfs: true,
      project: dir,
      workspace: parsed.workspace,
      workspaceRoot: mapping.local,
      serverPath: mapping.server,
      collection: parsed.collection,
      tfPath
    }
    this.detections.set(key(dir), detection)
    return detection
  }

  // Pending changes below the project, with ignore rules applied. The command is scoped to the
  // project: the workspace usually maps many customers, and a full-workspace status takes minutes.
  // background: 面板静默刷新，排低优先级，避免挡住用户刚点的获取最新/扫描新增等操作。
  async status(project: string, background = false): Promise<TfsStatus> {
    const detection = await this.requireDetection(project)
    const tfPath = detection.tfPath
    if (!tfPath) throw new Rejection('tfs-tf-missing', '没有找到 tf.exe，请安装 Visual Studio 的 TFVC 组件。')
    return this.queued(this.queueKey(detection), () => this.readStatus(detection, tfPath), background ? 'low' : 'high')
  }

  // Pulls the server's latest into the task's mapping without resolving conflicts automatically.
  // A failed get that still left conflicts returns the status so the panel can show them.
  async get(project: string): Promise<TfsStatus> {
    const detection = await this.requireDetection(project)
    const tfPath = detection.tfPath
    if (!tfPath) throw new Rejection('tfs-tf-missing', '没有找到 tf.exe，请安装 Visual Studio 的 TFVC 组件。')
    const queueKey = this.queueKey(detection)
    return this.queued(queueKey, async () => {
      this.busy.add(queueKey)
      let failure: Rejection | null = null
      try {
        const result = await this.runner(tfPath, ['vc', 'get', detection.project, '/recursive', '/noprompt', '/noautoresolve'], TF_GET_TIMEOUT_MS)
        if (result.code !== 0) failure = new Rejection('tfs-get-failed', commandError('获取最新失败', result))
      } finally {
        this.busy.delete(queueKey)
      }
      const next = await this.readStatus(detection, tfPath)
      if (failure && !next.changes.some((change) => change.kind === 'conflict')) throw failure
      this.changed(detection.project)
      return next
    })
  }

  // Settles the picked conflicts. One tf resolve per file keeps each decision visible in its output.
  async resolve(project: string, files: readonly string[], mode: TfsResolveMode): Promise<TfsStatus> {
    const detection = await this.requireDetection(project)
    const tfPath = detection.tfPath
    if (!tfPath) throw new Rejection('tfs-tf-missing', '没有找到 tf.exe，请安装 Visual Studio 的 TFVC 组件。')
    const picked = normalizeFiles(detection.project, files)
    if (picked.length === 0) throw new Rejection('tfs-no-files', '请选择要解决的冲突。')
    const auto = mode === 'auto' ? 'AutoMerge' : mode === 'keep-yours' ? 'KeepYours' : 'TakeTheirs'
    const localPaths = picked.map((file) => resolveInside(detection.project, file))
    const queueKey = this.queueKey(detection)
    return this.queued(queueKey, async () => {
      this.busy.add(queueKey)
      try {
        for (const file of localPaths) {
          const result = await this.runner(tfPath, ['vc', 'resolve', file, `/auto:${auto}`, '/recursive', '/noprompt'], TF_TIMEOUT_MS)
          if (result.code !== 0) throw new Rejection('tfs-resolve-failed', commandError('解决冲突失败', result))
        }
      } finally {
        this.busy.delete(queueKey)
      }
      const next = await this.readStatus(detection, tfPath)
      this.changed(detection.project)
      return next
    })
  }

  // The working copy's difference from the server, as a unified diff the panel can show. A folder
  // takes its pending files recursively.
  async diff(project: string, file: string, directory = false): Promise<FileDiff> {
    const detection = await this.requireDetection(project)
    const tfPath = detection.tfPath
    if (!tfPath) throw new Rejection('tfs-tf-missing', '没有找到 tf.exe，请安装 Visual Studio 的 TFVC 组件。')
    const picked = normalizeFiles(detection.project, [file])
    const relative = picked[0]
    if (!relative) throw new Rejection('tfs-file-outside', `${file} 不在这个 TFVC 项目内。`)
    const full = resolveInside(detection.project, relative)
    return this.queued(this.queueKey(detection), async () => {
      const result = await this.runner(tfPath, ['vc', 'diff', full, ...(directory ? ['/recursive'] : []), '/format:Unified', '/noprompt'], TF_TIMEOUT_MS)
      const raw = decode(result.stdout)
      const text = stripTfDiffHeader(raw)
      if (result.code !== 0 && !text) throw new Rejection('tfs-diff-failed', commandError('读取差异失败', result))
      // tf 成功但没有统一差异时只会打印文件头；据此区分内容一致与二进制，避免界面只能含糊提示。
      const emptyReason: FileDiff['emptyReason'] = text ? undefined : /二进制|binary/i.test(raw) ? 'binary' : 'identical'
      return {
        diff: text.slice(0, MAX_DIFF_CHARS),
        truncated: text.length > MAX_DIFF_CHARS,
        ...(emptyReason ? { emptyReason } : {})
      } satisfies FileDiff
    })
  }

  // Discards the local pending changes under the target; a folder takes everything below it.
  // No status read here: the panel removes them at once and tfs.changed refreshes in the background.
  async undo(project: string, target: string, directory: boolean): Promise<void> {
    const detection = await this.requireDetection(project)
    const tfPath = detection.tfPath
    if (!tfPath) throw new Rejection('tfs-tf-missing', '没有找到 tf.exe，请安装 Visual Studio 的 TFVC 组件。')
    const relative = relativeInside(detection.project, path.resolve(detection.project, target))
    if (!relative) throw new Rejection('tfs-file-outside', `${target} 不在这个 TFVC 项目内。`)
    const full = resolveInside(detection.project, relative)
    const queueKey = this.queueKey(detection)
    return this.queued(queueKey, async () => {
      this.busy.add(queueKey)
      try {
        const result = await this.runner(tfPath, ['vc', 'undo', full, ...(directory ? ['/recursive'] : []), '/noprompt'], TF_TIMEOUT_MS)
        if (result.code !== 0) throw new Rejection('tfs-undo-failed', commandError('撤销更改失败', result))
      } finally {
        this.busy.delete(queueKey)
      }
      this.changed(detection.project)
    })
  }

  // The project's .tfignore, so the panel can edit the same shared file TFVC itself reads.
  async ignoreFile(project: string): Promise<TfsIgnoreFile> {
    const detection = await this.requireDetection(project)
    return this.readIgnoreFile(detection)
  }

  async writeIgnoreFile(project: string, text: string): Promise<TfsIgnoreFile> {
    const detection = await this.requireDetection(project)
    if (Buffer.byteLength(text, 'utf8') > MAX_IGNORE_FILE_BYTES) throw new Rejection('tfs-ignore-too-large', '.tfignore 不能超过 64KB。')
    const file = path.join(detection.project, TF_IGNORE_FILE)
    await writeFile(file, text, 'utf8')
    // The watcher keeps its rules snapshot; refresh it now rather than after its next restart.
    const watcher = this.watchers.get(key(detection.project))
    if (watcher) watcher.rules = await this.effectiveRules(detection)
    this.changed(detection.project)
    return { path: file, exists: true, text }
  }

  // Appends the right-clicked file or folder as an exact rule. A folder gets a trailing slash so
  // the matcher takes everything below it; an existing identical line is left alone.
  async addIgnore(project: string, target: string, directory: boolean): Promise<TfsAddIgnoreResult> {
    const detection = await this.requireDetection(project)
    const relative = relativeInside(detection.project, path.resolve(detection.project, target))
    if (!relative) throw new Rejection('tfs-file-outside', `${target} 不在这个 TFVC 项目内。`)
    const rule = directory ? `${relative.replace(/\/+$/, '')}/` : relative
    const current = await this.readIgnoreFile(detection)
    const exists = current.text.split(/\r?\n/).some((line) => line.trim().toLowerCase() === rule.toLowerCase())
    if (exists) return { file: current, rule, added: false }
    const eol = current.text.includes('\r\n') ? '\r\n' : '\n'
    const base = current.text.replace(/\s+$/, '')
    const next = base ? `${base}${eol}${rule}${eol}` : `${rule}${eol}`
    if (Buffer.byteLength(next, 'utf8') > MAX_IGNORE_FILE_BYTES) throw new Rejection('tfs-ignore-too-large', '.tfignore 不能超过 64KB。')
    return { file: await this.writeIgnoreFile(project, next), rule, added: true }
  }

  private async readIgnoreFile(detection: TfsDetection): Promise<TfsIgnoreFile> {
    const file = path.join(detection.project, TF_IGNORE_FILE)
    const text = await readFile(file, 'utf8').catch(() => null)
    return { path: file, exists: text !== null, text: text?.replace(/^﻿/, '') ?? '' }
  }

  private async readStatus(detection: TfsDetection, tfPath: string): Promise<TfsStatus> {
    const result = await this.runner(tfPath, ['vc', 'status', detection.project, '/recursive', '/format:xml', '/noprompt'], TF_STATUS_TIMEOUT_MS)
    if (result.code !== 0) throw new Rejection('tfs-status-failed', commandError('读取 TFS 挂起更改失败', result))
    const rules = await this.effectiveRules(detection)
    const changes = parseStatusXml(decode(result.stdout), detection.project)
      .map((change) => ({ ...change, ignored: isIgnored(change.path, rules), conflict: change.kind === 'conflict' || change.conflict }))
    // tf status does not list conflicts as pending changes; tf resolve /preview does, without
    // touching anything. Its lines carry a path, so match the pending change it names.
    const preview = await this.runner(tfPath, ['vc', 'resolve', detection.project, '/preview', '/recursive', '/noprompt'], TF_TIMEOUT_MS)
    // A conflict preview may exit non-zero while still listing the conflicts, so read both streams.
    const text = `${decode(preview.stdout)}\n${decode(preview.stderr)}`.trim()
    if (text && !/没有要解决的冲突|no conflicts?/i.test(text)) {
      const lower = text.toLowerCase()
      for (const change of changes) {
        if (lower.includes(change.localPath.toLowerCase()) || lower.includes(change.serverPath.toLowerCase()) || lower.includes(change.path.toLowerCase())) {
          change.conflict = true
        }
      }
    }
    return { detection, changes, rules: this.settings.rules(detection.project), busy: this.busy.has(this.queueKey(detection)) } satisfies TfsStatus
  }

  // Saves the project's own ignore lines; the built-in defaults stay in code.
  async setIgnore(project: string, rules: readonly string[]): Promise<TfsStatus> {
    const detection = await this.requireDetection(project)
    const normalized = [...new Set(rules.map((rule) => rule.trim()).filter(Boolean))].slice(0, 500)
    this.settings.set(detection.project, normalized)
    const watcher = this.watchers.get(key(detection.project))
    if (watcher) watcher.rules = await this.effectiveRules(detection)
    return this.status(detection.project)
  }

  // Promotes new files the user picked. The watcher calls the same path for files created by an agent.
  async add(project: string, files: readonly string[]): Promise<TfsAddResult> {
    const detection = await this.requireDetection(project)
    const tfPath = detection.tfPath
    if (!tfPath) throw new Rejection('tfs-tf-missing', '没有找到 tf.exe，请安装 Visual Studio 的 TFVC 组件。')
    const rules = await this.effectiveRules(detection)
    const candidates = normalizeFiles(detection.project, files).filter((file) => !isIgnored(file, rules))
    const added: string[] = []
    const failed: { path: string; message: string }[] = []
    for (const file of candidates) {
      const result = await this.queued(this.queueKey(detection), () => this.addOne(tfPath, detection.project, file))
      if (result.ok) added.push(file)
      else if (!isBenignAddError(result.message)) failed.push({ path: file, message: result.message })
    }
    if (added.length > 0) this.changed(detection.project)
    return { added, failed }
  }

  // A full status in text form also lists "detected changes": files created before the watcher
  // started or missed by it, which the XML status leaves out. Add the unignored ones.
  async scan(project: string): Promise<TfsAddResult> {
    const detection = await this.requireDetection(project)
    const tfPath = detection.tfPath
    if (!tfPath) throw new Rejection('tfs-tf-missing', '没有找到 tf.exe，请安装 Visual Studio 的 TFVC 组件。')
    const rules = await this.effectiveRules(detection)
    const queueKey = this.queueKey(detection)
    return this.queued(queueKey, async () => {
      this.busy.add(queueKey)
      const added: string[] = []
      const failed: { path: string; message: string }[] = []
      try {
        const result = await this.runner(tfPath, ['vc', 'status', detection.project, '/recursive', '/format:detailed', '/noprompt'], TF_STATUS_TIMEOUT_MS)
        if (result.code !== 0) throw new Rejection('tfs-scan-failed', commandError('扫描新增文件失败', result))
        const candidates: { relative: string; local: string }[] = []
        for (const server of detectedServerPaths(decode(result.stdout))) {
          const local = localFromServer(server, detection)
          if (!local) continue
          const relative = relativeInside(detection.project, local)
          if (!relative || isIgnored(relative, rules)) continue
          candidates.push({ relative, local })
        }
        // tf add takes several itemspecs at once; one process for a batch beats one per file.
        for (const batch of batchPaths(candidates)) {
          const many = await this.runner(tfPath, ['vc', 'add', ...batch.map((item) => item.local), '/noprompt'], TF_TIMEOUT_MS)
          if (many.code === 0) {
            added.push(...batch.map((item) => item.relative))
            continue
          }
          // One bad path refuses the batch; retry individually so the rest still go in.
          for (const item of batch) {
            const one = await this.runner(tfPath, ['vc', 'add', item.local, '/noprompt'], TF_TIMEOUT_MS)
            if (one.code === 0) added.push(item.relative)
            else {
              const message = commandError('添加失败', one)
              if (!isBenignAddError(message)) failed.push({ path: item.relative, message })
            }
          }
        }
      } finally {
        this.busy.delete(queueKey)
      }
      if (added.length > 0) this.changed(detection.project)
      return { added, failed }
    })
  }

  // One check-in for the picked project-relative files. Ignored files are not filtered here: the
  // client shows them unchecked, and an explicit tick means the user wants the file in.
  async checkin(project: string, files: readonly string[], message: string): Promise<TfsCheckinResult> {
    const detection = await this.requireDetection(project)
    const tfPath = detection.tfPath
    if (!tfPath) throw new Rejection('tfs-tf-missing', '没有找到 tf.exe，请安装 Visual Studio 的 TFVC 组件。')
    const picked = normalizeFiles(detection.project, files)
    if (picked.length === 0) throw new Rejection('tfs-no-files', '请选择要签入的文件。')
    const localPaths = picked.map((file) => resolveInside(detection.project, file))
    const length = localPaths.reduce((total, file) => total + file.length + 1, 0)
    // Windows hands a process about 32k characters; leave room for the options and the comment.
    if (length > 24_000) throw new Rejection('tfs-checkin-too-many', '一次签入的文件路径太多，请减少选择后重试。')
    const comment = checkinComment(message)
    const queueKey = this.queueKey(detection)
    return this.queued(queueKey, async () => {
      this.busy.add(queueKey)
      let commentDir: string | null = null
      try {
        // tf reads a multi-line comment from @file, so a newline never has to survive the command line.
        let commentArg = `/comment:${comment}`
        if (comment.includes('\n')) {
          commentDir = await mkdtemp(path.join(tmpdir(), `antumi-tfs-comment-${randomUUID().slice(0, 8)}-`))
          const file = path.join(commentDir, 'comment.txt')
          await writeFile(file, comment, 'utf8')
          commentArg = `/comment:@${file}`
        }
        const result = await this.runner(tfPath, ['vc', 'checkin', ...localPaths, '/noprompt', commentArg], TF_CHECKIN_TIMEOUT_MS)
        if (result.code !== 0) throw new Rejection('tfs-checkin-failed', commandError('签入失败', result))
        return { changeset: parseChangeset(decode(result.stdout)), checkedIn: picked } satisfies TfsCheckinResult
      } finally {
        if (commentDir) await rm(commentDir, { recursive: true, force: true }).catch(() => {})
        this.busy.delete(queueKey)
        this.changed(detection.project)
      }
    })
  }

  // Starts promoting files an agent creates from now on. Idempotent, and also called when a task or
  // conversation starts, so a project is watched even while its TFS tab is closed.
  async watch(project: string): Promise<void> {
    const detection = await this.requireDetection(project)
    await this.ensureWatcher(detection)
  }

  // Several sessions may edit the same TFVC project; they share its pending changes. Starting one
  // only makes sure the project's watcher is running.
  async guardTask(_taskId: string, dirs: readonly string[]): Promise<void> {
    for (const detection of await this.tfsDetections(dirs)) await this.ensureWatcher(detection)
  }

  async guardConversation(_conversationId: string, dirs: readonly string[]): Promise<void> {
    for (const detection of await this.tfsDetections(dirs)) await this.ensureWatcher(detection)
  }

  private async tfsDetections(dirs: readonly string[]): Promise<TfsDetection[]> {
    // Git worktrees have a .git file or folder; skip the tf round-trip on every message.
    const detections = await Promise.all([...new Set(dirs)].map(async (dir) => (await hasGitMarker(dir)) ? null : await this.detect(dir)))
    return detections.filter((detection): detection is TfsDetection => detection !== null && detection.tfs)
  }

  // Tests and shutdown; core normally lives as long as its process.
  close(): void {
    for (const watcherKey of [...this.watchers.keys()]) this.stopWatcher(watcherKey)
  }

  private async requireDetection(project: string): Promise<TfsDetection> {
    const detection = await this.detect(project)
    if (!detection.tfs) throw new Rejection('tfs-not-found', '这个目录不是 TFVC 工作区。')
    return detection
  }

  private queueKey(detection: TfsDetection): string {
    return key(detection.workspaceRoot ?? detection.project)
  }

  // 同一工作区一次只跑一条 tf 命令；高优先级任务插到所有等待中的低优先级任务之前，
  // 高优先级之间、低优先级之间保持先来后到。
  private queued<T>(queueKey: string, run: () => Promise<T>, lane: QueueLane = 'high'): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let queue = this.queues.get(queueKey)
      if (!queue) {
        queue = { busy: false, tasks: [] }
        this.queues.set(queueKey, queue)
      }
      const task: QueueTask = {
        lane,
        run: async () => {
          try {
            resolve(await run())
          } catch (error) {
            reject(error)
          }
        }
      }
      const insertAt = lane === 'high' ? queue.tasks.findIndex((each) => each.lane === 'low') : -1
      if (insertAt >= 0) queue.tasks.splice(insertAt, 0, task)
      else queue.tasks.push(task)
      this.drain(queueKey)
    })
  }

  private drain(queueKey: string): void {
    const queue = this.queues.get(queueKey)
    if (!queue || queue.busy) return
    const task = queue.tasks.shift()
    if (!task) {
      this.queues.delete(queueKey)
      return
    }
    queue.busy = true
    void task.run().finally(() => {
      queue.busy = false
      this.drain(queueKey)
    })
  }

  private async ensureWatcher(detection: TfsDetection): Promise<void> {
    if (!detection.tfPath) return
    const watcherKey = key(detection.project)
    if (this.watchers.has(watcherKey)) return
    // A handful of active projects are watched; the oldest goes when a new one arrives.
    while (this.watchers.size >= MAX_WATCHERS) {
      const oldest = this.watchers.keys().next().value
      if (oldest === undefined) break
      this.stopWatcher(oldest)
    }
    const rules = await this.effectiveRules(detection)
    let watcher: FSWatcher
    try {
      watcher = watch(detection.project, { recursive: true }, (event, filename) => {
        if (event !== 'rename') return
        const entry = this.watchers.get(watcherKey)
        if (!entry) return
        const name = filename === null ? '' : String(filename)
        if (!name) return
        const relative = relativeInside(detection.project, path.resolve(detection.project, name))
        if (!relative || isIgnored(relative, entry.rules)) return
        this.scheduleAdd(entry, relative)
      })
    } catch (error) {
      // Without a watcher, check-in still sees what the user picks; a new file must be added by
      // hand, so this is worth a log rather than failing the task.
      console.warn(`[antumi-core] TFVC watcher unavailable for ${detection.project}: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    watcher.on('error', () => this.stopWatcher(watcherKey))
    this.watchers.set(watcherKey, {
      watcher, project: detection.project, queueKey: this.queueKey(detection), tfPath: detection.tfPath, rules, timers: new Map()
    })
  }

  private scheduleAdd(watcher: TfsWatcher, relative: string): void {
    if (watcher.timers.has(relative)) return
    const timer = setTimeout(() => {
      watcher.timers.delete(relative)
      void this.autoAdd(watcher, relative)
    }, WATCH_DEBOUNCE_MS)
    watcher.timers.set(relative, timer)
  }

  private async autoAdd(watcher: TfsWatcher, relative: string): Promise<void> {
    const current = this.watchers.get(key(watcher.project))
    if (current !== watcher) return
    const full = resolveInside(watcher.project, relative)
    const info = await stat(full).catch(() => null)
    if (!info?.isFile()) return
    if (this.busy.has(watcher.queueKey)) {
      // A check-in or add holds the workspace; try again once it is done.
      setTimeout(() => void this.autoAdd(watcher, relative), 2_000)
      return
    }
    // 监听补 add 是后台动作，排在用户手动操作之后。
    const result = await this.queued(watcher.queueKey, () => this.addOne(watcher.tfPath, watcher.project, relative), 'low')
    if (result.ok) this.changed(watcher.project)
  }

  private async addOne(tfPath: string, project: string, relative: string): Promise<{ ok: boolean; message: string }> {
    const result = await this.runner(tfPath, ['vc', 'add', resolveInside(project, relative), '/noprompt'], TF_TIMEOUT_MS)
    return result.code === 0 ? { ok: true, message: '' } : { ok: false, message: commandError('添加失败', result) }
  }

  private stopWatcher(watcherKey: string): void {
    const watcher = this.watchers.get(watcherKey)
    if (!watcher) return
    this.watchers.delete(watcherKey)
    for (const timer of watcher.timers.values()) clearTimeout(timer)
    watcher.timers.clear()
    try {
      watcher.watcher.close()
    } catch {
      // Already closed.
    }
  }

  // Defaults, the project's .tfignore, then the user's own lines; later rules can negate earlier ones.
  private async effectiveRules(detection: TfsDetection): Promise<string[]> {
    const files = [path.join(detection.project, '.tfignore')]
    if (detection.workspaceRoot && !samePath(detection.workspaceRoot, detection.project)) {
      files.push(path.join(detection.workspaceRoot, '.tfignore'))
    }
    const local: string[] = []
    for (const file of files) {
      const text = await readFile(file, 'utf8').catch(() => '')
      for (const line of text.split(/\r?\n/)) {
        const rule = line.trim()
        if (rule && !rule.startsWith('#')) local.push(rule)
      }
    }
    return [...DEFAULT_IGNORES, ...local, ...this.settings.rules(detection.project)]
  }

  private tfPath(): Promise<string | null> {
    if (this.tfOverride) return Promise.resolve(this.tfOverride)
    if (this.platform !== 'win32') return Promise.resolve(null)
    if (this.tfPathPromise) return this.tfPathPromise
    const discovering = discoverTf().then((found) => {
      // 找不到 tf.exe 不长期缓存，安装 Visual Studio 组件后下一次探测可以重新找到。
      if (found === null) this.tfPathPromise = null
      return found
    })
    this.tfPathPromise = discovering
    return discovering
  }
}

function checkinComment(message: string): string {
  const cleaned = message.replace(/\r\n?/g, '\n').trim().slice(0, 4_000)
  return cleaned || 'Assay 修改'
}

export function parseChangeset(output: string): number | null {
  const match = /(?:变更集|changeset)\s*[:：]?\s*(\d+)/i.exec(output)
  return match?.[1] ? Number(match[1]) : null
}

// tf diff prints its own localized file banner before the unified diff; the DiffView and a plain
// <pre> both want the part from the first ---/+++/@@ line.
export function stripTfDiffHeader(output: string): string {
  const lines = output.split(/\r?\n/)
  const start = lines.findIndex((line) => /^(?:@@|---\s|\+\+\+\s)/.test(line))
  return start >= 0 ? lines.slice(start).join('\n').trimEnd() : ''
}

export function parseWorkfold(output: string): {
  workspace: string | null
  collection: string | null
  mappings: { server: string; local: string }[]
} {
  const mappings: { server: string; local: string }[] = []
  let workspace: string | null = null
  let collection: string | null = null
  for (const line of output.split(/\r?\n/)) {
    const mapping = /^\s*(\$\/[^:]+):\s*(.+?)\s*$/.exec(line)
    if (mapping?.[1] && mapping[2]) {
      mappings.push({ server: mapping[1], local: path.normalize(mapping[2]) })
      continue
    }
    const named = /^\s*(?:工作区|Workspace)\s*:\s*(.+?)\s*$/i.exec(line)
    if (named?.[1]) workspace = named[1]
    const collectionLine = /^\s*(?:集合|Collection)\s*:\s*(.+?)\s*$/i.exec(line)
    if (collectionLine?.[1]) collection = collectionLine[1]
  }
  return { workspace, collection, mappings }
}

// tf status prints detected changes only in its text form; the XML status leaves them out.
export function detectedServerPaths(output: string): string[] {
  const lines = output.split(/\r?\n/)
  const marker = lines.findIndex((line) => /检测到的更改|Detected changes/i.test(line))
  if (marker < 0) return []
  const paths: string[] = []
  for (const line of lines.slice(marker + 1)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('$/')) continue
    paths.push(trimmed.replace(/;C\d+$/, ''))
  }
  return [...new Set(paths)]
}

// A server item under the workspace mapping, as the local path tf add takes.
function localFromServer(server: string, detection: TfsDetection): string | null {
  const root = detection.serverPath
  if (!root) return null
  const clean = (server.split(';')[0] ?? '').trim()
  if (!clean) return null
  const lower = clean.toLowerCase()
  const lowerRoot = root.toLowerCase()
  if (lower !== lowerRoot && !lower.startsWith(`${lowerRoot}/`)) return null
  const rest = clean.slice(root.length).replace(/^\/+/, '')
  const base = detection.workspaceRoot ?? detection.project
  return rest ? path.join(base, ...rest.split('/')) : base
}

export function parseStatusXml(xml: string, project: string): TfsChange[] {  const changes: TfsChange[] = []
  for (const match of xml.matchAll(/<PendingChange\b([^>]*?)\/?>/g)) {
    const attrs = parseAttributes(match[1] ?? '')
    const local = attrs.local
    if (!local) continue
    const relative = relativeInside(project, local)
    if (!relative) continue
    const raw = attrs.chg ?? ''
    const date = attrs.date ? Date.parse(attrs.date) : NaN
    changes.push({
      path: relative,
      localPath: local,
      serverPath: attrs.item ?? '',
      kind: changeKind(raw),
      raw,
      date: Number.isNaN(date) ? null : date,
      conflict: false,
      ignored: false
    })
  }
  return changes.sort((left, right) => left.path.localeCompare(right.path))
}

export function changeKind(raw: string): TfsChangeKind {
  const value = raw.toLowerCase()
  if (/\bconflict\b/.test(value)) return 'conflict'
  if (/\badd\b/.test(value)) return 'add'
  if (/\bdelete\b/.test(value)) return 'delete'
  if (/\brename\b/.test(value)) return 'rename'
  if (/\bmerge\b/.test(value)) return 'merge'
  if (/\bbranch\b/.test(value)) return 'branch'
  if (/\block\b/.test(value)) return 'lock'
  if (/\bedit\b/.test(value)) return 'edit'
  return 'other'
}

// The same small glob set .tfignore uses: * and ? within a segment, ** across segments, a leading
// slash anchors to the project root, a trailing slash matches a folder and everything below it,
// and ! re-includes what an earlier rule excluded.
export function isIgnored(relative: string, rules: readonly string[]): boolean {
  const value = relative.replace(/\\/g, '/').replace(/^\/+/, '')
  let ignored = false
  for (const raw of rules) {
    const rule = raw.trim()
    if (!rule || rule.startsWith('#')) continue
    const negated = rule.startsWith('!')
    const pattern = (negated ? rule.slice(1) : rule).trim()
    if (!pattern) continue
    if (matchesIgnore(pattern, value)) ignored = !negated
  }
  return ignored
}

function matchesIgnore(pattern: string, value: string): boolean {
  const cleaned = pattern.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!cleaned) return false
  const directory = cleaned.endsWith('/')
  const body = cleaned.replace(/\/+$/g, '')
  const expression = globToRegExp(body)
  if (body.includes('/')) {
    // A path pattern is relative to the project root; a folder pattern takes its contents too.
    return directory
      ? new RegExp(`^${expression}(?:/.*)?$`, 'i').test(value)
      : new RegExp(`^${expression}$`, 'i').test(value)
  }
  // A bare name matches any segment, as .tfignore does.
  return new RegExp(`(^|/)${expression}($|/)`, 'i').test(value)
}

function globToRegExp(pattern: string): string {
  let output = ''
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index] ?? ''
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        output += '.*'
        index++
      } else output += '[^/]*'
    } else if (character === '?') output += '[^/]'
    else output += character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return output
}

function normalizeFiles(project: string, files: readonly string[]): string[] {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const raw of files) {
    const relative = relativeInside(project, path.resolve(project, raw))
    if (!relative) throw new Rejection('tfs-file-outside', `${raw} 不在这个 TFVC 项目内。`)
    if (!seen.has(relative)) {
      seen.add(relative)
      normalized.push(relative)
    }
  }
  return normalized.length > 500 ? normalized.slice(0, 500) : normalized
}

// tf add takes several itemspecs; keep each process under the Windows command-line limit.
function batchPaths<T extends { local: string }>(items: readonly T[]): T[][] {
  const batches: T[][] = []
  let batch: T[] = []
  let length = 0
  for (const item of items) {
    if (batch.length >= 100 || (batch.length > 0 && length + item.local.length + 1 > 24_000)) {
      batches.push(batch)
      batch = []
      length = 0
    }
    batch.push(item)
    length += item.local.length + 1
  }
  if (batch.length > 0) batches.push(batch)
  return batches
}

function resolveInside(project: string, relative: string): string {
  const full = path.resolve(project, relative)
  if (!relativeInside(project, full)) throw new Rejection('tfs-file-outside', `${relative} 不在这个 TFVC 项目内。`)
  return full
}

function relativeInside(root: string, full: string): string | null {
  const relative = path.relative(path.resolve(root), path.resolve(full))
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return relative.split(path.sep).join('/')
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function samePath(left: string, right: string): boolean {
  return key(left) === key(right)
}

function key(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const match of raw.matchAll(/([A-Za-z][\w-]*)="([^"]*)"/g)) {
    const name = match[1]
    const value = match[2]
    if (name && value !== undefined) attrs[name] = decodeEntities(value)
  }
  return attrs
}

function decodeEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function isBenignAddError(message: string): boolean {
  return /already under version control|already exists|already pending|已受版本控制|已存在|已挂起|已经添加/i.test(message)
}

function commandError(prefix: string, result: TfsRun): string {
  const text = (decode(result.stderr).trim() || decode(result.stdout).trim()).slice(0, 2_000)
  return text ? `${prefix}：${text}` : `${prefix}（tf 退出码 ${result.code}）`
}

function decode(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer)
    } catch {
      return buffer.toString('latin1')
    }
  }
}

function runTf(file: string, args: readonly string[], timeout: number): Promise<TfsRun> {
  return new Promise((resolve) => {
    execFile(file, [...args], { encoding: 'buffer', timeout, windowsHide: true, maxBuffer: TF_MAX_BUFFER }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1
      resolve({
        stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? '')),
        stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.from(String(stderr ?? '')),
        code
      })
    })
  })
}

async function discoverTf(): Promise<string | null> {
  const fromPath = await whereTf()
  if (fromPath) return fromPath
  for (const root of await vsRoots()) {
    const candidate = path.join(root, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'TeamFoundation', 'Team Explorer', 'TF.exe')
    if (await isFile(candidate)) return candidate
  }
  return null
}

async function whereTf(): Promise<string | null> {
  const result = await runTf('where.exe', ['tf.exe'], 10_000)
  if (result.code !== 0) return null
  const line = decode(result.stdout).split(/\r?\n/).map((entry) => entry.trim()).find(Boolean)
  return line && await isFile(line) ? line : null
}

// vswhere's -latest can pick a non-VS product (SQL Server's installer), so read every install and
// let the TF.exe check choose.
async function vsRoots(): Promise<string[]> {
  const roots = new Set<string>()
  for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
    if (!base) continue
    const vswhere = path.join(base, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
    if (!(await isFile(vswhere))) continue
    const result = await runTf(vswhere, ['-products', '*', '-property', 'installationPath'], 20_000)
    if (result.code !== 0) continue
    for (const line of decode(result.stdout).split(/\r?\n/)) {
      const root = line.trim()
      if (root) roots.add(root)
    }
  }
  return [...roots]
}

async function isFile(file: string): Promise<boolean> {
  return Boolean(await stat(file).then((info) => info.isFile(), () => false))
}

async function hasGitMarker(dir: string): Promise<boolean> {
  return Boolean(await stat(path.join(dir, '.git')).then(() => true, () => false))
}
