import { create } from 'zustand'
import type { ReviewFocus } from './ReviewGuide'

// 关闭视图的历史：文件标签和 Diff 都按会话记录，重新打开时才知道属于哪个会话、
// 哪个仓库、哪个文件，以及关闭时的滚动位置或定位行。
// file 是 Files 面板里的文件标签；diff 是 Git 面板里的文件差异。
export type ClosedFileView = {
  id: string
  conversationId: string
  kind: 'file'
  closedAt: number
  path: string
  // 文件所属的项目根（通常是会话的 workspacePath），用于判断工作区是否仍然可用。
  project?: string
  // 关闭前最后定位的行列，只在用户从导览或搜索结果跳进来时存在。
  line?: number
  col?: number
  scrollTop: number
  scrollLeft: number
  // Markdown 标签是原文还是渲染预览；恢复时保留用户的阅读模式。
  source: boolean
}

export type ClosedDiffView = {
  id: string
  conversationId: string
  kind: 'diff'
  closedAt: number
  path: string
  project: string
  // worktree / commit:<sha> / compare:<ref>，重新打开时决定走哪条 diff RPC。
  diffKey: string
  base?: string | null
  sha?: string
  line?: number
  col?: number
  // 行属于新增侧还是删除侧；删除行只能按 oldNo 定位，和 ReviewFocus 的规则一致。
  side?: 'new' | 'old'
}

export type ClosedViewEntry = ClosedFileView | ClosedDiffView

// 记录一个视图时由调用方给出的内容；id 和 closedAt 由 store 生成。
export type ClosedViewDraft =
  | Omit<ClosedFileView, 'id' | 'closedAt'>
  | Omit<ClosedDiffView, 'id' | 'closedAt'>

// 每个会话只保留最近 20 个关闭视图，全局最多 100 个；历史是便捷入口，不能无限增长。
export const CLOSED_VIEWS_PER_CONVERSATION = 20
export const CLOSED_VIEWS_TOTAL = 100

export const CLOSED_VIEWS_STORAGE_KEY = 'assay.closedViews.v1'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function storedId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

// 同一目标只保留最新一条：文件按路径去重，Diff 额外区分仓库和作用域
// （同一个文件的 worktree diff 与某次提交的 diff 是不同视图）。
export function sameClosedViewTarget(left: ClosedViewEntry, right: ClosedViewEntry): boolean {
  if (left.conversationId !== right.conversationId || left.kind !== right.kind) return false
  if (left.kind === 'file' && right.kind === 'file') return left.path === right.path
  if (left.kind !== 'diff' || right.kind !== 'diff') return false
  return (
    left.path === right.path &&
    left.project === right.project &&
    left.diffKey === right.diffKey &&
    (left.base ?? null) === (right.base ?? null) &&
    (left.sha ?? null) === (right.sha ?? null)
  )
}

// 新记录在前；按“每个会话”和“全局”两个上限截断，保证一个忙碌的会话不会挤掉其他会话的历史。
export function capClosedViews(entries: readonly ClosedViewEntry[]): ClosedViewEntry[] {
  const perConversation = new Map<string, number>()
  const kept: ClosedViewEntry[] = []
  for (const entry of entries) {
    if (kept.length >= CLOSED_VIEWS_TOTAL) break
    const count = perConversation.get(entry.conversationId) ?? 0
    if (count >= CLOSED_VIEWS_PER_CONVERSATION) continue
    perConversation.set(entry.conversationId, count + 1)
    kept.push(entry)
  }
  return kept
}

// 持久化数据可能来自旧版本、手工编辑或损坏的 localStorage：
// 只保留字段完整且类型正确的条目，坏条目只丢自己，不影响其他历史。
export function parseClosedViewEntry(value: unknown): ClosedViewEntry | null {
  if (!isRecord(value)) return null
  if (!nonEmptyString(value.id) || !nonEmptyString(value.conversationId)) return null
  if (typeof value.closedAt !== 'number' || !Number.isFinite(value.closedAt)) return null
  if (!nonEmptyString(value.path)) return null

  if (value.kind === 'file') {
    const line = positiveInteger(value.line)
    const col = positiveInteger(value.col)
    return {
      id: value.id,
      conversationId: value.conversationId,
      kind: 'file',
      closedAt: value.closedAt,
      path: value.path,
      ...(nonEmptyString(value.project) ? { project: value.project } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(col !== undefined ? { col } : {}),
      scrollTop: nonNegativeNumber(value.scrollTop) ?? 0,
      scrollLeft: nonNegativeNumber(value.scrollLeft) ?? 0,
      source: value.source === true
    }
  }

  if (value.kind !== 'diff' || !nonEmptyString(value.project) || !nonEmptyString(value.diffKey)) return null
  const line = positiveInteger(value.line)
  const col = positiveInteger(value.col)
  const side = value.side === 'old' ? 'old' : value.side === 'new' ? 'new' : undefined
  return {
    id: value.id,
    conversationId: value.conversationId,
    kind: 'diff',
    closedAt: value.closedAt,
    path: value.path,
    project: value.project,
    diffKey: value.diffKey,
    ...(typeof value.base === 'string' || value.base === null ? { base: value.base } : {}),
    ...(nonEmptyString(value.sha) ? { sha: value.sha } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(col !== undefined ? { col } : {}),
    ...(side !== undefined ? { side } : {})
  }
}

export function parseClosedViews(value: unknown): ClosedViewEntry[] {
  const raw = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.entries)
      ? value.entries
      : []
  const entries: ClosedViewEntry[] = []
  for (const item of raw) {
    const entry = parseClosedViewEntry(item)
    if (entry) entries.push(entry)
  }
  return capClosedViews(entries)
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function loadClosedViews(): ClosedViewEntry[] {
  const store = storage()
  if (!store) return []
  try {
    const raw = store.getItem(CLOSED_VIEWS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return parseClosedViews(parsed)
  } catch {
    // 损坏或被禁用的存储只让历史从空开始，不影响文件与 Diff 的正常使用。
    return []
  }
}

function persistClosedViews(entries: readonly ClosedViewEntry[]): void {
  const store = storage()
  if (!store) return
  try {
    store.setItem(CLOSED_VIEWS_STORAGE_KEY, JSON.stringify({ version: 1, entries }))
  } catch {
    // 历史只是便捷入口；写不进去时仍然在内存里可用。
  }
}

type ClosedViewsState = { entries: ClosedViewEntry[] }

// 模块加载时恢复历史，重启或重连后仍然可以重新打开；真正打开前还会再校验会话和路径。
export const useClosedViews = create<ClosedViewsState>(() => ({ entries: loadClosedViews() }))

function commit(entries: ClosedViewEntry[]): void {
  useClosedViews.setState({ entries })
  persistClosedViews(entries)
}

export function rememberClosedView(draft: ClosedViewDraft): string {
  const id = storedId()
  const closedAt = Date.now()
  // 按 kind 分别展开联合类型，TypeScript 才能把结果收窄回同一条目类型。
  const entry: ClosedViewEntry =
    draft.kind === 'file' ? { ...draft, id, closedAt } : { ...draft, id, closedAt }
  const entries = capClosedViews([
    entry,
    ...useClosedViews.getState().entries.filter((each) => !sameClosedViewTarget(each, entry))
  ])
  commit(entries)
  return entry.id
}

export function forgetClosedView(id: string): void {
  const before = useClosedViews.getState().entries
  const entries = before.filter((entry) => entry.id !== id)
  if (entries.length !== before.length) commit(entries)
}

export function forgetClosedViewsForConversation(conversationId: string): void {
  const before = useClosedViews.getState().entries
  const entries = before.filter((entry) => entry.conversationId !== conversationId)
  if (entries.length !== before.length) commit(entries)
}

// 会话被删除或归档列表已经重新读取后清掉对应历史；只在 core 已连接时调用，
// 避免首次加载的空列表把持久化的历史误删。
export function pruneClosedViews(conversationIds: ReadonlySet<string>): void {
  const before = useClosedViews.getState().entries
  const entries = before.filter((entry) => conversationIds.has(entry.conversationId))
  if (entries.length !== before.length) commit(entries)
}

// 当前会话的关闭历史，最新在前。
export function closedViewsFor(conversationId: string): ClosedViewEntry[] {
  return useClosedViews.getState().entries.filter((entry) => entry.conversationId === conversationId)
}

// 重新打开后要定位的行：Diff 的新增行用 newNo，删除行用 oldNo；
// 文件标签的行由 ExplorerPanel 自己处理，这里不生成 Diff 定位。
export function focusForClosedView(entry: ClosedViewEntry): ReviewFocus | null {
  if (entry.kind !== 'diff') return null
  const line = positiveInteger(entry.line)
  if (line === undefined) return null
  return entry.side === 'old' ? { newNo: null, oldNo: line } : { newNo: line, oldNo: null }
}

// File 标签的恢复请求：RealDock 切到 Files 页签后，ExplorerPanel 可能在下一帧才挂载，
// 直接派发事件会丢；用按会话存放的请求让面板挂载后主动取走并读取文件。
export const useFileRestoreRequest = create<Record<string, ClosedFileView>>(() => ({}))

export function requestFileRestore(entry: ClosedFileView): void {
  useFileRestoreRequest.setState((current) => ({ ...current, [entry.conversationId]: entry }))
}

// 取走并清空请求；id 防止旧请求在另一次恢复之后才被消费。
export function takeFileRestore(conversationId: string, id: string): ClosedFileView | null {
  const current = useFileRestoreRequest.getState()[conversationId]
  if (!current || current.id !== id) return null
  useFileRestoreRequest.setState((all) => {
    const next = { ...all }
    delete next[conversationId]
    return next
  }, true)
  return current
}
