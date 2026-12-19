import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { agentDescriptor, type AttributionLine, type RpcConnection } from '@antumi/protocol'
import { Icon } from '../ui/Icon'
import { useShell } from '../app/store'
import { useCore } from '../core/core'
import { matchesKeybindingAction, useKeybindingLabel } from '../app/keybindings-store'
import '../conversation/performance.css'
import './diff-attribution.css'
import {
  anchorForLine,
  buildReviewLines,
  formatReviewQuote,
  formatReviewRequest,
  lineNumberOnSide,
  locateAnchor,
  pendingNotes,
  preferredSide,
  resolvedNotes,
  reviewNoteContext,
  sameAnchor,
  type ReviewLine,
  type ReviewNote,
  type ReviewSide
} from './diff-review'
import { findDiffMatches, stepDiffMatch } from './diff-find'
import { splitReviewRows, type SplitCell } from './split-diff'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

// 大 diff 首屏先渲染的行数；继续滚动或点“显示更多”时按批追加，避免一次建出上万行 DOM。
const INITIAL_LINES = 600
const LOAD_MORE_LINES = 600
// 从导览或查找跳进来时，以目标行为中心先渲染的上下文行数。
const FOCUS_CONTEXT = 200

type VisibleRange = { start: number; end: number }
type DiffLayout = 'unified' | 'split'
type ActiveLine = { index: number; side: ReviewSide }
type FindState = { open: boolean; query: string; index: number }

const EMPTY_NOTES: ReviewNote[] = []
const LAYOUT_KEY = 'assay.diffLayout'
const NOTES_PREFIX = 'assay.diffNotes.v1:'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function storedNote(value: unknown): ReviewNote | null {
  if (!isRecord(value)) return null
  const { id, text, resolved, anchor } = value
  if (typeof id !== 'string' || typeof text !== 'string' || typeof resolved !== 'boolean') return null
  if (!isRecord(anchor)) return null
  const { side, line, text: code } = anchor
  if (side !== 'old' && side !== 'new') return null
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) return null
  if (typeof code !== 'string') return null
  return { id, text, resolved, anchor: { side, line, text: code } }
}

// 批注按“会话 + diff 作用域 + 文件”存放：同一文件的工作区 diff、某次提交、
// 某次分支对比各自独立；diff 内容刷新时 key 不变，批注会恢复并按锚点重定位。
function notesStorageKey(conversationId: string, path: string, diffKey: string | undefined): string {
  return `${NOTES_PREFIX}${conversationId}\u0000${diffKey ?? 'worktree'}\u0000${path}`
}

function loadNotes(key: string): ReviewNote[] {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry) => {
      const note = storedNote(entry)
      return note ? [note] : []
    })
  } catch {
    // 损坏或被禁用的存储只让批注不恢复，不影响 diff 阅读。
    return []
  }
}

function saveNotes(key: string, notes: readonly ReviewNote[]): void {
  try {
    if (notes.length) localStorage.setItem(key, JSON.stringify(notes))
    else localStorage.removeItem(key)
  } catch {
    // A blocked store only forgets drafts; the diff stays usable.
  }
}

function loadLayout(): DiffLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'split' ? 'split' : 'unified'
  } catch {
    return 'unified'
  }
}

function newNoteId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function focusLineIndex(lines: readonly ReviewLine[], focus: { newNo: number | null; oldNo: number | null } | null): number {
  if (!focus) return -1
  if (focus.newNo !== null) {
    const at = lines.findIndex((line) => line.newNo === focus.newNo)
    if (at >= 0) return at
  }
  if (focus.oldNo !== null) return lines.findIndex((line) => line.oldNo === focus.oldNo)
  return -1
}

// 有定位点时围绕目标行开窗；否则从文件开头开始。两种都只建一小段 DOM。
function initialRange(lines: readonly ReviewLine[], focus: { newNo: number | null; oldNo: number | null } | null): VisibleRange {
  const at = focusLineIndex(lines, focus)
  if (at < 0) return { start: 0, end: Math.min(lines.length, INITIAL_LINES) }
  return {
    start: Math.max(0, at - FOCUS_CONTEXT),
    end: Math.min(lines.length, at + FOCUS_CONTEXT)
  }
}

// 增行的归属标记：持久记录优先；后端不可用（storedByHash 为 null）时退回本轮工具输入的启发式。
function OwnerMark({
  line,
  storedByHash,
  agentLines
}: {
  line: ReviewLine
  storedByHash: ReadonlyMap<string, AttributionLine> | null
  agentLines: ReadonlySet<string>
}) {
  if (line.tone !== 'add') return <span className="review-owner" />
  const stored = storedByHash?.get(line.hash)
  if (stored) {
    return (
      <span
        className="review-owner agent"
        title={`${agentDescriptor(stored.agent).label} 写入 · 轮次 ${stored.stageId} · ${new Date(stored.at).toLocaleString()}`}
      >
        A
      </span>
    )
  }
  if (storedByHash === null && agentLines.has(line.content.trim())) {
    return (
      <span className="review-owner agent heuristic" title="本轮 Agent 写入（尚未持久化，按工具输入推断）">
        A
      </span>
    )
  }
  return (
    <span className="review-owner human" title="人工修改，或不是本轮 Agent 写入">
      你
    </span>
  )
}

function CommentEditor({
  draft,
  onDraftChange,
  onAdd,
  onCancel
}: {
  draft: string
  onDraftChange: (value: string) => void
  onAdd: () => void
  onCancel: () => void
}) {
  // 提交组合来自统一注册表，默认 Ctrl/Cmd+Enter；普通 Enter 仍留给换行。
  const submitShortcut = useKeybindingLabel('submit-form')
  return (
    <div className="diff-comment">
      <AutoGrowTextarea
        autoFocus
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            onCancel()
            return
          }
          if (matchesKeybindingAction('submit-form', event)) {
            event.preventDefault()
            onAdd()
          }
        }}
        placeholder={submitShortcut ? `写在这行的评审意见，${submitShortcut} 添加` : '写在这行的评审意见'}
      />
      <div className="diff-comment-actions">
        <button
          type="button"
          className="btn small primary"
          title={submitShortcut ? `添加批注（${submitShortcut}）` : '添加批注'}
          disabled={!draft.trim()}
          onClick={onAdd}
        >
          添加批注
        </button>
        <button type="button" className="btn small ghost" onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  )
}

// 统一视图的一行。hunk/文件头只作分隔标题，不接收批注。
const DiffLineRow = memo(function DiffLineRow({
  line,
  index,
  activeSide,
  flash,
  findHit,
  findCurrent,
  commented,
  storedByHash,
  agentLines,
  draft,
  onActivate,
  onDraftChange,
  onAdd,
  onCancel
}: {
  line: ReviewLine
  index: number
  activeSide: ReviewSide | null
  flash: boolean
  findHit: boolean
  findCurrent: boolean
  commented: boolean
  storedByHash: ReadonlyMap<string, AttributionLine> | null
  agentLines: ReadonlySet<string>
  // 只有正在编辑的行才拿到草稿和回调；其他行保持引用稳定，追加批次时不重渲染。
  draft: string | null
  onActivate: (index: number, side: ReviewSide) => void
  onDraftChange: ((value: string) => void) | undefined
  onAdd: (() => void) | undefined
  onCancel: (() => void) | undefined
}) {
  const marked = `${flash ? ' focus' : ''}${findHit ? ' find-hit' : ''}${findCurrent ? ' find-current' : ''}${commented ? ' has-note' : ''}`
  if (line.tone === 'hunk' || line.tone === 'meta') {
    return (
      <div className={`review-line-wrap is-${line.tone}`} data-line-index={index}>
        <div className={`review-line ${line.tone}`}>
          <span className="review-no" />
          <span className="review-no" />
          <span className="review-sign" />
          <span className="review-owner" />
          <span className="review-code">{line.text || ' '}</span>
        </div>
      </div>
    )
  }
  return (
    <div className={`review-line-wrap${marked}`} data-line-index={index}>
      <button type="button" className={`review-line ${line.tone}`} onClick={() => onActivate(index, preferredSide(line))} title="点击添加评审意见">
        <span className="review-no">{line.oldNo ?? ''}</span>
        <span className="review-no">{line.newNo ?? ''}</span>
        <span className="review-sign">{line.tone === 'add' ? '+' : line.tone === 'del' ? '−' : ''}</span>
        <OwnerMark line={line} storedByHash={storedByHash} agentLines={agentLines} />
        <span className="review-code">{line.content || ' '}</span>
      </button>
      {activeSide && draft !== null && onDraftChange && onAdd && onCancel ? (
        <CommentEditor draft={draft} onDraftChange={onDraftChange} onAdd={onAdd} onCancel={onCancel} />
      ) : null}
    </div>
  )
})

// 并排视图的一个格子：只显示这一侧的侧别、行号和代码。
// 下标仍与统一视图一致，查找/导览用同一个 data-line-index。
const SplitCellRow = memo(function SplitCellRow({
  cell,
  side,
  flash,
  findHit,
  findCurrent,
  commented,
  storedByHash,
  agentLines,
  onActivate
}: {
  cell: SplitCell
  side: ReviewSide
  flash: boolean
  findHit: boolean
  findCurrent: boolean
  commented: boolean
  storedByHash: ReadonlyMap<string, AttributionLine> | null
  agentLines: ReadonlySet<string>
  onActivate: (index: number, side: ReviewSide) => void
}) {
  const { line, index } = cell
  const number = lineNumberOnSide(line, side)
  const sign = side === 'old' && line.tone === 'del' ? '−' : side === 'new' && line.tone === 'add' ? '+' : ''
  const marked = `${flash ? ' focus' : ''}${findHit ? ' find-hit' : ''}${findCurrent ? ' find-current' : ''}${commented ? ' has-note' : ''}`
  return (
    <button
      type="button"
      className={`review-line split-cell ${line.tone}${marked}`}
      data-line-index={index}
      data-side={side}
      onClick={() => onActivate(index, side)}
      title="点击添加评审意见"
    >
      <span className="review-no">{number ?? ''}</span>
      <span className="review-sign">{sign}</span>
      {side === 'new' ? (
        <OwnerMark line={line} storedByHash={storedByHash} agentLines={agentLines} />
      ) : (
        <span className="review-owner" />
      )}
      <span className="review-code">{line.content || ' '}</span>
    </button>
  )
})

// A diff that can carry review notes and search its own lines: click a line, write the note,
// send them all back to the conversation's agent in one message.
export function DiffView({
  rpc,
  conversationId,
  path,
  text,
  agentLines,
  focus = null,
  attributionNonce = 0,
  diffKey,
  notify
}: {
  rpc: RpcConnection
  conversationId: string
  path: string
  text: string
  agentLines: ReadonlySet<string>
  // 从导览点进来的目标行；newNo 优先，删除行只有 oldNo，null 表示只打开文件。
  focus?: { newNo: number | null; oldNo: number | null } | null
  // 每次重新打开或写入归属后递增，强制重新读取持久归属并重新定位。
  attributionNonce?: number
  // diff 的作用域（工作区/提交/分支对比）；批注按它和文件路径分别保存。
  diffKey?: string
  notify: (message: string) => void
}) {
  const lines = useMemo(() => buildReviewLines(text), [text])
  const listRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  // 展开“显示更早”会在列表顶部插入行；记住插入前视口到列表底部的距离，渲染后抵消新增高度。
  const prependAnchor = useRef<number | null>(null)
  const [flashLine, setFlashLine] = useState<number | null>(null)
  // 新增行和上下文行有 newNo，删除行只有 oldNo；优先按新行号定位。
  const focusIndex = useMemo(() => {
    if (!focus) return -1
    if (focus.newNo !== null) return lines.findIndex((line) => line.newNo === focus.newNo)
    if (focus.oldNo !== null) return lines.findIndex((line) => line.oldNo === focus.oldNo)
    return -1
  }, [focus, lines])
  const insertComposer = useShell((state) => state.insertComposer)
  const [active, setActive] = useState<ActiveLine | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [range, setRange] = useState<VisibleRange>(() => initialRange(lines, focus))
  // null 表示后端不可用或尚在读取，继续用 agentLines 的本轮推断；数组（含空数组）
  // 表示持久归属已读到，以它为准：哈希对不上的行就是人工改过。
  const [storedLines, setStoredLines] = useState<readonly AttributionLine[] | null>(null)
  const [layout, setLayout] = useState<DiffLayout>(loadLayout)
  const [find, setFind] = useState<FindState>({ open: false, query: '', index: -1 })
  const findInputRef = useRef<HTMLInputElement | null>(null)
  // 查找入口和设置页读同一份键位，重绑后提示同步更新。
  const findShortcut = useKeybindingLabel('find-in-diff')

  const notesKey = useMemo(() => notesStorageKey(conversationId, path, diffKey), [conversationId, path, diffKey])
  // key 和列表放在一起，避免切换文件的同一帧把上一个文件的批注写进新 key。
  const [noteState, setNoteState] = useState(() => ({ key: notesKey, list: loadNotes(notesKey) }))
  const comments = noteState.key === notesKey ? noteState.list : EMPTY_NOTES

  useEffect(() => {
    setNoteState((current) => (current.key === notesKey ? current : { key: notesKey, list: loadNotes(notesKey) }))
  }, [notesKey])

  useEffect(() => {
    if (noteState.key !== notesKey) return
    saveNotes(notesKey, noteState.list)
  }, [notesKey, noteState])

  const updateComments = useCallback(
    (change: (list: ReviewNote[]) => ReviewNote[]) => {
      setNoteState((current) => (current.key === notesKey ? { ...current, list: change(current.list) } : current))
    },
    [notesKey]
  )

  useEffect(() => {
    let live = true
    setStoredLines(null)
    void rpc
      .call('attribution.read', { conversationId, path })
      .then((result) => {
        if (live) setStoredLines(result.lines)
      })
      // 旧 core 没有这个 RPC，或读取失败：退回本轮工具输入的启发式。
      .catch(() => {
        if (live) setStoredLines(null)
      })
    return () => {
      live = false
    }
  }, [rpc, conversationId, path, attributionNonce])

  const storedByHash = useMemo(
    () => (storedLines === null ? null : new Map(storedLines.map((line) => [line.hash, line]))),
    [storedLines]
  )

  // 换文件或换 diff 作用域时丢弃当前编辑框；批注本身由 notesKey 对应的存储恢复。
  useEffect(() => {
    setActive(null)
    setDraft('')
  }, [notesKey])

  // diff 内容刷新后行下标可能整体平移，正在编辑的批注不能继续挂在旧下标上。
  useEffect(() => {
    setActive(null)
    setDraft('')
  }, [lines])

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, layout)
    } catch {
      // The layout is a convenience; a blocked store only forgets it.
    }
  }, [layout])

  // 文件或定位点变化时重新开窗；重新打开同一个 diff（nonce 变化）也回到首批。
  useEffect(() => {
    setRange(initialRange(lines, focus))
  }, [lines, focus, attributionNonce])

  // 只在主动向前展开时校正滚动位置；普通追加和重新开窗保持原样。
  useLayoutEffect(() => {
    const element = listRef.current
    const anchor = prependAnchor.current
    if (!element || anchor === null) return
    prependAnchor.current = null
    element.scrollTop = element.scrollHeight - anchor
  }, [range])

  const showEarlier = () => {
    const element = listRef.current
    if (!element) return
    prependAnchor.current = element.scrollHeight - element.scrollTop
    setRange((current) => ({ ...current, start: Math.max(0, current.start - LOAD_MORE_LINES) }))
  }

  // 目标行可能在后续批次里；定位一次后记住，避免追加批次时把用户再拽回目标行。
  const located = useRef('')
  const flashTimer = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (focusIndex < 0) {
      setFlashLine(null)
      located.current = ''
      return
    }
    const key = `${focusIndex}:${attributionNonce}`
    if (located.current === key) return
    const target = listRef.current?.querySelector(`[data-line-index="${focusIndex}"]`)
    if (!(target instanceof HTMLElement)) return
    located.current = key
    setFlashLine(focusIndex)
    target.scrollIntoView({ block: 'center' })
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlashLine(null), 1800)
  }, [focusIndex, attributionNonce, range])

  useEffect(() => () => window.clearTimeout(flashTimer.current), [])

  // 行内点击用稳定回调：列表分批追加时，已渲染的行走 memo 比较，不重复绑定闭包。
  const commentsRef = useRef(comments)
  commentsRef.current = comments
  const activeRef = useRef(active)
  activeRef.current = active
  const linesRef = useRef(lines)
  linesRef.current = lines

  const activate = useCallback((index: number, side: ReviewSide) => {
    const current = activeRef.current
    const next = current && current.index === index && current.side === side ? null : { index, side }
    setActive(next)
    if (!next) {
      setDraft('')
      return
    }
    const line = linesRef.current[index]
    const anchor = line ? anchorForLine(line, side) : null
    const existing = anchor ? commentsRef.current.find((note) => sameAnchor(note.anchor, anchor)) : undefined
    setDraft(existing?.text ?? '')
  }, [])

  const cancelComment = useCallback(() => {
    setActive(null)
    setDraft('')
  }, [])

  // 已解决的批注折叠起来，引用和发送都只带上还没处理的意见。
  const pending = useMemo(() => pendingNotes(comments), [comments])
  const resolved = useMemo(() => resolvedNotes(comments), [comments])
  const commentedIndexes = useMemo(() => {
    const found = new Set<number>()
    for (const note of comments) {
      const at = locateAnchor(lines, note.anchor)
      if (at >= 0) found.add(at)
    }
    return found
  }, [comments, lines])

  // 复用输入框通道：把定位、代码和意见拼成引用文本，用户可继续补充后再发送。
  const quote = () => {
    if (!pending.length) return
    insertComposer(formatReviewQuote(path, lines, pending))
    notify(`已把 ${pending.length} 条评审意见引用到输入框`)
    // 引用后清空，避免引用文本和直接发送重复提交同一批意见。
    updateComments(() => [])
  }

  const addComment = () => {
    const note = draft.trim()
    const current = activeRef.current
    if (!current || !note) return
    const line = linesRef.current[current.index]
    const anchor = line ? anchorForLine(line, current.side) : null
    if (!anchor) return
    updateComments((list) => [
      ...list.filter((item) => !sameAnchor(item.anchor, anchor)),
      { id: newNoteId(), anchor, text: note, resolved: false }
    ])
    setDraft('')
    setActive(null)
  }

  const toggleResolved = (id: string) => {
    updateComments((list) => list.map((note) => (note.id === id ? { ...note, resolved: !note.resolved } : note)))
    // 收起或重新打开批注时关闭编辑框，避免输入焦点留在已折叠的内容里。
    cancelComment()
  }

  const send = async () => {
    if (!pending.length || sending) return
    setSending(true)
    try {
      // 批量批注同时写入任务复验清单；旧 core 没有批量 RPC 时保持只发消息，不阻断主流程。
      const taskId = useCore.getState().conversations.find((each) => each.id === conversationId)?.taskId
      let reviewFailure: string | null = null
      if (taskId && rpc.features.includes('task-review-batch')) {
        const labels = pending.map((note) => {
          const { lineNumber } = reviewNoteContext(lines, note)
          return `${path}:${lineNumber} ${note.text}`.slice(0, 500)
        })
        try {
          await rpc.call('tasks.addReviewNotes', { id: taskId, conversationId, labels })
        } catch (error) {
          reviewFailure = error instanceof Error ? error.message : String(error)
        }
      }
      // queue: 让评审意见在 Agent 当前回合结束后发送，不打断正在执行的工作。
      const body = formatReviewRequest(path, lines, pending)
      await rpc.call('conversations.send', { id: conversationId, text: body, queue: true })
      notify(reviewFailure
        ? `已把 ${pending.length} 条评审意见发给 Agent，但复验清单保存失败：${reviewFailure}`
        : taskId ? `已把 ${pending.length} 条评审意见发给 Agent 并加入复验清单` : `已把 ${pending.length} 条评审意见发给 Agent`)
      updateComments(() => [])
    } catch (error) {
      notify(`发送评审意见失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setSending(false)
    }
  }

  // 查找只搜索已加载的 diff 行；命中行不在当前窗口时先扩窗，再滚到它。
  const matches = useMemo(() => findDiffMatches(lines, find.query), [lines, find.query])
  const currentMatch = matches.length ? Math.min(Math.max(find.index, 0), matches.length - 1) : -1
  const currentHit = currentMatch >= 0 ? matches[currentMatch] : undefined
  const hitSet = useMemo(() => new Set(matches), [matches])

  useEffect(() => {
    if (!find.open) return
    const at = matches[currentMatch]
    if (at === undefined) return
    setRange((current) =>
      at >= current.start && at < current.end
        ? current
        : { start: Math.max(0, at - FOCUS_CONTEXT), end: Math.min(lines.length, at + FOCUS_CONTEXT) }
    )
  }, [find.open, matches, currentMatch, lines.length])

  useEffect(() => {
    if (!find.open) return
    const at = matches[currentMatch]
    if (at === undefined) return
    const target = listRef.current?.querySelector<HTMLElement>(`[data-line-index="${at}"]`)
    target?.scrollIntoView({ block: 'center' })
  }, [find.open, currentMatch, range, matches])

  useEffect(() => {
    if (!find.open) return
    const input = findInputRef.current
    input?.focus()
    input?.select()
  }, [find.open])

  // 只在焦点位于本 diff 内时接管查找组合，别抢走终端、编辑器和页面自己的查找。
  // matchesKeybindingAction 在事件发生时读取最新覆盖值，重绑后无需重新绑定监听。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesKeybindingAction('find-in-diff', event)) return
      const root = rootRef.current
      const activeElement = document.activeElement
      if (!root || !activeElement || activeElement === document.body || !root.contains(activeElement)) return
      event.preventDefault()
      event.stopPropagation()
      setFind((current) => ({ ...current, open: true }))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const openFind = () => setFind((current) => ({ ...current, open: true }))
  const closeFind = () => setFind({ open: false, query: '', index: -1 })
  const stepFind = useCallback((delta: 1 | -1) => {
    setFind((current) => {
      const hits = findDiffMatches(linesRef.current, current.query)
      return { ...current, index: stepDiffMatch(current.index, hits.length, delta) }
    })
  }, [])

  const splitRows = useMemo(() => splitReviewRows(lines), [lines])
  const visibleSplitRows = useMemo(
    () =>
      splitRows.filter((row) =>
        row.kind === 'full'
          ? row.cell.index >= range.start && row.cell.index < range.end
          : (row.left !== null && row.left.index >= range.start && row.left.index < range.end) ||
            (row.right !== null && row.right.index >= range.start && row.right.index < range.end)
      ),
    [splitRows, range]
  )

  const commentRow = (comment: ReviewNote) => {
    const { lineNumber, code, lineIndex } = reviewNoteContext(lines, comment)
    const stale = lineIndex < 0
    return (
      <div className={`diff-comment-row${comment.resolved ? ' resolved' : ''}${stale ? ' stale' : ''}`} key={comment.id}>
        <span className="mono diff-comment-loc" title={`${stale ? '当前 diff 中未找到这一行；' : ''}${path}:${lineNumber}`}>
          {path}:<b>{lineNumber}</b>
        </span>
        <button type="button" className="btn small ghost diff-comment-resolve" onClick={() => toggleResolved(comment.id)}>
          {comment.resolved ? '重新打开' : '标记已解决'}
        </button>
        <button
          type="button"
          className="icon-btn tiny diff-comment-delete"
          aria-label="删除批注"
          onClick={() => updateComments((list) => list.filter((each) => each.id !== comment.id))}
        >
          ×
        </button>
        <code className="diff-comment-code" title={code}>
          {code}
        </code>
        <span className="diff-comment-text">{comment.text}</span>
        {stale ? <span className="diff-comment-stale">当前 diff 中未找到锚点行，发送时保留原行号和代码。</span> : null}
      </div>
    )
  }

  return (
    <div className="diff-review" ref={rootRef}>
      <div className="diff-legend">
        <span>A</span> Agent 写入 · <span>你</span> 其他或人工改过
        <span className="diff-attribution-state">{storedLines === null ? '按本轮工具输入推断' : '持久归属'}</span>
        <div className="diff-tools">
          <div className="diff-layout-toggle" role="group" aria-label="Diff 布局">
            <button type="button" aria-pressed={layout === 'unified'} onClick={() => setLayout('unified')}>
              统一
            </button>
            <button type="button" aria-pressed={layout === 'split'} onClick={() => setLayout('split')}>
              并排
            </button>
          </div>
          <button
            type="button"
            className="icon-btn tiny diff-find-toggle"
            aria-label="在 diff 中查找"
            title={findShortcut ? `在 diff 中查找（${findShortcut}）` : '在 diff 中查找'}
            aria-pressed={find.open}
            onClick={openFind}
          >
            <Icon name="search" size={11} />
          </button>
        </div>
      </div>
      {find.open ? (
        <div className="diff-find" role="search">
          <Icon name="search" size={11} />
          <input
            ref={findInputRef}
            value={find.query}
            placeholder="在已加载的 diff 行中查找…"
            aria-label="在 diff 中查找"
            onChange={(event) => setFind((current) => ({ ...current, query: event.target.value, index: 0 }))}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closeFind()
              } else if (event.key === 'Enter') {
                event.preventDefault()
                stepFind(event.shiftKey ? -1 : 1)
              }
            }}
          />
          <span className="diff-find-count">{matches.length ? `${currentMatch + 1}/${matches.length}` : '0/0'}</span>
          <button type="button" className="diff-find-step" aria-label="上一个匹配" title="上一个（Shift+Enter）" disabled={!matches.length} onClick={() => stepFind(-1)}>
            ↑
          </button>
          <button type="button" className="diff-find-step" aria-label="下一个匹配" title="下一个（Enter）" disabled={!matches.length} onClick={() => stepFind(1)}>
            ↓
          </button>
          <button type="button" className="diff-find-step" aria-label="关闭查找" title="关闭（Esc）" onClick={closeFind}>
            ×
          </button>
        </div>
      ) : null}
      <div
        className={`diff-lines layout-${layout}`}
        ref={listRef}
        onScroll={(event) => {
          // 快到底部时追加下一批，滚动阅读不中断；按钮仍作为键盘/触屏的显式入口。
          const element = event.currentTarget
          if (element.scrollHeight - element.scrollTop - element.clientHeight < 160) {
            setRange((current) =>
              current.end >= lines.length ? current : { ...current, end: Math.min(lines.length, current.end + LOAD_MORE_LINES) }
            )
          }
        }}
      >
        {range.start > 0 ? (
          <div className="diff-more top">
            <span>前面还有 {range.start} 行</span>
            <button type="button" className="btn small ghost" onClick={showEarlier}>
              显示更早的 {Math.min(LOAD_MORE_LINES, range.start)} 行
            </button>
          </div>
        ) : null}
        {layout === 'unified'
          ? lines.slice(range.start, range.end).map((line, offset) => {
              const index = range.start + offset
              const isActive = active?.index === index
              return (
                <DiffLineRow
                  key={index}
                  line={line}
                  index={index}
                  activeSide={isActive ? (active?.side ?? null) : null}
                  flash={flashLine === index}
                  findHit={hitSet.has(index)}
                  findCurrent={currentHit === index}
                  commented={commentedIndexes.has(index)}
                  storedByHash={storedByHash}
                  agentLines={agentLines}
                  draft={isActive ? draft : null}
                  onDraftChange={isActive ? setDraft : undefined}
                  onAdd={isActive ? addComment : undefined}
                  onCancel={isActive ? cancelComment : undefined}
                  onActivate={activate}
                />
              )
            })
          : visibleSplitRows.map((row) => {
              if (row.kind === 'full') {
                return (
                  <DiffLineRow
                    key={`full:${row.cell.index}`}
                    line={row.cell.line}
                    index={row.cell.index}
                    activeSide={null}
                    flash={flashLine === row.cell.index}
                    findHit={hitSet.has(row.cell.index)}
                    findCurrent={currentHit === row.cell.index}
                    commented={commentedIndexes.has(row.cell.index)}
                    storedByHash={storedByHash}
                    agentLines={agentLines}
                    draft={null}
                    onDraftChange={undefined}
                    onAdd={undefined}
                    onCancel={undefined}
                    onActivate={activate}
                  />
                )
              }
              const activeHere =
                active !== null && (row.left?.index === active.index || row.right?.index === active.index)
              return (
                <div className="diff-split-wrap" key={`pair:${row.left?.index ?? 'x'}:${row.right?.index ?? 'x'}`}>
                  <div className="diff-split-row">
                    {row.left ? (
                      <SplitCellRow
                        cell={row.left}
                        side="old"
                        flash={flashLine === row.left.index}
                        findHit={hitSet.has(row.left.index)}
                        findCurrent={currentHit === row.left.index}
                        commented={commentedIndexes.has(row.left.index)}
                        storedByHash={storedByHash}
                        agentLines={agentLines}
                        onActivate={activate}
                      />
                    ) : (
                      <span className="diff-split-empty" aria-hidden="true" />
                    )}
                    {row.right ? (
                      <SplitCellRow
                        cell={row.right}
                        side="new"
                        flash={flashLine === row.right.index}
                        findHit={hitSet.has(row.right.index)}
                        findCurrent={currentHit === row.right.index}
                        commented={commentedIndexes.has(row.right.index)}
                        storedByHash={storedByHash}
                        agentLines={agentLines}
                        onActivate={activate}
                      />
                    ) : (
                      <span className="diff-split-empty" aria-hidden="true" />
                    )}
                  </div>
                  {activeHere ? (
                    <CommentEditor draft={draft} onDraftChange={setDraft} onAdd={addComment} onCancel={cancelComment} />
                  ) : null}
                </div>
              )
            })}
        {range.end < lines.length ? (
          <div className="diff-more">
            <span>其后还有 {lines.length - range.end} 行</span>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => setRange((current) => ({ ...current, end: Math.min(lines.length, current.end + LOAD_MORE_LINES) }))}
            >
              再显示 {Math.min(LOAD_MORE_LINES, lines.length - range.end)} 行
            </button>
          </div>
        ) : null}
      </div>
      {comments.length ? (
        <div className="diff-comments">
          {pending.length ? (
            <>
              <div className="section-label">评审意见 {pending.length}</div>
              {pending.map(commentRow)}
            </>
          ) : null}
          {resolved.length ? (
            <details className="diff-comments-resolved">
              <summary>已解决 {resolved.length}</summary>
              {resolved.map(commentRow)}
            </details>
          ) : null}
          {pending.length ? (
            <div className="diff-comment-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn small ghost" onClick={quote}>
                引用到输入框
              </button>
              <button type="button" className="btn primary" disabled={sending} onClick={() => void send()}>
                <Icon name="send" size={12} />
                {sending ? '发送中…' : `发送给 Agent（${pending.length}）`}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
