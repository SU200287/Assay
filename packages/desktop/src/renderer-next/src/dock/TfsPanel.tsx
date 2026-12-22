import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FileDiff, TfsChange, TfsChangeKind, TfsChangeset, TfsChangesetDetail, TfsChangesetFile, TfsIgnoreFile, TfsResolveMode, TfsStatus } from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from '../app/store'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'
import { confirmAction } from '../ui/confirm'
import { Icon } from '../ui/Icon'
import { RefreshCoalescer } from './refresh-coalescer'
import './tfs-panel.css'

const KIND_LABEL: Record<TfsChangeKind, string> = {
  add: '新增',
  edit: '修改',
  delete: '删除',
  rename: '重命名',
  merge: '合并',
  conflict: '冲突',
  branch: '分支',
  lock: '锁定',
  other: '其他'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// tf diff 返回空差异时按原因给出明确说明；拿不到原因才退回含糊提示。
function emptyDiffText(reason: FileDiff['emptyReason'], directory: boolean): string {
  if (reason === 'binary') return '该文件是二进制文件，无法显示文本差异。'
  if (reason === 'identical') {
    return directory
      ? '没有可显示的差异：文件夹内文件与服务器版本内容一致。'
      : '没有可显示的差异：本地文件与服务器版本内容一致（该文件可能只是已签出、未修改内容）。'
  }
  return '没有可显示的文本差异（可能是二进制文件或没有差异）。'
}

// 历史差异比较的是两个变更集版本，空差异不代表“本地与服务器一致”。
function emptyHistoryDiffText(reason: FileDiff['emptyReason']): string {
  if (reason === 'binary') return '该文件是二进制文件，无法显示文本差异。'
  if (reason === 'identical') return '这个变更集没有可显示的文本差异（可能只是重命名或属性变更）。'
  return '没有可显示的文本差异（可能是二进制文件或没有差异）。'
}

// TFS 页内层视图，对照 Git 页的「更改 / 历史」；历史在旧 core 不支持时隐藏。
const TFS_VIEWS = [
  { id: 'changes', label: '更改' },
  { id: 'history', label: '历史' }
] as const

type TfsView = (typeof TFS_VIEWS)[number]['id']

const HISTORY_PAGE_SIZE = 50

// 历史列表的一页：next 为下一页 offset，null 表示已到末尾；错误与列表分开保存。
type TfsHistoryState = {
  changesets: TfsChangeset[]
  next: number | null
  error: string | null
}

// 打开中的变更集详情：detail 未到且无错误时表示加载中。
type TfsHistoryReview = {
  id: number
  detail: TfsChangesetDetail | null
  error: string | null
}

type TfsHistoryDiff = {
  file: TfsChangesetFile
  changesetId: number
  text: string
  truncated: boolean
  loading: boolean
  error: string | null
  emptyReason?: FileDiff['emptyReason']
}

// 和 Git 页一样，把挂起更改折成目录树；目录只负责分组，文件行保留勾选和状态。
type TfsTreeEntry = { path: string }

type TfsTreeNode<T extends TfsTreeEntry = TfsChange> = {
  name: string
  path: string
  dirs: TfsTreeNode<T>[]
  files: T[]
}

type TfsMenuTarget = {
  x: number
  y: number
  path: string
  directory: boolean
}

function buildTfsTree<T extends TfsTreeEntry>(changes: readonly T[]): TfsTreeNode<T> {
  const root: TfsTreeNode<T> = { name: '', path: '', dirs: [], files: [] }
  for (const change of changes) {
    const parts = change.path.split(/[\\/]+/).filter(Boolean)
    if (parts.length === 0) continue
    let node = root
    for (const part of parts.slice(0, -1)) {
      let dir = node.dirs.find((each) => each.name === part)
      if (!dir) {
        dir = { name: part, path: node.path ? `${node.path}/${part}` : part, dirs: [], files: [] }
        node.dirs.push(dir)
      }
      node = dir
    }
    node.files.push(change)
  }
  const sort = (node: TfsTreeNode<T>) => {
    node.dirs.sort((left, right) => left.name.localeCompare(right.name))
    node.files.sort((left, right) => left.path.localeCompare(right.path))
    for (const dir of node.dirs) sort(dir)
  }
  sort(root)
  return root
}

function treeFiles<T extends TfsTreeEntry>(node: TfsTreeNode<T>): T[] {
  const files = [...node.files]
  for (const dir of node.dirs) files.push(...treeFiles(dir))
  return files
}

function fileNameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

// Git 树的状态点按 added/modified/deleted/renamed 着色；把 TFVC 的变更类型映射过去。
function dotKind(kind: TfsChangeKind): string {
  switch (kind) {
    case 'add':
    case 'branch':
      return 'added'
    case 'edit':
    case 'merge':
      return 'modified'
    case 'delete':
    case 'conflict':
      return 'deleted'
    case 'rename':
      return 'renamed'
    default:
      return 'other'
  }
}

// React 的 checkbox 没有 indeterminate 属性，只能通过 DOM 设置。
function TfsCheckbox({
  checked,
  indeterminate = false,
  disabled = false,
  label,
  onChange
}: {
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  label: string
  onChange: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      className="tfs-tree-check"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onChange={onChange}
    />
  )
}

function TfsTreeRows({
  node,
  depth,
  collapsed,
  onToggleDir,
  selected,
  onToggleFile,
  onToggleFiles,
  onOpenFile,
  onMenu
}: {
  node: TfsTreeNode
  depth: number
  collapsed: ReadonlySet<string>
  onToggleDir: (path: string) => void
  selected: ReadonlySet<string>
  onToggleFile: (change: TfsChange) => void
  onToggleFiles: (files: readonly TfsChange[], select: boolean) => void
  onOpenFile: (change: TfsChange) => void
  onMenu: (x: number, y: number, path: string, directory: boolean) => void
}) {
  return (
    <>
      {node.dirs.map((dir) => {
        const files = treeFiles(dir)
        // 冲突必须先解决，不能参与签入勾选。
        const selectable = files.filter((change) => !change.ignored && !change.conflict)
        const selectedCount = selectable.filter((change) => selected.has(change.path)).length
        const checked = selectable.length > 0 && selectedCount === selectable.length
        const indeterminate = selectedCount > 0 && selectedCount < selectable.length
        const isCollapsed = collapsed.has(dir.path)
        return (
          <div className="changed-dir" key={dir.path}>
            <div
              className="tfs-tree-dir-row"
              style={{ paddingLeft: 4 + depth * 12 }}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
                onMenu(event.clientX, event.clientY, dir.path, true)
              }}
            >
              <TfsCheckbox
                checked={checked}
                indeterminate={indeterminate}
                disabled={selectable.length === 0}
                label={`选择目录 ${dir.path}`}
                onChange={() => onToggleFiles(checked ? files : selectable, !checked)}
              />
              <button
                type="button"
                className="changed-dir-head"
                title={dir.path}
                aria-expanded={!isCollapsed}
                onClick={() => onToggleDir(dir.path)}
              >
                <Icon name="chevron" size={10} className="changed-dir-chevron" />
                <Icon name="folder" size={11} />
                <span className="changed-dir-name">{dir.name}</span>
                <span className="changed-dir-totals">
                  <span className="changed-dir-count">{files.length}</span>
                </span>
              </button>
            </div>
            {isCollapsed ? null : (
              <TfsTreeRows
                node={dir}
                depth={depth + 1}
                collapsed={collapsed}
                onToggleDir={onToggleDir}
                selected={selected}
                onToggleFile={onToggleFile}
                onToggleFiles={onToggleFiles}
                onOpenFile={onOpenFile}
                onMenu={onMenu}
              />
            )}
          </div>
        )
      })}
      {node.files.map((change) => {
        const conflict = change.conflict
        const label = conflict ? '冲突' : KIND_LABEL[change.kind]
        return (
          <div
            className={`changed-file${change.ignored && !conflict ? ' ignored' : ''}${conflict ? ' conflict' : ''}`}
            key={change.path}
            style={{ paddingLeft: 4 + depth * 12 }}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onMenu(event.clientX, event.clientY, change.path, false)
            }}
          >
            <TfsCheckbox
              checked={!conflict && selected.has(change.path)}
              disabled={conflict}
              label={`选择 ${change.path}`}
              onChange={() => onToggleFile(change)}
            />
            <button
              type="button"
              className="changed-file-main"
              title={`${change.path} · ${label}（点击查看差异）`}
              onClick={() => onOpenFile(change)}
            >
              <span
                className={`changed-file-dot ${conflict ? 'deleted' : dotKind(change.kind)}`}
                title={label}
                aria-hidden="true"
              />
              <span className="changed-file-name mono">{fileNameOf(change.path)}</span>
              {conflict ? <span className="tfs-tag conflict">冲突</span> : null}
              <span className="tfs-file-kind">{label}</span>
            </button>
          </div>
        )
      })}
    </>
  )
}

function TfsChangeTree({
  changes,
  selected,
  onToggleFile,
  onToggleFiles,
  onOpenFile,
  onMenu
}: {
  changes: readonly TfsChange[]
  selected: ReadonlySet<string>
  onToggleFile: (change: TfsChange) => void
  onToggleFiles: (files: readonly TfsChange[], select: boolean) => void
  onOpenFile: (change: TfsChange) => void
  onMenu: (x: number, y: number, path: string, directory: boolean) => void
}) {
  const tree = useMemo(() => buildTfsTree(changes), [changes])
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const toggleDir = useCallback((path: string) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])
  return (
    <div className="changed-tree">
      <TfsTreeRows
        node={tree}
        depth={0}
        collapsed={collapsed}
        onToggleDir={toggleDir}
        selected={selected}
        onToggleFile={onToggleFile}
        onToggleFiles={onToggleFiles}
        onOpenFile={onOpenFile}
        onMenu={onMenu}
      />
    </div>
  )
}

// 变更集详情里的只读文件树：按目录分组、点文件查看该版本差异，不带签入勾选框。
function TfsChangesetTreeRows({
  node,
  depth,
  collapsed,
  onToggleDir,
  onOpen
}: {
  node: TfsTreeNode<TfsChangesetFile>
  depth: number
  collapsed: ReadonlySet<string>
  onToggleDir: (path: string) => void
  onOpen: (file: TfsChangesetFile) => void
}) {
  return (
    <>
      {node.dirs.map((dir) => {
        const isCollapsed = collapsed.has(dir.path)
        return (
          <div className="changed-dir" key={dir.path}>
            <button
              type="button"
              className="changed-dir-head"
              title={dir.path}
              aria-expanded={!isCollapsed}
              style={{ paddingLeft: 4 + depth * 12 }}
              onClick={() => onToggleDir(dir.path)}
            >
              <Icon name="chevron" size={10} className="changed-dir-chevron" />
              <Icon name="folder" size={11} />
              <span className="changed-dir-name">{dir.name}</span>
              <span className="changed-dir-totals">
                <span className="changed-dir-count">{treeFiles(dir).length}</span>
              </span>
            </button>
            {isCollapsed ? null : (
              <TfsChangesetTreeRows
                node={dir}
                depth={depth + 1}
                collapsed={collapsed}
                onToggleDir={onToggleDir}
                onOpen={onOpen}
              />
            )}
          </div>
        )
      })}
      {node.files.map((file) => {
        const label = KIND_LABEL[file.kind]
        return (
          <div
            className="changed-file"
            key={`${file.serverPath}:${file.path}`}
            style={{ paddingLeft: 4 + depth * 12 }}
          >
            <button
              type="button"
              className="changed-file-main"
              title={`${file.path} · ${label}（点击查看该版本的差异）`}
              onClick={() => onOpen(file)}
            >
              <span className={`changed-file-dot ${dotKind(file.kind)}`} title={label} aria-hidden="true" />
              <span className="changed-file-name mono">{fileNameOf(file.path)}</span>
              <span className="tfs-file-kind">{label}</span>
            </button>
          </div>
        )
      })}
    </>
  )
}

function TfsChangesetTree({
  files,
  onOpen
}: {
  files: readonly TfsChangesetFile[]
  onOpen: (file: TfsChangesetFile) => void
}) {
  const tree = useMemo(() => buildTfsTree(files), [files])
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const toggleDir = useCallback((path: string) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])
  return (
    <div className="changed-tree tfs-change-tree">
      <TfsChangesetTreeRows
        node={tree}
        depth={0}
        collapsed={collapsed}
        onToggleDir={toggleDir}
        onOpen={onOpen}
      />
    </div>
  )
}

// TFS「历史」视图：列出变更集，点一条看详情（作者、日期、说明、更改文件），点文件看该变更集里的差异。
// 只在 core 提供 tfs-history 时挂载；refreshRef 让页头的刷新按钮复用同一个刷新入口。
function TfsHistoryView({
  project,
  refreshRef
}: {
  project: string
  refreshRef: { current: (() => void) | null }
}) {
  const rpc = useCore((state) => state.rpc)
  const [revision, setRevision] = useState(0)
  const [history, setHistory] = useState<TfsHistoryState | null>(null)
  const [loading, setLoading] = useState(false)
  const [more, setMore] = useState(false)
  const [review, setReview] = useState<TfsHistoryReview | null>(null)
  const [diff, setDiff] = useState<TfsHistoryDiff | null>(null)
  const historyRequest = useRef(0)
  const reviewRequest = useRef(0)
  const diffRequest = useRef(0)

  const reload = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    refreshRef.current = reload
    return () => {
      refreshRef.current = null
    }
  }, [refreshRef, reload])

  // 进入历史页、切换项目或手动刷新时重读第一页，并关掉旧的详情/差异视图。
  useEffect(() => {
    if (!rpc || !project) return
    let cancelled = false
    const requestId = ++historyRequest.current
    reviewRequest.current += 1
    diffRequest.current += 1
    setLoading(true)
    setMore(false)
    setHistory(null)
    setReview(null)
    setDiff(null)
    void (async () => {
      try {
        const result = await rpc.call('tfs.history', { project, offset: 0, limit: HISTORY_PAGE_SIZE })
        if (cancelled || historyRequest.current !== requestId) return
        setHistory({ changesets: result.changesets, next: result.next, error: null })
      } catch (failure) {
        if (cancelled || historyRequest.current !== requestId) return
        setHistory({ changesets: [], next: null, error: errorText(failure) })
      } finally {
        if (!cancelled && historyRequest.current === requestId) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [rpc, project, revision])

  const loadMore = async () => {
    if (!rpc || !project || !history || history.next === null || more) return
    const offset = history.next
    const requestId = ++historyRequest.current
    setMore(true)
    try {
      const result = await rpc.call('tfs.history', { project, offset, limit: HISTORY_PAGE_SIZE })
      if (historyRequest.current !== requestId) return
      setHistory((current) => {
        // 请求期间列表被刷新过时丢弃旧分页结果，避免同一页追加两次。
        if (!current || current.next !== offset) return current
        return { changesets: [...current.changesets, ...result.changesets], next: result.next, error: null }
      })
    } catch (failure) {
      if (historyRequest.current !== requestId) return
      const message = errorText(failure)
      setHistory((current) => (current ? { ...current, error: message } : current))
    } finally {
      if (historyRequest.current === requestId) setMore(false)
    }
  }

  const openChangeset = async (id: number) => {
    if (!rpc || !project) return
    const requestId = ++reviewRequest.current
    diffRequest.current += 1
    setDiff(null)
    setReview({ id, detail: null, error: null })
    try {
      const detail = await rpc.call('tfs.changeset', { project, changeset: id })
      if (reviewRequest.current !== requestId) return
      setReview({ id, detail, error: null })
    } catch (failure) {
      if (reviewRequest.current !== requestId) return
      setReview({ id, detail: null, error: errorText(failure) })
    }
  }

  const closeReview = () => {
    reviewRequest.current += 1
    diffRequest.current += 1
    setReview(null)
    setDiff(null)
  }

  const openFileDiff = async (file: TfsChangesetFile) => {
    if (!rpc || !project || !review?.detail) return
    const changesetId = review.detail.changeset.id
    const requestId = ++diffRequest.current
    setDiff({ file, changesetId, text: '', truncated: false, loading: true, error: null })
    try {
      const result = await rpc.call('tfs.changesetDiff', { project, changeset: changesetId, file: file.serverPath })
      if (diffRequest.current !== requestId) return
      setDiff({
        file,
        changesetId,
        text: result.diff,
        truncated: result.truncated,
        loading: false,
        error: null,
        emptyReason: result.emptyReason
      })
    } catch (failure) {
      if (diffRequest.current !== requestId) return
      setDiff({ file, changesetId, text: '', truncated: false, loading: false, error: errorText(failure) })
    }
  }

  const closeDiff = () => {
    diffRequest.current += 1
    setDiff(null)
  }

  if (diff) {
    return (
      <div className="tfs-diff-view tfs-history-diff">
        <div className="diff-head">
          <span className="diff-file mono">{diff.file.path}</span>
          <span className="tfs-diff-scope">变更集 {diff.changesetId} · {KIND_LABEL[diff.file.kind]}</span>
          <button type="button" className="btn small ghost" onClick={closeDiff}>
            返回变更集
          </button>
        </div>
        {diff.loading ? (
          <div className="note">正在读取差异…</div>
        ) : diff.error ? (
          <div className="tfs-error" role="alert">{diff.error}</div>
        ) : (
          <pre className="real-diff tfs-diff-text">
            {diff.text || emptyHistoryDiffText(diff.emptyReason)}
          </pre>
        )}
        {diff.truncated ? <div className="note">差异过大，只显示前面部分。</div> : null}
      </div>
    )
  }

  if (review) {
    const detail = review.detail
    return (
      <div className="tfs-review">
        <div className="diff-head">
          <span className="diff-file mono">变更集 {review.id}</span>
          <span className="tfs-diff-scope">变更集详情</span>
          <button type="button" className="btn small ghost" onClick={closeReview}>
            返回历史
          </button>
        </div>
        {detail ? (
          <>
            <div className="tfs-review-meta">
              <span>{detail.changeset.author || '未知用户'}</span>
              {detail.changeset.date !== null ? (
                <span>{new Date(detail.changeset.date).toLocaleString()}</span>
              ) : null}
            </div>
            {detail.changeset.comment.trim() ? (
              <pre className="tfs-review-message">{detail.changeset.comment.trim()}</pre>
            ) : null}
            <div className="section-label">更改文件 {detail.files.length}</div>
            {detail.files.length > 0 ? (
              <TfsChangesetTree files={detail.files} onOpen={(file) => void openFileDiff(file)} />
            ) : (
              <div className="tfs-empty">这个变更集没有改动文件。</div>
            )}
          </>
        ) : review.error ? (
          <div className="tfs-error" role="alert">{review.error}</div>
        ) : (
          <div className="note">正在读取变更集 {review.id}…</div>
        )}
      </div>
    )
  }

  return (
    <div className="tfs-history">
      <div className="tfs-section-head">
        <div className="tfs-section-title">
          <span className="section-label">提交历史</span>
          {history ? <span className="tfs-count-chip">{history.changesets.length} 条</span> : null}
        </div>
      </div>
      {loading ? (
        <div className="tfs-empty">正在读取 TFVC 历史记录…</div>
      ) : history && history.changesets.length > 0 ? (
        <div className="real-stack">
          {history.changesets.map((changeset) => {
            const when = changeset.date !== null ? new Date(changeset.date) : null
            return (
              <button
                type="button"
                className="real-file real-file-btn tfs-history-row"
                key={changeset.id}
                title={`查看变更集 ${changeset.id}：${changeset.comment || '（无签入说明）'}\n${changeset.author}${when ? ` · ${when.toLocaleString()}` : ''}`}
                onClick={() => void openChangeset(changeset.id)}
              >
                <span className="real-file-meta mono">C{changeset.id}</span>
                <span className="tfs-history-comment">{changeset.comment || '（无签入说明）'}</span>
                <span className="tfs-history-author">{changeset.author}</span>
                {when ? (
                  <time className="tfs-history-date" dateTime={when.toISOString()}>
                    {when.toLocaleDateString('zh-CN')}
                  </time>
                ) : null}
                <Icon name="chevron" size={12} className="tfs-history-chevron" />
              </button>
            )
          })}
          {/* 分页失败时保留已读到的记录，只把错误补在列表下面。 */}
          {history.error ? <div className="tfs-error" role="alert">{history.error}</div> : null}
          {history.next !== null ? (
            <button type="button" className="btn small ghost" disabled={more} onClick={() => void loadMore()}>
              {more ? '读取中…' : '加载更多记录'}
            </button>
          ) : null}
        </div>
      ) : history?.error ? (
        <div className="tfs-error" role="alert">{history.error}</div>
      ) : history ? (
        <div className="tfs-empty">这个项目还没有历史记录。</div>
      ) : null}
    </div>
  )
}

// TFVC 的签入面板：列出项目下的挂起更改、默认排除忽略项，签入前不再需要去 VS 里逐个右键添加
// 新文件——core 的文件监听已经把 AI 新建的文件 tf add 进来。
export function TfsPanel({ project }: { project: string }) {
  const rpc = useCore((state) => state.rpc)
  const notify = useShell((state) => state.notify)
  // 旧 core 没有 tfs-history 时只显示更改，不给出点了会报错的空历史页。
  const historySupported = rpc?.features.includes('tfs-history') === true
  const [view, setView] = useState<TfsView>('changes')
  // 历史列表子组件挂载后把自己的刷新入口挂到这里，页头的刷新按钮按当前视图复用。
  const historyRefresh = useRef<(() => void) | null>(null)
  const [status, setStatus] = useState<TfsStatus | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [loading, setLoading] = useState(false)
  const [checkingIn, setCheckingIn] = useState(false)
  const [savingRules, setSavingRules] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [rulesText, setRulesText] = useState<string | null>(null)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [ignoreFile, setIgnoreFile] = useState<TfsIgnoreFile | null>(null)
  const [ignoreFileText, setIgnoreFileText] = useState('')
  const [savingIgnoreFile, setSavingIgnoreFile] = useState(false)
  const [pulling, setPulling] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolvingKey, setResolvingKey] = useState<string | null>(null)
  const [diff, setDiff] = useState<{
    path: string
    text: string
    truncated: boolean
    directory: boolean
    emptyReason?: FileDiff['emptyReason']
  } | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [menu, setMenu] = useState<TfsMenuTarget | null>(null)
  // 连续点开多个文件时，只接受最后一次请求的返回。
  const diffRequest = useRef(0)
  // 用户主动取消的路径；刷新时保留，避免“刚取消又被勾上”。
  const deselected = useRef(new Set<string>())
  // 首次加载会先扫描/补 add，期间不要被扫描自己发出的 tfs.changed 再触发一次完整读取。
  const initializing = useRef(false)
  // 下一次 tfs.status 请求是否属于后台静默刷新（core 据此放宽排队优先级）。
  const backgroundStatus = useRef(false)
  // 手动操作进行中；期间收到 tfs.changed 先延后，避免后台 tf status 插到用户操作前面。
  const localBusy = useRef(false)

  const applyStatus = useCallback((next: TfsStatus, keepSelection: boolean) => {
    setStatus(next)
    setRulesText((current) => current ?? next.rules.join('\n'))
    setSelected((previous) => {
      const nextSelected = new Set<string>()
      for (const change of next.changes) {
        // 冲突必须先解决，不能进入签入勾选；忽略项默认不选，之前显式勾上的仍保留。
        if (change.conflict) continue
        if (change.ignored && !previous.has(change.path)) continue
        if (!keepSelection) {
          if (!change.ignored) nextSelected.add(change.path)
          continue
        }
        if (previous.has(change.path)) nextSelected.add(change.path)
        else if (!deselected.current.has(change.path)) nextSelected.add(change.path)
      }
      return nextSelected
    })
  }, [])

  // 连发的 tfs.changed 合并成单飞刷新（至多一次尾部重跑），避免全量 tf status 堆积把刷新拖上几分钟。
  const refresher = useMemo(
    () =>
      new RefreshCoalescer(async () => {
        if (!rpc || !project) return
        try {
          const next = await rpc.call('tfs.status', { project, background: backgroundStatus.current })
          applyStatus(next, true)
          setError(null)
        } catch (failure) {
          setError(errorText(failure))
        }
      }),
    [rpc, project, applyStatus]
  )

  const refresh = useCallback(async () => {
    if (!rpc || !project) return
    backgroundStatus.current = false
    if (!refresher.running) setRefreshing(true)
    try {
      await refresher.run()
    } finally {
      if (!refresher.running) setRefreshing(false)
    }
  }, [rpc, project, refresher])

  // 后台静默刷新：tfs.changed 触发的更新走同一个合并器，但不点亮刷新转圈、也不禁用操作按钮，
  // 否则 Agent 连续写文件、逐个补 add 时界面会一直停在“刷新中”。
  const refreshQuietly = useCallback(async () => {
    if (!rpc || !project) return
    backgroundStatus.current = true
    await refresher.run()
  }, [rpc, project, refresher])

  useEffect(() => {
    localBusy.current = loading || refreshing || checkingIn || pulling || scanning || resolving || undoing || savingIgnoreFile
  }, [loading, refreshing, checkingIn, pulling, scanning, resolving, undoing, savingIgnoreFile])

  useEffect(() => {
    if (!historySupported && view === 'history') setView('changes')
  }, [historySupported, view])

  // 扫描 TFVC 里“检测到但未加入”的文件（watcher 启动前创建、或事件漏掉），补 add 后再读状态。
  const scanAndRefresh = async () => {
    if (!rpc || scanning) return
    initializing.current = true
    setScanning(true)
    setError(null)
    try {
      const result = await rpc.call('tfs.scan', { project })
      // 扫描自己会广播；这里显式刷新一次，期间先压住通知，避免重复读状态。
      await refresh()
      if (result.added.length > 0) notify(`已加入 ${result.added.length} 个新增文件`)
      if (result.failed.length > 0) notify(`有 ${result.failed.length} 个新增文件未能加入：${result.failed[0]?.message ?? ''}`, { tone: 'error' })
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      initializing.current = false
      setScanning(false)
    }
  }

  useEffect(() => {
    if (!rpc || !project) return
    let cancelled = false
    setStatus(null)
    setSelected(new Set())
    setError(null)
    setComment('')
    setRulesText(null)
    setRulesOpen(false)
    setIgnoreFile(null)
    setIgnoreFileText('')
    setSavingIgnoreFile(false)
    setDiff(null)
    setDiffLoading(false)
    setMenu(null)
    setUndoing(false)
    diffRequest.current += 1
    deselected.current = new Set()
    initializing.current = true
    setLoading(true)
    void (async () => {
      try {
        const detection = await rpc.call('tfs.detect', { path: project })
        if (!detection.tfs) throw new Error('这个目录不是 TFVC 工作区。')
        // 面板打开时再确认一次监听；任务启动时 core 也会自动开始监听。
        await rpc.call('tfs.watch', { project }).catch(() => {})
        const [next, file] = await Promise.all([
          rpc.call('tfs.status', { project }),
          rpc.call('tfs.ignoreFile', { project })
        ])
        if (cancelled) return
        applyStatus(next, false)
        setIgnoreFile(file)
        setIgnoreFileText(file.text)
      } catch (failure) {
        if (!cancelled) setError(errorText(failure))
      } finally {
        initializing.current = false
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [rpc, project, applyStatus])

  // 自动 add 或别的客户端签入后，刷新列表；一次批量 add 会连续发多条通知，这里合并成一次读取。
  useEffect(() => {
    if (!rpc) return
    let timer: number | undefined
    const off = rpc.on('tfs.changed', ({ project: changed }) => {
      if (changed.toLowerCase() !== project.toLowerCase()) return
      // 首次加载期间（detect/status）先压住广播；加载后的后台扫描会正常触发刷新。
      if (initializing.current) return
      if (timer !== undefined) window.clearTimeout(timer)
      const schedule = () => {
        timer = window.setTimeout(() => {
          timer = undefined
          // 用户正在手动获取最新/扫描/签入：等操作完成后再静默补读，别占用工作区队列。
          if (localBusy.current) {
            schedule()
            return
          }
          void refreshQuietly()
        }, 500)
      }
      schedule()
    })
    return () => {
      off()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [rpc, project, refreshQuietly])

  // 右键菜单打开时，Esc、滚动或点空白处都会关闭；菜单项自身点击不受影响。
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
    }
  }, [menu])

  const toggle = (change: TfsChange) => {
    if (change.conflict) return
    const on = selected.has(change.path)
    setSelected((current) => {
      const next = new Set(current)
      if (on) next.delete(change.path)
      else next.add(change.path)
      return next
    })
    if (on) deselected.current.add(change.path)
    else deselected.current.delete(change.path)
  }

  // 目录勾选：全选时取消整个目录，否则勾上目录下所有非忽略项。
  const toggleFiles = (files: readonly TfsChange[], select: boolean) => {
    setSelected((current) => {
      const next = new Set(current)
      for (const change of files) {
        if (select) next.add(change.path)
        else next.delete(change.path)
      }
      return next
    })
    for (const change of files) {
      if (select) deselected.current.delete(change.path)
      else deselected.current.add(change.path)
    }
  }

  const selectAll = () => {
    if (!status) return
    const selectable = status.changes.filter((change) => !change.ignored && !change.conflict)
    deselected.current = new Set(status.changes.filter((change) => change.ignored || change.conflict).map((change) => change.path))
    setSelected(new Set(selectable.map((change) => change.path)))
  }

  const clearAll = () => {
    if (!status) return
    deselected.current = new Set(status.changes.map((change) => change.path))
    setSelected(new Set())
  }

  const checkin = async () => {
    if (!rpc || !status || checkingIn) return
    // 记下用户此刻勾选的文件；获取最新后新增的改动不自动带入这次签入。
    const chosen = new Set(status.changes.filter((change) => !change.conflict && selected.has(change.path)).map((change) => change.path))
    if (chosen.size === 0) {
      setError('请选择要签入的文件。')
      return
    }
    setCheckingIn(true)
    setError(null)
    try {
      // 先获取最新，冲突时停下来让用户解决，符合“拉取后合并再签入”的流程。
      const afterPull = await rpc.call('tfs.get', { project })
      applyStatus(afterPull, true)
      const conflictsNow = afterPull.changes.filter((change) => change.conflict)
      if (conflictsNow.length > 0) {
        setError(`获取最新后有 ${conflictsNow.length} 个冲突，请先在冲突区解决再签入。`)
        return
      }
      const files = [...chosen].filter((path) => afterPull.changes.some((change) => change.path === path && !change.conflict))
      if (files.length === 0) {
        setError('获取最新后没有可签入的已选文件。')
        return
      }
      const result = await rpc.call('tfs.checkin', { project, files, message: comment })
      notify(`已签入 ${result.checkedIn.length} 个文件${result.changeset ? `（变更集 ${result.changeset}）` : ''}`)
      setComment('')
      deselected.current = new Set()
      // 先本地移除已签入的项，面板立即响应；core 随后发的 tfs.changed 再做一次权威刷新。
      const done = new Set(result.checkedIn)
      setStatus((current) => current ? { ...current, changes: current.changes.filter((change) => !done.has(change.path)) } : current)
      setSelected((current) => new Set([...current].filter((path) => !done.has(path))))
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setCheckingIn(false)
    }
  }

  const getLatest = async () => {
    if (!rpc || pulling || resolving || checkingIn) return
    setPulling(true)
    setError(null)
    try {
      const next = await rpc.call('tfs.get', { project })
      applyStatus(next, true)
      const count = next.changes.filter((change) => change.kind === 'conflict').length
      notify(count > 0 ? `已获取最新，有 ${count} 个冲突需要解决` : '已获取最新')
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setPulling(false)
    }
  }

  const resolveConflicts = async (
    changes: readonly TfsChange[],
    mode: TfsResolveMode,
    key: string
  ) => {
    if (!rpc || resolving || changes.length === 0) return
    setResolving(true)
    setResolvingKey(key)
    setError(null)
    try {
      if (mode === 'take-theirs') {
        const confirmed = await confirmAction({
          title: `采用服务器版本覆盖 ${changes.length} 个文件？`,
          description: '本地对这些文件的改动会丢失，且无法恢复。保留本地改动请选择「本地」。',
          confirmLabel: '采用服务器',
          danger: true,
          details: changes.map((change) => change.path).join('\n')
        })
        if (!confirmed) return
      }
      const next = await rpc.call('tfs.resolve', { project, files: changes.map((change) => change.path), mode })
      applyStatus(next, true)
      const remaining = next.changes.filter((change) => change.conflict).length
      notify(remaining > 0 ? `已处理，仍有 ${remaining} 个冲突` : '冲突已解决')
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setResolving(false)
      setResolvingKey(null)
    }
  }

  const openDiff = async (target: { path: string; directory?: boolean }) => {
    if (!rpc) return
    const directory = Boolean(target.directory)
    const id = ++diffRequest.current
    setDiff({ path: target.path, text: '', truncated: false, directory })
    setDiffLoading(true)
    setError(null)
    try {
      const result = await rpc.call('tfs.diff', { project, file: target.path, directory })
      if (diffRequest.current === id) {
        setDiff({
          path: target.path,
          text: result.diff,
          truncated: result.truncated,
          directory,
          emptyReason: result.emptyReason
        })
      }
    } catch (failure) {
      if (diffRequest.current === id) setError(errorText(failure))
    } finally {
      if (diffRequest.current === id) setDiffLoading(false)
    }
  }

  // 撤销会丢弃本地未签入改动；文件夹连同其下所有挂起项一起撤销，先确认。
  const undo = async (target: TfsMenuTarget) => {
    setMenu(null)
    if (!rpc || undoing) return
    setUndoing(true)
    setError(null)
    try {
      const confirmed = await confirmAction({
        title: `撤销「${target.path}」的挂起更改？`,
        description: target.directory
          ? '该文件夹下本地未签入的改动都会被丢弃，新增文件可能从工作区移除；此操作无法恢复。'
          : '本地未签入的改动会被丢弃，新增文件可能从工作区移除；此操作无法恢复。',
        confirmLabel: '撤销更改',
        danger: true
      })
      if (!confirmed) return
      // 确认后立即从列表移除，不等 tf status（大项目要十几秒）；撤销失败时再刷新恢复。
      const prefix = target.directory ? `${target.path.replace(/\/+$/, '')}/` : ''
      const matches = (path: string) => target.directory ? path === target.path || path.startsWith(prefix) : path === target.path
      setStatus((current) => current ? { ...current, changes: current.changes.filter((change) => !matches(change.path)) } : current)
      setSelected((current) => new Set([...current].filter((path) => !matches(path))))
      for (const path of [...deselected.current]) {
        if (matches(path)) deselected.current.delete(path)
      }
      await rpc.call('tfs.undo', { project, path: target.path, directory: target.directory })
      notify(`已撤销：${target.path}`)
    } catch (failure) {
      setError(errorText(failure))
      // 撤销没有成功：重新读取，恢复真实的挂起列表。
      void refresh()
    } finally {
      setUndoing(false)
    }
  }

  const saveIgnoreFile = async () => {
    if (!rpc || savingIgnoreFile) return
    setSavingIgnoreFile(true)
    setError(null)
    try {
      const file = await rpc.call('tfs.writeIgnoreFile', { project, text: ignoreFileText })
      setIgnoreFile(file)
      setIgnoreFileText(file.text)
      notify('项目 .tfignore 已保存')
      // core 写入后会广播 tfs.changed，面板据此重新读取挂起状态并应用新规则。
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSavingIgnoreFile(false)
    }
  }

  const openMenu = useCallback((x: number, y: number, path: string, directory: boolean) => {
    const width = 240
    const height = 132
    setMenu({
      x: Math.max(8, Math.min(x, window.innerWidth - width)),
      y: Math.max(8, Math.min(y, window.innerHeight - height)),
      path,
      directory
    })
  }, [])

  const addIgnore = async (target: TfsMenuTarget) => {
    setMenu(null)
    if (!rpc) return
    try {
      const result = await rpc.call('tfs.addIgnore', { project, path: target.path, directory: target.directory })
      setIgnoreFile(result.file)
      setIgnoreFileText(result.file.text)
      // 立即取消这次被忽略的目标（文件夹则连同其下所有已选项），不等状态刷新。
      const prefix = target.directory ? `${target.path.replace(/\/+$/, '')}/` : ''
      const matches = (path: string) => target.directory ? path === target.path || path.startsWith(prefix) : path === target.path
      for (const path of selected) {
        if (matches(path)) deselected.current.add(path)
      }
      setSelected((current) => new Set([...current].filter((path) => !matches(path))))
      notify(result.added ? `已添加到 .tfignore：${result.rule}` : `.tfignore 已有：${result.rule}`)
    } catch (failure) {
      setError(errorText(failure))
    }
  }

  const saveRules = async () => {
    if (!rpc || savingRules) return
    setSavingRules(true)
    setError(null)
    try {
      const rules = (rulesText ?? '').split(/\r?\n/).map((rule) => rule.trim()).filter(Boolean)
      const next = await rpc.call('tfs.setIgnore', { project, rules })
      deselected.current = new Set()
      applyStatus(next, false)
      setRulesText(next.rules.join('\n'))
      notify('TFS 忽略规则已保存')
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setSavingRules(false)
    }
  }

  const busy = loading || checkingIn || pulling || scanning || refreshing || resolving || savingIgnoreFile || undoing || Boolean(status?.busy)
  const refreshBusy = refreshing && !pulling && !scanning && !checkingIn
  const conflicts = status?.changes.filter((change) => change.conflict) ?? []
  // 忽略项不进入树；冲突项即使命中忽略规则也保留，否则用户看不到必须解决的问题。
  const hiddenIgnored = status?.changes.filter((change) => change.ignored && !change.conflict).length ?? 0
  const visibleChanges = status?.changes.filter((change) => !change.ignored || change.conflict) ?? []

  return (
    <div className="tfs-panel-body">
      <header className="tfs-header">
        <div className="tfs-header-meta">
          <span className="tfs-badge">TFVC</span>
          <div className="tfs-header-names">
            <span className="tfs-workspace mono" title={status?.detection.workspaceRoot ?? project}>
              {status?.detection.workspace ?? '正在识别工作区'}
            </span>
            <span className="tfs-server mono" title={status?.detection.serverPath ?? project}>
              {status?.detection.serverPath ?? project}
            </span>
          </div>
        </div>
        <div className="tfs-toolbar">
          <button
            type="button"
            className="btn small tfs-tool-btn"
            aria-busy={pulling || undefined}
            disabled={busy}
            onClick={() => void getLatest()}
          >
            {pulling ? (
              <>
                <span className="btn-spinner" aria-hidden="true" />
                获取中…
              </>
            ) : (
              '获取最新'
            )}
          </button>
          <button
            type="button"
            className="btn small tfs-tool-btn"
            aria-busy={scanning || undefined}
            disabled={busy}
            onClick={() => void scanAndRefresh()}
            title="查找 TFVC 检测到但未加入的文件（大项目可能较慢）"
          >
            {scanning ? (
              <>
                <span className="btn-spinner" aria-hidden="true" />
                扫描中…
              </>
            ) : (
              '扫描新增'
            )}
          </button>
          <button
            type="button"
            className="icon-btn tfs-refresh-btn"
            aria-busy={(view === 'changes' && refreshBusy) || undefined}
            aria-label={view === 'changes' && refreshBusy ? '刷新中' : '刷新'}
            title={
              view === 'history'
                ? '刷新历史'
                : refreshBusy
                  ? '刷新中…'
                  : '刷新'
            }
            disabled={view === 'history' ? !historySupported : busy}
            onClick={() => {
              if (view === 'history') historyRefresh.current?.()
              else void refresh()
            }}
          >
            {view === 'changes' && refreshBusy ? (
              <span className="btn-spinner" aria-hidden="true" />
            ) : (
              <Icon name="refresh" size={14} />
            )}
          </button>
        </div>
      </header>

      {historySupported ? (
        <div className="tfs-view-tabs" role="tablist" aria-label="TFS 视图">
          {TFS_VIEWS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={view === entry.id}
              onClick={() => {
                setMenu(null)
                setView(entry.id)
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
      ) : null}

      {view === 'changes' && error ? <div className="tfs-error" role="alert">{error}</div> : null}
      {view === 'changes' && status?.busy ? <div className="note">tf 正在执行上一条命令，请稍候。</div> : null}
      {view === 'changes' && undoing ? <div className="note">正在撤销所选挂起更改…</div> : null}
      {view === 'changes' && loading && !status ? <div className="note">正在读取 TFVC 挂起更改…</div> : null}

      <div className="tfs-scroll">
      {view === 'history' && historySupported ? (
        <TfsHistoryView project={project} refreshRef={historyRefresh} />
      ) : status ? (
        diff ? (
          <div className="tfs-diff-view">
            <div className="diff-head">
              <span className="diff-file mono">{diff.path}</span>
              <span className="tfs-diff-scope">{diff.directory ? '文件夹差异' : '文件差异'}</span>
              <button
                type="button"
                className="btn small ghost"
                onClick={() => {
                  diffRequest.current += 1
                  setDiff(null)
                  setDiffLoading(false)
                }}
              >
                返回
              </button>
            </div>
            {diffLoading ? (
              <div className="note">正在读取差异…</div>
            ) : (
              <pre className="real-diff tfs-diff-text">
                {diff.text || emptyDiffText(diff.emptyReason, diff.directory)}
              </pre>
            )}
            {diff.truncated ? <div className="note">差异过大，只显示前面部分。</div> : null}
          </div>
        ) : (
          <>
            <div className="tfs-section-head">
              <div className="tfs-section-title">
                <span className="section-label">挂起更改</span>
                <span className="tfs-count-chip">{visibleChanges.length} 个文件</span>
                {selected.size > 0 ? <span className="tfs-count-chip is-accent">已选 {selected.size}</span> : null}
                {conflicts.length > 0 ? <span className="tfs-count-chip is-danger">冲突 {conflicts.length}</span> : null}
              </div>
              <div className="tfs-select-actions">
                <button
                  type="button"
                  className="tfs-link-btn"
                  onClick={selectAll}
                  disabled={visibleChanges.length === 0}
                  title="全选（忽略项除外）"
                >
                  全选
                </button>
                <button
                  type="button"
                  className="tfs-link-btn"
                  onClick={clearAll}
                  disabled={visibleChanges.length === 0}
                >
                  全不选
                </button>
              </div>
            </div>
            {hiddenIgnored > 0 ? (
              <div className="tfs-muted-note">已隐藏 {hiddenIgnored} 个被忽略的挂起项</div>
            ) : null}
            <div className="tfs-callout">同一 TFVC 项目的多个会话共享挂起更改；签入时请只勾选本会话的文件。</div>
            {visibleChanges.length > 0 ? (
              <div className="tfs-change-tree">
                <TfsChangeTree
                  changes={visibleChanges}
                  selected={selected}
                  onToggleFile={toggle}
                  onToggleFiles={toggleFiles}
                  onOpenFile={openDiff}
                  onMenu={openMenu}
                />
              </div>
            ) : (
              <div className="tfs-empty">
                {hiddenIgnored > 0 ? '没有可见的挂起更改；被忽略的挂起项已隐藏。' : '没有挂起更改。AI 新建的文件会自动加入这里。'}
              </div>
            )}

            {conflicts.length > 0 ? (
              <div className="tfs-conflicts">
                <div className="section-label">
                  冲突 <span className="right">{conflicts.length} 个</span>
                </div>
                <div className="tfs-conflict-actions">
                  <button
                    type="button"
                    className="btn small"
                    aria-busy={(resolving && resolvingKey === 'all') || undefined}
                    disabled={busy}
                    onClick={() => void resolveConflicts(conflicts, 'auto', 'all')}
                  >
                    {resolving && resolvingKey === 'all' ? (
                      <>
                        <span className="btn-spinner" aria-hidden="true" />
                        合并中…
                      </>
                    ) : (
                      '自动合并全部'
                    )}
                  </button>
                </div>
                <div className="tfs-conflict-list">
                  {conflicts.map((change) => (
                    <div className="tfs-conflict-row" key={change.path}>
                      <span className="tfs-conflict-path mono" title={change.path}>
                        {change.path}
                      </span>
                      <div className="tfs-conflict-buttons">
                        <button
                          type="button"
                          className="btn small ghost"
                          aria-busy={(resolving && resolvingKey === `${change.path}:auto`) || undefined}
                          disabled={busy}
                          onClick={() => void resolveConflicts([change], 'auto', `${change.path}:auto`)}
                        >
                          {resolving && resolvingKey === `${change.path}:auto` ? <span className="btn-spinner" aria-hidden="true" /> : null}
                          自动
                        </button>
                        <button
                          type="button"
                          className="btn small ghost"
                          aria-busy={(resolving && resolvingKey === `${change.path}:keep-yours`) || undefined}
                          disabled={busy}
                          onClick={() => void resolveConflicts([change], 'keep-yours', `${change.path}:keep-yours`)}
                        >
                          {resolving && resolvingKey === `${change.path}:keep-yours` ? <span className="btn-spinner" aria-hidden="true" /> : null}
                          本地
                        </button>
                        <button
                          type="button"
                          className="btn small ghost"
                          aria-busy={(resolving && resolvingKey === `${change.path}:take-theirs`) || undefined}
                          disabled={busy}
                          onClick={() => void resolveConflicts([change], 'take-theirs', `${change.path}:take-theirs`)}
                        >
                          {resolving && resolvingKey === `${change.path}:take-theirs` ? <span className="btn-spinner" aria-hidden="true" /> : null}
                          服务器
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="note">解决冲突后再签入；冲突文件不会进入签入勾选。</div>
              </div>
            ) : null}


            <details
              className="tfs-rules"
              open={rulesOpen}
              onToggle={(event) => setRulesOpen(event.currentTarget.open)}
            >
              <summary>
                忽略规则 <span className="right">本机 {status.rules.length} 条 · .tfignore {ignoreFile?.exists ? '已创建' : '未创建'}</span>
              </summary>
              <p className="note">
                每行一条，支持 <code>*</code>、<code>**</code>、<code>?</code>，<code>!</code> 可取消前面的忽略。
                内置忽略：<code>bin/</code>、<code>obj/</code>、<code>.vs/</code>、<code>packages/</code>、
                <code>node_modules/</code>、<code>TestResults/</code>、<code>*.user</code>、<code>*.suo</code>。
              </p>

              <div className="tfs-ignore-file">
                <div className="tfs-ignore-file-head">
                  <span className="mono">项目 .tfignore</span>
                  <span className="dim">{ignoreFile?.exists ? '已创建，可随项目签入共享' : '尚未创建，保存后写入项目根目录'}</span>
                  <span className="right mono" title={ignoreFile?.path ?? '.tfignore'}>.tfignore</span>
                </div>
                <p className="note">
                  和 <code>.gitignore</code> 一样按行配置，路径相对项目根；例如 <code>Code/Web/Logs/</code>、
                  <code>*.pdb</code>。保存后立即用于自动 add 和默认勾选。
                </p>
                <AutoGrowTextarea
                  maxHeight={320}
                  className="tfs-rules-input"
                  aria-label="项目 .tfignore"
                  value={ignoreFileText}
                  spellCheck={false}
                  placeholder={'# 项目共享忽略\nCode/Web/Logs/\n*.pdb\n!Code/Web/Logs/keep.txt'}
                  onChange={(event) => setIgnoreFileText(event.target.value)}
                  disabled={savingIgnoreFile}
                />
                <div className="tfs-rules-actions">
                  <button
                    type="button"
                    className="btn small"
                    aria-busy={savingIgnoreFile || undefined}
                    disabled={savingIgnoreFile || busy}
                    onClick={() => void saveIgnoreFile()}
                  >
                    {savingIgnoreFile ? (
                      <>
                        <span className="btn-spinner" aria-hidden="true" />
                        保存中…
                      </>
                    ) : (
                      '保存 .tfignore'
                    )}
                  </button>
                </div>
              </div>

              <div className="tfs-local-rules">
                <div className="section-label">本机额外忽略</div>
                <p className="note">只保存在本机，不随项目签入；用于个人临时排除。</p>
                <AutoGrowTextarea
                  maxHeight={320}
                  className="tfs-rules-input"
                  aria-label="TFS 本机忽略规则"
                  value={rulesText ?? ''}
                  spellCheck={false}
                  placeholder={'例如：\nApp_Data/\nCode/Web/bin/'}
                  onChange={(event) => setRulesText(event.target.value)}
                  disabled={savingRules}
                />
                <div className="tfs-rules-actions">
                  <button
                    type="button"
                    className="btn small"
                    aria-busy={savingRules || undefined}
                    disabled={savingRules || busy}
                    onClick={() => void saveRules()}
                  >
                    {savingRules ? (
                      <>
                        <span className="btn-spinner" aria-hidden="true" />
                        保存中…
                      </>
                    ) : (
                      '保存本机规则'
                    )}
                  </button>
                </div>
              </div>
            </details>

          </>
        )
      ) : null}

      </div>
      {view === 'changes' && status && !diff ? (
        <footer className="tfs-commit-bar">
          <AutoGrowTextarea
            className="real-input tfs-comment-input"
            aria-label="签入说明"
            placeholder="签入说明（可留空）"
            title="Enter 换行"
            rows={2}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            disabled={checkingIn}
          />
          <div className="tfs-commit-row">
            <span className="tfs-commit-hint">
              {conflicts.length > 0
                ? '请先解决冲突再签入'
                : selected.size > 0
                  ? `已选 ${selected.size} 个文件 · 签入前自动获取最新`
                  : '勾选要签入的文件'}
            </span>
            <button
              type="button"
              className="btn primary tfs-commit-btn"
              aria-busy={checkingIn || undefined}
              disabled={busy || selected.size === 0 || conflicts.length > 0}
              title={conflicts.length > 0 ? '请先解决冲突' : undefined}
              onClick={() => void checkin()}
            >
              {checkingIn ? (
                <>
                  <span className="btn-spinner" aria-hidden="true" />
                  获取最新并签入…
                </>
              ) : (
                `签入 ${selected.size} 个文件`
              )}
            </button>
          </div>
        </footer>
      ) : null}

      {/* 右栏 .dock 带 backdrop-filter，会成为 fixed 定位的包含块并裁剪溢出；
          挂到 body 才能按视口坐标显示，也不会因 autoFocus 滚动右栏而被 scroll 监听关掉。 */}
      {menu
        ? createPortal(
            <>
              <div
                className="tfs-menu-backdrop"
                onPointerDown={() => setMenu(null)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  setMenu(null)
                }}
              />
              <div
                className="tfs-context-menu"
                role="menu"
                style={{ left: menu.x, top: menu.y }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <div className="tfs-context-title" title={menu.path}>
                  {menu.directory ? '文件夹' : '文件'} · {menu.path}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  autoFocus
                  onClick={() => {
                    setMenu(null)
                    void openDiff(menu)
                  }}
                >
                  比较
                </button>
                <button type="button" role="menuitem" onClick={() => void addIgnore(menu)}>
                  添加到 .tfignore
                </button>
                <button type="button" role="menuitem" className="danger" disabled={busy} onClick={() => void undo(menu)}>
                  撤销更改
                </button>
              </div>
            </>,
            document.body
          )
        : null}
    </div>
  )
}
