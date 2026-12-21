import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import {
  isCommandTool,
  RpcError,
  type ChangedFile,
  type ChatItem,
  type CheckDelta,
  type CheckSummary,
  type GitAction,
  type GitCommit,
  type GitComparison,
  type GitDetail,
  type GitStatus,
  type FolderChanges,
  type ProjectBranches,
  type ProjectHead,
  type RepoChanges,
  type Task,
  type TaskCheck,
  type TfsDetection
} from '@antumi/protocol'
import { promptAction } from '../ui/prompt'
import { confirmAction } from '../ui/confirm'
import './panel-polish.css'
import './multi-repo.css'
import { useCore } from '../core/core'
import { useShell } from '../app/store'
import { isEditableEventTarget } from '../app/keybindings'
import { matchesKeybindingAction, useKeybindingLabel } from '../app/keybindings-store'
import { DiffView } from './DiffView'
import { openBrowserTab } from './browser-focus'
import type { ReviewFocus } from './ReviewGuide'
import {
  LazyAgentPanel,
  LazyBrowserPanel,
  LazyPortsPanel,
  LazyPullRequestsPanel,
  LazyReviewGuide,
  LazyTaskChain,
  LazyTerminalPanel,
  LazyWorktreesPanel,
  preloadDockPanels
} from './lazy-panels'
import { deliveryPanelKinds, panelKindsForTab } from './lazy-panel-kinds'
import { createDockStageSelector, dockItemsOf } from './dock-items'
import { deliveryTabDomId, dockPanelDomId, dockTabDomId, nextDockTabIndex, rovingTabIndex } from './dock-tabs'
import { gitRepoPathFor, gitTargetFor } from './git-target'
import { subscribeTurnChangesRefresh } from './turn-refresh'
import {
  canDiscardFile,
  commitActionTitle,
  fileStagingState,
  gitRepoGroups,
  isRepoGitAction,
  repoActionBlocker,
  repoBranchLabel,
  stagedFileCount,
  type GitRepoGroup,
  type RepoChangeView
} from './multi-repo'
import { pausedOperation, pausedOperationText } from './git-operation'
import { resolveDockTab } from './dock-tab-events'
import { focusForOpenDiff, parseOpenDiffDetail } from './open-view'
import {
  closedViewsFor,
  focusForClosedView,
  forgetClosedView,
  pruneClosedViews,
  rememberClosedView,
  useClosedViews,
  type ClosedViewEntry
} from './closed-views'
import { toolLabel, toolStatusLabel } from '../ui/tool-label'
import { ExplorerPanel, pruneExplorerNav } from './ExplorerPanel'
import { ExplorerFilePanel } from './ExplorerFilePanel'
import { ExplorerFileTabs } from './ExplorerFileTabs'
import { openExplorerFile } from './explorer-files'
import { EMPTY_EXPLORER_TABS, filePathFromTabKey, fileTabKey, pruneExplorerTabs, updateExplorerTabs, useExplorerTabs } from './file-tabs'
import { parseFileTarget } from './file-target'
import { useTerminalAttention } from './terminal-attention'
import { TfsPanel } from './TfsPanel'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'
import { Icon } from '../ui/Icon'
import {
  DELIVERY_VIEWS,
  requestedDeliveryView,
  submitErrorMessage,
  type DeliveryView
} from './delivery-events'

type Tab = 'turn' | 'trace' | 'explorer' | 'files' | 'git' | 'tfs' | 'check' | 'terminal' | 'browser' | 'ports' | 'agents' | 'pr' | 'worktrees' | 'accept' | 'file'

// 右栏固定存在的页签；验收页签只在任务会话里可用，由 isDockTab 和当前会话共同判断。
const DOCK_TABS: readonly Tab[] = ['turn', 'trace', 'explorer', 'files', 'git', 'tfs', 'check', 'terminal', 'browser', 'ports', 'agents', 'pr', 'worktrees']

function isDockTab(value: string): value is Tab {
  return value === 'accept' || DOCK_TABS.some((tab) => tab === value)
}

// 适合临时占据主视图的页签：查看类内容在窄栏里信息密度不够，放大后才能当工作区用。
// 浏览器和交付还需要额外的会话/任务条件，由 canFocus 判断。
const FOCUS_TABS = ['turn', 'files', 'file', 'git', 'tfs', 'terminal', 'browser', 'accept'] as const

function isFocusTab(tab: Tab): boolean {
  return FOCUS_TABS.some((each) => each === tab)
}

// 项目是否 TFVC 的探测结果；一个会话切回来时不必再次启动 tf 询问工作区映射。
const tfsDetections = new Map<string, TfsDetection>()

// Git 历史的二级视图：一次提交的详情，或当前 HEAD 与另一个分支的对比。
// project 记住这次历史属于哪个仓库，打开文件差异时不会退回主仓库。
type GitReview =
  | { kind: 'commit'; project: string; detail: GitDetail }
  | { kind: 'compare'; project: string; ref: string; comparison: GitComparison }

// 一个仓库的提交历史：git.history 每页最多 100 条，next 为下一页起点（null 表示已到末尾）。
// 读取失败时错误留在自己的仓库条目里，多仓库时其他仓库的历史照常显示。
type RepoHistoryEntry = {
  commits: GitCommit[]
  tips: string[]
  next: number | null
  error: string | null
}

// 当前打开的 diff。project 和 base/sha 一起记住，关闭后才能按原来的作用域重新打开：
// worktree 用会话的 tasks.diff/conversations.diff，提交或分支对比用 git.diff。
type OpenDiff = {
  path: string
  text: string
  truncated: boolean
  key: string
  project: string
  base?: string | null
  sha?: string
}

function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : '无'
}

// 提交/分支对比详情。文件行点击后复用 DiffView，只把 base/sha 换成历史版本。
function GitReviewView({
  review,
  busy,
  error,
  onOpenFile,
  onBack
}: {
  review: GitReview
  busy: boolean
  error: string | null
  onOpenFile: (base: string | null, sha: string, file: string, key: string) => void
  onBack: () => void
}) {
  if (review.kind === 'commit') {
    const { detail } = review
    return (
      <div className="git-review">
        <div className="diff-head">
          <span className="diff-file mono">{shortSha(detail.commit.sha)}</span>
          <span className="git-review-subject" title={detail.commit.subject}>
            {detail.commit.subject}
          </span>
          <button type="button" className="btn small ghost" onClick={onBack}>
            返回历史
          </button>
        </div>
        <div className="git-review-meta">
          <span>{detail.commit.author}</span>
          <span>{new Date(detail.commit.date).toLocaleString()}</span>
          <span className="mono">父提交 {shortSha(detail.parent)}</span>
        </div>
        {detail.message.trim() ? <pre className="git-review-message">{detail.message.trim()}</pre> : null}
        {error ? <DockState kind="error">{error}</DockState> : null}
        <div className="section-label">改动文件 {detail.files.length}</div>
        {busy ? (
          <DockState kind="loading">正在读取文件差异…</DockState>
        ) : detail.files.length ? (
          <ChangedFileTree
            files={detail.files}
            onOpen={(file) => onOpenFile(detail.parent, detail.commit.sha, file.path, `commit:${detail.commit.sha}`)}
          />
        ) : (
          <DockState>这个提交没有改动文件。</DockState>
        )}
      </div>
    )
  }
  const { comparison } = review
  const label = review.ref.replace(/^refs\/(heads|remotes)\//, '')
  return (
    <div className="git-review">
      <div className="diff-head">
        <span className="diff-file">对比 {label}</span>
        <button type="button" className="btn small ghost" onClick={onBack}>
          返回分支
        </button>
      </div>
      <div className="git-review-meta">
        <span>领先 {comparison.ahead}</span>
        <span>落后 {comparison.behind}</span>
        <span className="mono">
          {shortSha(comparison.base)} → {shortSha(comparison.target)}
        </span>
      </div>
      {error ? <DockState kind="error">{error}</DockState> : null}
      <div className="section-label">改动文件 {comparison.files.length}</div>
      {busy ? (
        <DockState kind="loading">正在读取文件差异…</DockState>
      ) : comparison.files.length ? (
        <ChangedFileTree
          files={comparison.files}
          onOpen={(file) => onOpenFile(comparison.base, comparison.target, file.path, `compare:${review.ref}`)}
        />
      ) : (
        <DockState>两个分支在这个方向上没有差异。</DockState>
      )}
    </div>
  )
}

// 交付页内的视图；导览、任务链和检查、PR 一样，都是任务证据的不同切入点。
const deliveryLabel: Record<DeliveryView, string> = {
  accept: '验收',
  guide: '导览',
  chain: '任务链',
  check: '检查',
  pr: 'PR'
}

// Git 页的内层视图：改动、历史和分支各自独立滚动，不再把所有区块堆成一条长页。
const GIT_VIEWS = [
  { id: 'changes', label: '更改' },
  { id: 'history', label: '历史' },
  { id: 'branch', label: '分支' }
] as const

type GitView = (typeof GIT_VIEWS)[number]['id']

const changeLabel: Record<string, string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
  untracked: '未跟踪'
}

// tasks.changes 已有 base；conversations.changes 是文件夹改动，补成同一个视图类型。
function normalizeChanges(raw: readonly (FolderChanges | RepoChanges)[] | null): RepoChangeView[] | null {
  return raw?.map((folder) => ({
    ...folder,
    base: 'base' in folder ? folder.base ?? null : null,
    commits: folder.commits ?? []
  })) ?? null
}

const taskStatusLabel: Record<string, string> = {
  pending: '待开始',
  running: '进行中',
  review: '待验收',
  done: '已完成',
  abandoned: '已放弃'
}

const checkLabel: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  stopped: '已停止',
  stale: '已过期'
}

function checkSummaryLabel(summary: CheckSummary): string {
  const parts: string[] = []
  if (summary.tests) parts.push(`测试 ${summary.tests.passed}/${summary.tests.total}`)
  if (summary.typeErrors !== null) parts.push(`类型错误 ${summary.typeErrors}`)
  if (summary.coverage !== null) parts.push(`覆盖率 ${summary.coverage.toFixed(1)}%`)
  return parts.join(' · ') || '没有可比指标'
}

function checkDeltaLabel(delta: CheckDelta): string {
  const parts: string[] = []
  if (delta.testsPassed !== null && delta.testsPassed !== 0) parts.push(`通过 ${delta.testsPassed > 0 ? '+' : ''}${delta.testsPassed}`)
  if (delta.testsFailed !== null && delta.testsFailed !== 0) parts.push(`失败 ${delta.testsFailed > 0 ? '+' : ''}${delta.testsFailed}`)
  if (delta.typeErrors !== null && delta.typeErrors !== 0) parts.push(`类型错误 ${delta.typeErrors > 0 ? '+' : ''}${delta.typeErrors}`)
  if (delta.coverage !== null && delta.coverage !== 0) parts.push(`覆盖率 ${delta.coverage > 0 ? '+' : ''}${delta.coverage.toFixed(1)}%`)
  return parts.join(' · ') || '没有变化'
}

// core 的拒绝用稳定 reason 表达；能翻译就给出下一步，其余保留原始错误便于排查。
function describeSubmitError(error: unknown): string {
  const reason = error instanceof RpcError ? error.reason : null
  return submitErrorMessage(reason) ?? (error instanceof Error ? error.message : String(error))
}

// 本轮工具的动作分组。顺序就是右栏的展示顺序；MCP、子 Agent 等没有明确动作的工具落到「其他」，
// 不硬塞进读取或写入，免得摘要误导。工具数据仍来自同一条 ChatItem，这里只决定它出现在哪一组。
const TOOL_GROUPS = [
  { id: 'command', label: '命令' },
  { id: 'read', label: '读取' },
  { id: 'write', label: '写入' },
  { id: 'search', label: '搜索' },
  { id: 'other', label: '其他' }
] as const

type ToolGroupId = (typeof TOOL_GROUPS)[number]['id']

function toolGroupOf(name: string): ToolGroupId {
  if (isCommandTool(name)) return 'command'
  // 与 tool-label 共用同一套前缀清洗规则；MCP 工具名只按自身名字判断。
  const base = name.replace(/^mcp__[^_]+__/, '').replace(/^antumi[._]/, '')
  const key = base.split(/[._]/)[0]?.toLowerCase() ?? ''
  if (key === 'grep' || key === 'glob' || key === 'websearch') return 'search'
  if (/^(write|edit|multiedit|notebookedit|filechange|apply_patch|delete|move|todowrite)$/.test(key)) return 'write'
  if (/^(read|imageview|webfetch|fetch|ls|think)$/.test(key)) return 'read'
  return 'other'
}

// 状态点沿用全局 state-dot 的语义色；运行中才使用会呼吸的 run。
function toolStatusDot(status: string): 'run' | 'bad' | 'warn' | 'ok' {
  if (status === 'running') return 'run'
  if (status === 'failed' || status === 'denied') return 'bad'
  if (status === 'interrupted') return 'warn'
  return 'ok'
}

type ChangedTreeNode = {
  name: string
  path: string
  dirs: ChangedTreeNode[]
  files: ChangedFile[]
}

// 把改动文件按目录折成一棵树；目录优先、同类按名称排序。只换展示形状，不改文件数据。
function buildChangedTree(files: readonly ChangedFile[]): ChangedTreeNode {
  const root: ChangedTreeNode = { name: '', path: '', dirs: [], files: [] }
  for (const file of files) {
    const parts = file.path.split(/[\\/]+/).filter(Boolean)
    let node = root
    for (const part of parts.slice(0, -1)) {
      let dir = node.dirs.find((each) => each.name === part)
      if (!dir) {
        dir = { name: part, path: node.path ? `${node.path}/${part}` : part, dirs: [], files: [] }
        node.dirs.push(dir)
      }
      node = dir
    }
    node.files.push(file)
  }
  const sort = (node: ChangedTreeNode) => {
    node.dirs.sort((left, right) => left.name.localeCompare(right.name))
    node.files.sort((left, right) => left.path.localeCompare(right.path))
    for (const dir of node.dirs) sort(dir)
  }
  sort(root)
  return root
}

type TreeTotals = { files: number; additions: number; deletions: number }

// 目录行和顶部汇总都要显示文件数与增删合计；一次递归求出，避免每层重复统计。
function treeTotals(node: ChangedTreeNode): TreeTotals {
  let files = node.files.length
  let additions = 0
  let deletions = 0
  for (const file of node.files) {
    additions += file.additions ?? 0
    deletions += file.deletions ?? 0
  }
  for (const dir of node.dirs) {
    const nested = treeTotals(dir)
    files += nested.files
    additions += nested.additions
    deletions += nested.deletions
  }
  return { files, additions, deletions }
}

function changedTreeFiles(node: ChangedTreeNode): ChangedFile[] {
  return [...node.files, ...node.dirs.flatMap(changedTreeFiles)]
}

function fileNameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

// 右栏所有整块空态、加载和错误共用一种卡片：一句说明，必要时一个明确动作。
// 加载态保留相同高度并多一枚转圈，切换时下面的内容不会跳。
function DockState({
  kind = 'empty',
  children,
  action
}: {
  kind?: 'empty' | 'loading' | 'error'
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="dock-state" data-kind={kind} role={kind === 'error' ? 'alert' : undefined}>
      <span>{children}</span>
      {action ? <div className="dock-state-action">{action}</div> : null}
    </div>
  )
}

function ToolRow({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  const label = toolLabel(item.name, item.display)
  return (
    <div className="real-tool polished-tool" title={`${label} · ${item.title}`}>
      <span
        className={`state-dot tool-dot ${toolStatusDot(item.status)}`}
        title={toolStatusLabel(item.status) || '完成'}
        aria-hidden="true"
      />
      <span className="tool-name">{label}</span>
      <span className="real-text tool-target" title={item.title}>
        {item.title}
      </span>
    </div>
  )
}

// 文件树的递归行：目录是可折叠标题，文件仍用原来的 openDiff；操作按钮由调用方决定。
function ChangedTreeRows({
  node,
  depth,
  collapsed,
  onToggleDir,
  onOpen,
  actions,
  conflicts,
  onMenu
}: {
  node: ChangedTreeNode
  depth: number
  // 按相对路径记录收起状态；默认不收起，长列表仍能直接看到文件。
  collapsed: ReadonlySet<string>
  onToggleDir: (path: string) => void
  onOpen: (file: ChangedFile) => void
  actions?: (file: ChangedFile) => ReactNode
  conflicts?: readonly string[]
  onMenu?: (target: { label: string; files: readonly ChangedFile[]; directory: boolean }, x: number, y: number) => void
}) {
  return (
    <>
      {node.dirs.map((dir) => {
        const dirTotals = treeTotals(dir)
        const isCollapsed = collapsed.has(dir.path)
        return (
          <div
            className="changed-dir"
            key={dir.path}
            onContextMenu={(event) => {
              if (!onMenu) return
              event.preventDefault()
              event.stopPropagation()
              onMenu({ label: dir.path, files: changedTreeFiles(dir), directory: true }, event.clientX, event.clientY)
            }}
          >
            <button
              type="button"
              className="changed-dir-head"
              style={{ paddingLeft: 4 + depth * 12 }}
              title={dir.path}
              aria-expanded={!isCollapsed}
              onClick={() => onToggleDir(dir.path)}
            >
              <Icon name="chevron" size={10} className="changed-dir-chevron" />
              <Icon name="folder" size={11} />
              <span className="changed-dir-name">{dir.name}</span>
              <span className="changed-dir-totals">
                <span className="changed-dir-count">{dirTotals.files}</span>
                {dirTotals.additions > 0 ? <span className="add">+{dirTotals.additions}</span> : null}
                {dirTotals.deletions > 0 ? <span className="del">−{dirTotals.deletions}</span> : null}
              </span>
            </button>
            {isCollapsed ? null : (
              <ChangedTreeRows
                node={dir}
                depth={depth + 1}
                collapsed={collapsed}
                onToggleDir={onToggleDir}
                onOpen={onOpen}
                actions={actions}
                conflicts={conflicts}
                onMenu={onMenu}
              />
            )}
          </div>
        )
      })}
      {node.files.map((file) => (
        <div
          className="changed-file"
          key={file.path}
          style={{ paddingLeft: 4 + depth * 12 }}
          onContextMenu={(event) => {
            if (!onMenu) return
            event.preventDefault()
            event.stopPropagation()
            onMenu({ label: file.path, files: [file], directory: false }, event.clientX, event.clientY)
          }}
        >
          <button
            type="button"
            className="changed-file-main"
            title={`${file.path} · ${changeLabel[file.kind] ?? file.kind}`}
            onClick={() => onOpen(file)}
          >
            <span
              className={`changed-file-dot ${file.kind}`}
              title={changeLabel[file.kind] ?? file.kind}
              aria-hidden="true"
            />
            {conflicts?.includes(file.path) ? (
              <span className="changed-file-conflict" title="冲突未解决" role="status" aria-label="冲突未解决">
                <Icon name="alert" size={11} />
              </span>
            ) : null}
            <span className="changed-file-name mono">{fileNameOf(file.path)}</span>
            {file.staged === true ? (
              <span className="changed-file-staged" title="已暂存到 Git 暂存区">已暂存</span>
            ) : null}
            <span className="changed-file-counts">
              {file.additions !== null ? <span className="add">+{file.additions}</span> : null}
              {file.deletions !== null ? <span className="del">−{file.deletions}</span> : null}
            </span>
          </button>
          {actions ? actions(file) : null}
        </div>
      ))}
    </>
  )
}

function ChangedFileTree({
  files,
  onOpen,
  actions,
  conflicts,
  onMenu
}: {
  files: readonly ChangedFile[]
  onOpen: (file: ChangedFile) => void
  actions?: (file: ChangedFile) => ReactNode
  conflicts?: readonly string[]
  onMenu?: (target: { label: string; files: readonly ChangedFile[]; directory: boolean }, x: number, y: number) => void
}) {
  const tree = useMemo(() => buildChangedTree(files), [files])
  // 折叠状态放在单个文件树里：同一次改动刷新后仍按目录路径保留，只影响展示。
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const toggleDir = useCallback((path: string) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])
  const totals = useMemo(() => treeTotals(tree), [tree])
  const staged = stagedFileCount(files)
  return (
    <div className="changed-tree">
      <div className="changed-tree-summary">
        <span>{totals.files} 个文件</span>
        {totals.additions > 0 ? <span className="add">+{totals.additions}</span> : null}
        {totals.deletions > 0 ? <span className="del">−{totals.deletions}</span> : null}
        {staged > 0 ? <span className="staged">{staged} 已暂存</span> : null}
      </div>
      <ChangedTreeRows
        node={tree}
        depth={0}
        collapsed={collapsed}
        onToggleDir={toggleDir}
        onOpen={onOpen}
        actions={actions}
        conflicts={conflicts}
        onMenu={onMenu}
      />
    </div>
  )
}

// 只让小徽标订阅未读数量，几 MB 的 RealDock 不因终端输出重渲染。
function TerminalUnreadBadge() {
  const count = useTerminalAttention((state) => state.unread.size)
  if (!count) return null
  return <span className="badge" title={`${count} 个终端有新输出`}>•</span>
}

export function RealDock() {
  const selectDockStage = useMemo(() => createDockStageSelector(), [])
  const rpc = useCore((state) => state.rpc)
  const notify = useShell((state) => state.notify)
  const activeId = useCore((state) => state.activeId)
  const status = useCore((state) => state.status)
  const conversations = useCore((state) => state.conversations)
  const dockStage = useCore((state) => selectDockStage(dockItemsOf(state.activeId, state.itemsByConversation)))
  const handoff = useCore((state) => state.handoff)
  // 当前会话的打开文件列表与活动文件只取需要的部分：文件内容或滚动位置变化不牵动整个右栏重渲染。
  const activeFilePath = useExplorerTabs((state) => (activeId ? state[activeId]?.active ?? null : null))
  const fileTabPathsKey = useExplorerTabs((state) =>
    activeId ? JSON.stringify((state[activeId]?.tabs ?? EMPTY_EXPLORER_TABS.tabs).map((each) => each.path)) : ''
  )
  const fileTabPaths = useMemo<string[]>(() => {
    if (!fileTabPathsKey) return []
    try {
      const parsed: unknown = JSON.parse(fileTabPathsKey)
      return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : []
    } catch {
      return []
    }
  }, [fileTabPathsKey])
  const [delivery, setDelivery] = useState<DeliveryView>('accept')
  // Git 内层视图默认「更改」：打开页签先看到本轮改动，历史和分支按需切换。
  const [gitView, setGitView] = useState<GitView>('changes')
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const saved = localStorage.getItem('assay.dockTab')
      return resolveDockTab(saved, isDockTab) ?? 'turn'
    } catch {
      return 'turn'
    }
  })
  // 终端 xterm 一旦显示就保持挂载；切到文件/Git 时只隐藏，切回来不会重放 daemon 缓冲。
  const [terminalOpened, setTerminalOpened] = useState(tab === 'terminal')
  useEffect(() => {
    if (tab === 'terminal') setTerminalOpened(true)
  }, [tab])
  const [changes, setChanges] = useState<RepoChangeView[] | null>(null)
  // 聚焦是纯前端视图状态：只改变右栏占用的网格列，不重建内层面板，页签和滚动位置因此留在原地。
  const [focused, setFocused] = useState(false)
  // 折叠区里的重面板（子执行/工作树/端口）等真正展开再挂载，首屏只保留折叠头。
  const [subagentsOpen, setSubagentsOpen] = useState(false)
  const [worktreesOpen, setWorktreesOpen] = useState(false)
  const [portsOpen, setPortsOpen] = useState(false)
  const [branches, setBranches] = useState<ProjectHead[] | null>(null)
  const [branchOptions, setBranchOptions] = useState<ProjectBranches[] | null>(null)
  const [branchChoice, setBranchChoice] = useState('')
  const [checks, setChecks] = useState<TaskCheck[] | null>(null)
  // 任务涉及的每个仓库各自可能配置检查命令；空数组表示提交只会直接进入待验收。
  const [checkCommands, setCheckCommands] = useState<string[]>([])
  // core 的检查运行状态：另开客户端或重新加载时也要能禁用按钮，避免重复运行。
  const [checkRunning, setCheckRunning] = useState(false)
  // 单独运行检查 / 把失败检查交给 Agent 的请求进行中；两者互斥，避免并发点击。
  const [checkAction, setCheckAction] = useState<'run' | 'handoff' | null>(null)
  // 已经交给 Agent 的检查 id；core 端以稳定 ref 去重，这里只负责按钮反馈。
  const [handedOffChecks, setHandedOffChecks] = useState<Set<string>>(() => new Set())
  const [task, setTask] = useState<Task | null>(null)
  // 提交验收会先运行检查；等待期间锁住按钮，避免连点触发第二次提交。
  const [submitting, setSubmitting] = useState(false)
  const [redoReason, setRedoReason] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  // 多仓库时提交信息按仓库保存：切换或刷新都不会把 A 仓库的信息带到 B 仓库。
  const [commitMessages, setCommitMessages] = useState<Record<string, string>>({})
  const [gitBusy, setGitBusy] = useState(false)
  // 当前正在执行的 Git 动作与仓库；用于只给被点击的按钮显示转圈与进行中文案。
  const [gitPending, setGitPending] = useState<{ kind: string; repo: string } | null>(null)
  const [generatingRepo, setGeneratingRepo] = useState<string | null>(null)
  const [amendByRepo, setAmendByRepo] = useState<Record<string, boolean>>({})
  const [gitError, setGitError] = useState<string | null>(null)
  // 每个仓库暂停中的操作与冲突文件；只用于 Git 页的横幅和冲突标记。
  const [gitStatuses, setGitStatuses] = useState<Record<string, GitStatus>>({})
  const [gitStatusRevision, setGitStatusRevision] = useState(0)
  // 每个仓库自己的错误：一个仓库失败时错误留在它的卡片里，不被另一个仓库的动作顶掉。
  const [repoErrors, setRepoErrors] = useState<Record<string, string>>({})
  // Git「历史」按仓库读取提交记录；空对象表示还没读过，与「读过但没有提交」区分。
  const [repoHistories, setRepoHistories] = useState<Record<string, RepoHistoryEntry>>({})
  const [historiesLoading, setHistoriesLoading] = useState(false)
  // 正在加载更多提交的仓库路径；同时只允许一个分页请求，避免重复追加同一页。
  const [historyMore, setHistoryMore] = useState<string | null>(null)
  const [diff, setDiff] = useState<OpenDiff | null>(null)
  // 提交/分支对比的二级视图；为空时 Git 页仍显示改动、历史或分支列表。
  const [gitReview, setGitReview] = useState<GitReview | null>(null)
  const [reviewBusy, setReviewBusy] = useState(false)
  // 从导览点进来的目标行；null 表示只打开文件，不定位到具体行。
  const [diffFocus, setDiffFocus] = useState<ReviewFocus | null>(null)
  // Git 改动树右键菜单：目标仓库、文件集合（文件夹会展开为子树全部文件）与视口坐标。
  const [changeMenu, setChangeMenu] = useState<{
    x: number
    y: number
    project: string
    label: string
    directory: boolean
    files: ChangedFile[]
  } | null>(null)
  // 每打开一次 diff 就递增，通知 DiffView 重新读取归属并重新定位，避免复用旧记录。
  const [attributionNonce, setAttributionNonce] = useState(0)
  const [loading, setLoading] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<ToolGroupId>>(() => new Set(TOOL_GROUPS.map((group) => group.id)))
  const reloadId = useRef(0)
  // 定时静默刷新与手动/动作触发的 reload 共用序号，较旧请求的结果不会覆盖较新的列表。
  const changesRequestRef = useRef(0)
  const reloadActiveRef = useRef(0)
  const gitBusyRef = useRef(false)
  gitBusyRef.current = gitBusy
  const conversation = conversations.find((each) => each.id === activeId)
  // TFVC 项目就地运行，工作区就是会话的项目目录；Git 项目的探测会很快返回 false。
  const tfsProjectPath = conversation?.workspacePath ?? conversation?.projectPaths[0] ?? ''
  const [tfsDetection, setTfsDetection] = useState<TfsDetection | null>(null)
  const reopenShortcut = useKeybindingLabel('reopen-closed-view')
  // 只显示当前会话可重新打开的条数；历史可能来自其他会话，不在这里混算。
  const closedCount = useClosedViews((state) =>
    activeId ? state.entries.reduce((count, entry) => (entry.conversationId === activeId ? count + 1 : count), 0) : 0
  )
  // 单独运行检查与失败回传是同一组 core 能力；旧 core 不显示这两个入口。
  const checkRunSupported = rpc?.features.includes('task-check-run') === true
  // 检查历史按时间倒序；同一命令只取最新一条，旧的失败不会盖住后来的通过。
  const latestChecks = (() => {
    const latest = new Map<string, TaskCheck>()
    for (const check of checks ?? []) if (!latest.has(check.command)) latest.set(check.command, check)
    return [...latest.values()]
  })()
  // 最近一条失败的检查就是要回传给 Agent 的证据。
  const latestFailedCheck = latestChecks.find((check) => check.status === 'failed') ?? null
  // 按钮不能运行时把原因直接写出来，不留下“点了没反应”的死路。
  const checkRunDisabledReason = !task
    ? '还没有读取到任务。'
    : checkCommands.length === 0
      ? '项目还没有配置检查命令。'
      : !task.repos.some((repo) => !repo.reference && repo.worktreePath !== null)
        ? '任务还没有可检查的 worktree，请先开始执行任务。'
        : checkRunning
          ? '检查正在运行，请等待当前检查结束。'
          : null
  // 聚焦只改变右栏布局，但仍复用同一个滚动容器；进出时自己保存和恢复位置。
  const bodyRef = useRef<HTMLDivElement>(null)
  const savedScrollTop = useRef(0)
  const restoreScrollOnExit = useRef(false)
  // 浏览器要有会话才能打开页面；交付要有任务才有内层视图，其余查看页签始终可放大。
  const canFocus =
    isFocusTab(tab) &&
    (tab !== 'browser' || Boolean(activeId)) &&
    (tab !== 'accept' || Boolean(conversation?.taskId))

  useEffect(() => {
    setCollapsedGroups(new Set(TOOL_GROUPS.map((group) => group.id)))
  }, [activeId])

  useEffect(() => {
    if (!rpc || !tfsProjectPath || !rpc.features.includes('tfs')) {
      setTfsDetection(null)
      return
    }
    const cached = tfsDetections.get(tfsProjectPath)
    if (cached) {
      setTfsDetection(cached.tfs ? cached : null)
      return
    }
    let cancelled = false
    void rpc.call('tfs.detect', { path: tfsProjectPath }).then((detection) => {
      tfsDetections.set(tfsProjectPath, detection)
      if (!cancelled) setTfsDetection(detection.tfs ? detection : null)
    }).catch(() => {
      if (!cancelled) setTfsDetection(null)
    })
    return () => {
      cancelled = true
    }
  }, [rpc, tfsProjectPath])

  // 任务启动时 core 已开始监听；这里再确认一次，覆盖重启前已存在的会话。
  useEffect(() => {
    if (!rpc || !tfsDetection) return
    void rpc.call('tfs.watch', { project: tfsDetection.project }).catch(() => {})
  }, [rpc, tfsDetection])

  // TFVC 项目用 TFS 页代替 Git 页；切回 Git 项目时恢复。
  useEffect(() => {
    if (tfsDetection && tab === 'git') setTab('tfs')
    if (!tfsDetection && tab === 'tfs') setTab('git')
  }, [tfsDetection, tab])

  useEffect(() => {
    if (handoff && handoff.handoff.state !== 'done' && handoff.conversationId === activeId) setTab('browser')
  }, [handoff, activeId])

  useEffect(() => {
    if (tab === 'accept' && !conversation?.taskId) setTab('turn')
  }, [tab, conversation?.taskId])

  useEffect(() => {
    // 动态文件页签不持久化：重启后文件内容不在内存里，记住上一个固定页签更可靠。
    if (tab === 'file') return
    try {
      localStorage.setItem('assay.dockTab', tab)
    } catch {
      // The last tab is a convenience; a blocked store only forgets it.
    }
  }, [tab])

  // 最后一个文件标签被关闭、或切到没有打开文件的会话时，退回文件树页签。
  useEffect(() => {
    if (tab === 'file' && (!activeId || !activeFilePath)) setTab('files')
  }, [tab, activeId, activeFilePath])

  // 切走页签时清掉折叠区状态：返回时 <details> 默认是关的，不能让旧状态把重面板重新挂载。
  useEffect(() => {
    setSubagentsOpen(false)
    setWorktreesOpen(false)
    setPortsOpen(false)
  }, [tab])

  // core 连上并给出会话列表后，清掉已删除会话的关闭历史、文件标签与目录缓存；
  // 连接前列表为空，不能据此删除。
  useEffect(() => {
    if (status !== 'connected') return
    const existing = new Set(conversations.map((each) => each.id))
    pruneClosedViews(existing)
    pruneExplorerTabs(existing)
    pruneExplorerNav(existing)
  }, [status, conversations])

  const enterFocus = useCallback(() => {
    savedScrollTop.current = bodyRef.current?.scrollTop ?? 0
    setFocused(true)
  }, [])

  const exitFocus = useCallback(() => {
    restoreScrollOnExit.current = true
    setFocused(false)
  }, [])

  useEffect(() => {
    if (!focused) return
    let timer: number | undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 等事件分发结束再判断 defaultPrevented：xterm、浏览器截图和弹窗都可能已经消费了 Esc，
      // 不能把它们当成退出聚焦。
      timer = window.setTimeout(() => {
        if (!event.defaultPrevented) exitFocus()
      }, 0)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [focused, exitFocus])

  useEffect(() => {
    if (focused || !restoreScrollOnExit.current) return
    restoreScrollOnExit.current = false
    const body = bodyRef.current
    const top = savedScrollTop.current
    // 网格列宽先回到右栏，再恢复滚动位置，避免被退回窄栏后的高度截断。
    const raf = requestAnimationFrame(() => {
      if (body) body.scrollTop = top
    })
    return () => cancelAnimationFrame(raf)
  }, [focused])

  // 当前页签不再适合聚焦（例如切到没有任务的会话）时，不要让主区继续被盖住。
  useEffect(() => {
    if (focused && !canFocus) exitFocus()
  }, [focused, canFocus, exitFocus])

  // 来自 Agent、命令面板和 FileLink 的语义命令：detail 可以是页签名或 { tab }。
  // 先解析旧页签别名，再校验当前会话是否拥有该页签，FileLink 才能先切到文件页再投递定位事件。
  useEffect(() => {
    const onOpenTab = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const next = resolveDockTab(event.detail, isDockTab)
      if (!next) return
      if (next === 'accept' && !conversation?.taskId) return
      setTab(next)
    }
    window.addEventListener('assay:open-dock-tab', onOpenTab)
    return () => window.removeEventListener('assay:open-dock-tab', onOpenTab)
  }, [conversation?.taskId])

  // 回复、终端和命令面板里的文件链接：读取成功后切到右栏顶部的动态文件页签。
  useEffect(() => {
    const onOpenFile = (event: Event) => {
      if (!(event instanceof CustomEvent) || !activeId) return
      const detail: unknown = event.detail
      if (!detail || typeof detail !== 'object' || !('path' in detail) || typeof detail.path !== 'string') return
      // 路径本身可能带 `:line[:col]`；事件里的 line/col 优先，兼容旧的只传 path 的调用方。
      const parsed = parseFileTarget(detail.path)
      const path = parsed?.path ?? detail.path
      const line =
        'line' in detail && typeof detail.line === 'number' && Number.isInteger(detail.line) && detail.line > 0
          ? detail.line
          : parsed?.line
      const col =
        'col' in detail && typeof detail.col === 'number' && Number.isInteger(detail.col) && detail.col > 0
          ? detail.col
          : parsed?.col
      void openExplorerFile(activeId, path, line !== undefined ? { line, col } : undefined).then((result) => {
        if (!result.ok) {
          notify(result.error)
          return
        }
        // 请求期间切到别的会话时不要把当前右栏也切走。
        if (useCore.getState().activeId === activeId) setTab('file')
      })
    }
    window.addEventListener('assay:open-file', onOpenFile)
    return () => window.removeEventListener('assay:open-file', onOpenFile)
  }, [activeId, notify])

  // Five places work lives; a task adds one delivery tab. Secondary panels hang inside the one
  // they belong to instead of expanding this row: checks/PR/accept in delivery, ports in terminal,
  // worktrees in Git, subagents in this turn.
  const tabs: { id: Tab; label: string; group: number }[] = [
    { id: 'turn', label: '本轮', group: 0 },
    { id: 'files', label: '文件', group: 1 },
    ...(tfsDetection
      ? [{ id: 'tfs' as const, label: 'TFS', group: 1 }]
      : [{ id: 'git' as const, label: 'Git', group: 1 }]),
    { id: 'terminal', label: '终端', group: 2 },
    { id: 'browser', label: '浏览器', group: 2 },
    ...(conversation?.taskId ? [{ id: 'accept' as const, label: '交付', group: 3 }] : [])
  ]

  // 固定页签与动态文件页签共用 roving tabindex 和方向键顺序；文件页签用编码后的路径作稳定标识。
  const activeTabKey = tab === 'file' && activeFilePath ? fileTabKey(activeFilePath) : tab
  const tabKeys: string[] = [...tabs.map((each) => each.id), ...fileTabPaths.map(fileTabKey)]
  // 当前页签的面板统一带 tabpanel 语义；空态面板也进入 Tab 顺序，键盘用户不会卡在页签上。
  const panelA11y = {
    role: 'tabpanel' as const,
    id: dockPanelDomId(activeTabKey),
    'aria-labelledby': dockTabDomId(activeTabKey),
    tabIndex: 0
  }

  // 方向键在页签组内移动焦点并立即选中；Home/End 跳到首尾。焦点先落到目标按钮，
  // 再更新选中页签，读屏和视觉焦点不会短暂错位。
  const moveTabFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = nextDockTabIndex(tabKeys.indexOf(activeTabKey), tabKeys.length, event.key)
    if (index === null) return
    const nextKey = tabKeys[index]
    if (!nextKey) return
    event.preventDefault()
    document.getElementById(dockTabDomId(nextKey))?.focus()
    const nextPath = filePathFromTabKey(nextKey)
    if (nextPath !== null && activeId) {
      updateExplorerTabs(activeId, (state) => ({ ...state, active: nextPath }))
      setTab('file')
      return
    }
    if (isDockTab(nextKey)) {
      setTab(nextKey)
      if (nextKey === 'accept') setDelivery('accept')
    }
  }

  const moveDeliveryFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = nextDockTabIndex(
      DELIVERY_VIEWS.findIndex((view) => view === delivery),
      DELIVERY_VIEWS.length,
      event.key
    )
    if (index === null) return
    const next = DELIVERY_VIEWS[index]
    if (!next) return
    event.preventDefault()
    document.getElementById(deliveryTabDomId(next))?.focus()
    setDelivery(next)
  }

  // 悬停或聚焦页签时预取分块：首次切换通常已命中缓存，同时首屏不下载未用到的面板。
  const preloadTab = (id: Tab) => preloadDockPanels(panelKindsForTab(id, delivery))

  const reload = useCallback(async () => {
    if (!rpc || !activeId) return
    reloadActiveRef.current += 1
    try {
      const id = ++reloadId.current
      const changesToken = ++changesRequestRef.current
      setLoading(true)
      const taskId = conversation?.taskId
      const [rawChanges, nextBranches, nextBranchOptions] = await Promise.all([
        taskId
          ? rpc.call('tasks.changes', { id: taskId }).catch(() => null)
          : rpc.call('conversations.changes', { id: activeId }).catch(() => null),
        // 任务的 worktree 分支由任务绑定，git-service 也拒绝在任务会话上切换分支；
        // 分支状态改用 tasks.branches，它返回用户选择的仓库路径而不是 worktree 路径。
        taskId
          ? rpc.call('tasks.branches', { id: taskId }).catch(() => null)
          : rpc.call('conversations.branches', { id: activeId }).catch(() => null),
        taskId ? Promise.resolve(null) : rpc.call('conversations.branchOptions', { id: activeId }).catch(() => null)
      ])
      const nextChanges = normalizeChanges(rawChanges)
      if (id !== reloadId.current) return
      const [nextChecks, nextTask, nextCheckRunning] = taskId
        ? await Promise.all([
            rpc.call('tasks.checks', { id: taskId }).catch(() => null),
            rpc.call('tasks.get', { id: taskId }).catch(() => null),
            checkRunSupported
              ? rpc.call('tasks.checkRunning', { id: taskId }).catch(() => ({ running: false }))
              : Promise.resolve({ running: false })
          ])
        : [null, null, { running: false }]
      if (id !== reloadId.current) return
      // 定时静默刷新若已带回更新结果，就不再用较旧的 reload 结果覆盖改动与分支。
      if (changesToken === changesRequestRef.current) {
        setChanges(nextChanges)
        setBranches(nextBranches)
      }
      setBranchOptions(nextBranchOptions)
      setChecks(nextChecks)
      setTask(nextTask)
      setCheckRunning(nextCheckRunning.running)
      setLoading(false)
      setGitStatusRevision((value) => value + 1)
    } finally {
      reloadActiveRef.current -= 1
    }
  }, [rpc, activeId, conversation?.taskId, checkRunSupported])

  // Git 页每 3 秒静默刷新改动与分支：外部编辑器（如 VS）保存文件后几秒内自动出现在列表里。
  // 不切换 loading、不重置其他面板状态；请求失败或窗口隐藏时保留当前列表。
  useEffect(() => {
    if (tab !== 'git' || !rpc || !activeId) return
    let cancelled = false
    let busy = false
    const refresh = async () => {
      if (cancelled || busy || gitBusyRef.current || reloadActiveRef.current > 0 || document.hidden) return
      busy = true
      const taskId = conversation?.taskId
      const token = ++changesRequestRef.current
      try {
        const [rawChanges, nextBranches] = await Promise.all([
          taskId
            ? rpc.call('tasks.changes', { id: taskId }).catch(() => undefined)
            : rpc.call('conversations.changes', { id: activeId }).catch(() => undefined),
          taskId
            ? rpc.call('tasks.branches', { id: taskId }).catch(() => undefined)
            : rpc.call('conversations.branches', { id: activeId }).catch(() => undefined)
        ])
        if (cancelled || token !== changesRequestRef.current) return
        if (rawChanges !== undefined) setChanges(normalizeChanges(rawChanges))
        if (nextBranches !== undefined) setBranches(nextBranches)
      } finally {
        busy = false
      }
    }
    const timer = window.setInterval(() => void refresh(), 3000)
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [tab, rpc, activeId, conversation?.taskId])

  // 任务涉及的仓库：任务已加载时以它的 repos 为准（多仓库检查会全部运行），
  // 任务还没读到时先用会话的主工作区，让验收页在首屏也能判断有没有检查。
  const checkPaths = useMemo(() => {
    const paths = [...new Set((task?.repos ?? []).map((repo) => repo.path).filter(Boolean))]
    if (paths.length) return paths
    const fallback = conversation?.workspacePath ?? conversation?.projectPaths[0]
    return fallback ? [fallback] : []
  }, [task?.repos, conversation?.workspacePath, conversation?.projectPaths])

  // 读取项目配置里的 check 命令：只对任务会话有用，自由聊天没有可提交的验收。
  useEffect(() => {
    if ((tab !== 'accept' && tab !== 'check') || !rpc || !conversation?.taskId || checkPaths.length === 0) {
      setCheckCommands([])
      return
    }
    let current = true
    void Promise.all(
      checkPaths.map((path) =>
        rpc.call('projects.config', { path }).then(
          (info) => info?.config.check?.trim() || null,
          () => null
        )
      )
    ).then((commands) => {
      if (!current) return
      // 同一个检查命令只显示一次；任务有多个仓库时仍能全部列出。
      setCheckCommands([...new Set(commands.filter((command): command is string => Boolean(command)))])
    })
    return () => { current = false }
  }, [tab, rpc, conversation?.taskId, checkPaths])

  // 会话末尾的回合卡用 { view: 'check' } 请求打开交付页的检查视图；
  // 只对任务会话生效，其他会话忽略，避免打开不存在的交付页。
  useEffect(() => {
    const onOpenDelivery = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const view = requestedDeliveryView(event.detail)
      if (!view || !conversation?.taskId) return
      // 视图没变化时下面的 effect 不会重新刷新，这里补一次；变化时交给 effect 统一处理。
      if (tab === 'accept' && delivery === view) void reload()
      setTab('accept')
      setDelivery(view)
    }
    window.addEventListener('assay:open-delivery', onOpenDelivery)
    return () => window.removeEventListener('assay:open-delivery', onOpenDelivery)
  }, [tab, delivery, conversation?.taskId, reload])

  // 提交验收相关的视图（验收/检查）在打开时刷新，确保 stale 状态按当前工作区重新计算。
  useEffect(() => {
    if (tab === 'git' || tab === 'files' || (tab === 'accept' && (delivery === 'accept' || delivery === 'check'))) {
      void reload()
    }
  }, [tab, delivery, reload])

  // 回合结束并记录工作区改动后刷新右栏：停留在 Git 页时也要立即看到本轮改过的文件，
  // 不必切换页签或手动点刷新。旧 core 没有该通知时保持打开页签时的刷新。
  useEffect(() => {
    if (!rpc || !activeId) return
    return subscribeTurnChangesRefresh(rpc, activeId, () => void reload())
  }, [rpc, activeId, reload])

  // Git 改动树右键菜单打开时，Esc、滚动或点击菜单外都会关闭；菜单项自身点击不受影响。
  useEffect(() => {
    if (!changeMenu) return
    const close = () => setChangeMenu(null)
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 捕获阶段先吃掉 Esc：只关菜单，不要同时触发聊天停止。
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    const onPointer = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.git-change-menu')) return
      close()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('scroll', close, true)
    }
  }, [changeMenu])

  useEffect(() => {
    setChangeMenu(null)
    setChanges(null)
    setBranches(null)
    setChecks(null)
    setTask(null)
    setCheckRunning(false)
    setCheckAction(null)
    setHandedOffChecks(new Set())
    setDiff(null)
    setGitReview(null)
    setReviewBusy(false)
    setDiffFocus(null)
    setActionError(null)
    setRedoReason('')
    setCommitMessages({})
    setAmendByRepo({})
    setGeneratingRepo(null)
    setGitError(null)
    setRepoErrors({})
    setGitStatuses({})
    setRepoHistories({})
    setHistoryMore(null)
    setBranchChoice('')
    setBranchOptions(null)
    void reload()
  }, [reload])

  // 提交验收：core 会先跑项目配置的检查；失败时把命令和输出发给 Agent 并拒绝提交，
  // 这里无论成败都刷新，让交付页立刻显示新的任务状态和检查记录。
  const submitTask = async () => {
    if (!rpc || !task || submitting || task.status !== 'running' || !task.awaitingInput) return
    setSubmitting(true)
    setActionError(null)
    try {
      const next = await rpc.call('tasks.submit', { id: task.id })
      setTask(next)
    } catch (error) {
      setActionError(describeSubmitError(error))
    } finally {
      await reload()
      setSubmitting(false)
    }
  }

  // 单独运行项目检查：只记录检查证据，不提交验收；core 用同一把检查锁挡住重复运行。
  const runCheckOnly = async () => {
    if (!rpc || !task || !checkRunSupported || checkAction !== null || checkRunning || submitting) return
    if (checkRunDisabledReason) return
    setCheckAction('run')
    setActionError(null)
    try {
      await rpc.call('tasks.runCheck', { id: task.id })
    } catch (error) {
      setActionError(describeSubmitError(error))
    } finally {
      await reload()
      setCheckAction(null)
    }
  }

  // 把最近一次失败的检查交给 Agent；core 以检查 id 生成稳定 ref，同一份失败只送达一次。
  const handoffFailedCheck = async () => {
    if (!rpc || !task || !checkRunSupported || !latestFailedCheck || checkAction !== null || submitting) return
    setCheckAction('handoff')
    setActionError(null)
    try {
      await rpc.call('tasks.handoffChecks', { id: task.id, checkIds: [latestFailedCheck.id] })
      setHandedOffChecks((current) => new Set(current).add(latestFailedCheck.id))
    } catch (error) {
      setActionError(describeSubmitError(error))
    } finally {
      setCheckAction(null)
    }
  }

  const acceptTask = async () => {
    if (!rpc || !task || submitting) return
    setSubmitting(true)
    setActionError(null)
    try {
      const next = await rpc.call('tasks.move', { id: task.id, status: 'done' })
      setTask(next)
    } catch (error) {
      setActionError(describeSubmitError(error))
    } finally {
      await reload()
      setSubmitting(false)
    }
  }

  const redoTask = async () => {
    if (!rpc || !task || submitting) return
    setActionError(null)
    // Return with what was seen, not only a sentence: the failed output and the files in play.
    const evidence = [
      redoReason.trim(),
      blockingChecks.length
        ? `失败或过期的检查：\n${blockingChecks
            .map((check) => `- ${checkLabel[check.status] ?? check.status} · ${check.command}\n${check.output.slice(-1200)}`)
            .join('\n')}`
        : '',
      regressedChecks.length
        ? `比基线退步的检查：\n${regressedChecks
            .map((check) => {
              const before = check.baseline ? checkSummaryLabel(check.baseline.summary) : '未记录'
              const after = check.summary ? checkSummaryLabel(check.summary) : '未记录'
              const delta = check.baseline ? `（${checkDeltaLabel(check.baseline.delta)}）` : ''
              return `- ${check.command}\n  上次接受：${before}\n  本次：${after}${delta}`
            })
            .join('\n')}`
        : '',
      changedFiles.length ? `本轮改动：\n${changedFiles.map((file) => `- ${file.path}`).join('\n')}` : ''
    ]
      .filter(Boolean)
      .join('\n\n')
    const next = await rpc.call('tasks.redo', { id: task.id, reason: evidence || undefined }).catch((error) => {
      setActionError(error instanceof Error ? error.message : String(error))
      return null
    })
    if (next) {
      setTask(next)
      setRedoReason('')
      await reload()
    }
  }

  useEffect(() => {
    const project = branchOptions?.[0]
    if (!project) return
    const currentRef = project.refs.find((ref) => ref === `refs/heads/${project.branch}`) ?? project.refs[0] ?? ''
    setBranchChoice((choice) => (choice && project.refs.includes(choice) ? choice : currentRef))
  }, [branchOptions])

  const switchBranch = () => {
    const project = branchOptions?.[0]
    // 任务 worktree 的分支由任务绑定，core 不接受切换；这里也不拿 worktree 路径去试探。
    if (!rpc || !activeId || !project || !branchChoice || conversation?.taskId) return
    setGitBusy(true)
    setGitPending({ kind: 'branch', repo: project.path })
    setGitError(null)
    const nextName = branchChoice.replace(/^refs\/(heads|remotes)\//, '')
    setBranches((current) => current?.map((head) => (head.path === project.path ? { ...head, branch: nextName } : head)) ?? null)
    setBranchOptions((current) => current?.map((option) => (option.path === project.path ? { ...option, branch: nextName } : option)) ?? null)
    reloadId.current++
    void rpc
      .call('conversations.switchBranch', { id: activeId, project: project.path, ref: branchChoice })
      .catch((error) => setGitError(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        setGitBusy(false)
        setGitPending(null)
      })
    // The checkout has moved even if a slow reply is still in flight; refresh independently.
    setTimeout(() => void reload(), 700)
  }

  const gitPath = gitRepoPathFor({
    taskId: conversation?.taskId,
    // 切换会话时 reload 还没跑完，旧 task 不能给新会话当仓库来源。
    task: task?.id === conversation?.taskId ? task : null,
    branches,
    changes,
    workspacePath: conversation?.workspacePath
  })

  // 任务会话的 Git 必须用 task 目标，core 才会在 worktree 上执行；自由会话保持 conversation 目标。
  const targetFor = useCallback(
    (project: string) =>
      gitTargetFor({ conversationId: activeId ?? '', taskId: conversation?.taskId }, project),
    [activeId, conversation?.taskId]
  )

  // 所有 Git 动作都按仓库分组：提交信息、推送、拉取只作用于用户看到的那个仓库。
  const repoGroups = useMemo(
    () =>
      gitRepoGroups({
        taskId: conversation?.taskId,
        // 切换会话时 reload 还没跑完，旧 task 不能给新会话当仓库来源。
        taskRepos: task && task.id === conversation?.taskId ? task.repos : null,
        changes,
        branches
      }),
    [conversation?.taskId, task, changes, branches]
  )

  // 暂停中的 rebase/merge/cherry-pick/revert 与冲突文件来自 git.status；只在 Git 页按仓库查询。
  const repoPathsKey = repoGroups.map((group) => group.path).join('\n')
  useEffect(() => {
    if (tab !== 'git' || !rpc || !activeId || !repoPathsKey) {
      setGitStatuses({})
      return
    }
    let current = true
    const paths = [...new Set(repoPathsKey.split('\n'))]
    void Promise.all(
      paths.map(async (path) => {
        const status = await rpc.call('git.status', { ...targetFor(path) }).catch(() => null)
        return [path, status] as const
      })
    ).then((entries) => {
      if (!current) return
      setGitStatuses(
        Object.fromEntries(entries.filter((entry): entry is readonly [string, GitStatus] => entry[1] !== null))
      )
    })
    return () => {
      current = false
    }
  }, [tab, rpc, activeId, repoPathsKey, targetFor, gitStatusRevision])

  // 「历史」读取仓库自己的提交，而不是只有本轮的几条：切到历史页或在 Git 页刷新后重读。
  // 每个仓库单独请求，一个失败不会让其他仓库的历史变成空白。
  useEffect(() => {
    // 任务还没开始、没有 worktree 时 core 无法读取历史；等开始执行后再读。
    const groups = repoGroups.filter((group) => group.hasWorktree)
    if (gitView !== 'history' || !rpc || !activeId || groups.length === 0) return
    let current = true
    setHistoriesLoading(true)
    void Promise.all(
      groups.map(async (group): Promise<readonly [string, RepoHistoryEntry]> => {
        try {
          const history = await rpc.call('git.history', { ...targetFor(group.path), ref: 'HEAD', offset: 0, query: '' })
          return [group.path, { commits: history.commits, tips: history.tips, next: history.next, error: null }] as const
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return [group.path, { commits: [], tips: [], next: null, error: message }] as const
        }
      })
    ).then((entries) => {
      if (!current) return
      setRepoHistories(Object.fromEntries(entries))
      setHistoriesLoading(false)
    })
    return () => {
      current = false
    }
  }, [gitView, rpc, activeId, repoGroups, targetFor])

  const repoOf = (project: string): GitRepoGroup | undefined => repoGroups.find((each) => each.path === project)
  const repoErrorFor = (project: string): string | null => repoErrors[project] ?? null
  const setRepoError = (project: string, message: string | null): void => {
    setRepoErrors((current) => {
      if (!message) {
        if (!(project in current)) return current
        const next = { ...current }
        delete next[project]
        return next
      }
      return { ...current, [project]: message }
    })
  }
  const messageFor = (project: string): string => commitMessages[project] ?? ''
  const amendFor = (project: string): boolean => amendByRepo[project] ?? false
  const setMessageFor = (project: string, message: string) =>
    setCommitMessages((current) => ({ ...current, [project]: message }))

  const commitChanges = async (project: string) => {
    const message = messageFor(project).trim()
    const blocker = repoActionBlocker(repoOf(project), 'commit', { message, busy: gitBusy })
    if (!rpc || !activeId || blocker) {
      if (blocker) setRepoError(project, blocker)
      return
    }
    setGitBusy(true)
    setGitPending({ kind: 'commit', repo: project })
    setRepoError(project, null)
    try {
      await rpc.call('git.execute', {
        ...targetFor(project),
        action: { kind: 'commit', message, push: false, ...(amendFor(project) ? { amend: true } : {}) }
      })
      setCommitMessages((current) => ({ ...current, [project]: '' }))
      setAmendByRepo((current) => ({ ...current, [project]: false }))
      await reload()
    } catch (error) {
      setRepoError(project, error instanceof Error ? error.message : String(error))
    } finally {
      setGitBusy(false)
      setGitPending(null)
    }
  }

  // The diff and recent commits go to a small model; the result is a starting point the user can edit.
  const generateCommitMessage = async (project: string) => {
    const blocker = repoActionBlocker(repoOf(project), 'generate', { busy: gitBusy || generatingRepo !== null })
    if (!rpc || !activeId || blocker) {
      if (blocker) setRepoError(project, blocker)
      return
    }
    setGeneratingRepo(project)
    setRepoError(project, null)
    try {
      const answer = await rpc.call('git.commitMessage', {
        ...targetFor(project)
      })
      if (answer.message.trim()) setMessageFor(project, answer.message.trim())
      else setRepoError(project, `「${repoOf(project)?.name ?? project}」本轮没有可生成提交信息的改动`)
    } catch (error) {
      setRepoError(project, error instanceof Error ? error.message : String(error))
    } finally {
      setGeneratingRepo(null)
    }
  }

  // 每个动作都必须显式给出仓库；不设默认主仓库，避免多仓库时提交到错误的对象。
  const runGit = async (action: GitAction, project: string) => {
    const blocker = isRepoGitAction(action.kind)
      ? repoActionBlocker(repoOf(project), action.kind, { busy: gitBusy })
      : null
    if (!rpc || !activeId || !project || blocker) {
      if (blocker) setRepoError(project, blocker)
      return
    }
    setGitBusy(true)
    setGitPending({ kind: action.kind, repo: project })
    setRepoError(project, null)
    try {
      await rpc.call('git.execute', { ...targetFor(project), action })
      await reload()
    } catch (error) {
      setRepoError(project, error instanceof Error ? error.message : String(error))
    } finally {
      setGitBusy(false)
      setGitPending(null)
    }
  }

  const abortOperation = async (project: string, label: string) => {
    const confirmed = await confirmAction({
      title: `${label}？`,
      description: '当前未完成的 Git 操作会中止；已经写入工作区的改动可能保留，不会自动还原。',
      confirmLabel: label,
      danger: true
    })
    if (!confirmed) return
    void runGit({ kind: 'abort' }, project)
  }

  // 取消更改：先确认再执行；已跟踪文件恢复到 HEAD，未跟踪文件会被删除。
  const discardChangedFiles = async (project: string, files: readonly ChangedFile[], label: string) => {
    const blocker = repoActionBlocker(repoOf(project), 'discard', { busy: gitBusy })
    if (blocker) {
      setRepoError(project, blocker)
      return
    }
    const targets = files.filter(canDiscardFile).map((file) => file.path)
    if (targets.length === 0) return
    const confirmed = await confirmAction({
      title: '取消更改？',
      description:
        targets.length === 1
          ? `将丢弃「${label}」未提交的修改并恢复到上次提交；未跟踪文件会被删除，无法恢复。`
          : `将丢弃「${label}」下 ${targets.length} 个文件未提交的修改并恢复到上次提交；未跟踪文件会被删除，无法恢复。`,
      details: targets.slice(0, 20).join('\n') + (targets.length > 20 ? `\n…另有 ${targets.length - 20} 个文件` : ''),
      confirmLabel: '取消更改',
      danger: true
    })
    if (!confirmed) return
    await runGit({ kind: 'discard', files: targets }, project)
  }

  const openChangeMenu = (
    project: string,
    target: { label: string; files: readonly ChangedFile[]; directory: boolean },
    x: number,
    y: number
  ) => {
    setChangeMenu({
      // 菜单贴着指针，但不跑出窗口右边或下边（宽度约 220、完整菜单高约 210）。
      x: Math.max(8, Math.min(x, window.innerWidth - 220)),
      y: Math.max(8, Math.min(y, window.innerHeight - 210)),
      project,
      label: target.label,
      directory: target.directory,
      files: [...target.files]
    })
  }

  // 文件行悬停时露出打开 diff、按当前状态可用的暂存动作与取消更改；目标始终是文件所在仓库。
  const fileActions = (group: GitRepoGroup, onOpen: (file: ChangedFile) => void) => (file: ChangedFile) => {
    const blocker = repoActionBlocker(group, 'stage', { busy: gitBusy })
    const discardBlocker = repoActionBlocker(group, 'discard', { busy: gitBusy })
    const staging = fileStagingState(file)
    const discardable = canDiscardFile(file)
    return (
      <>
        <button
          type="button"
          className="tool-btn real-file-action changed-file-action"
          title="打开 diff"
          onClick={() => onOpen(file)}
        >
          Diff
        </button>
        {staging.canStage ? (
          <button
            type="button"
            className="tool-btn real-file-action changed-file-action"
            title={blocker ?? `暂存到「${group.name}」`}
            disabled={Boolean(blocker)}
            onClick={() => void runGit({ kind: 'stage', files: [file.path] }, group.path)}
          >
            暂存
          </button>
        ) : null}
        {staging.canUnstage ? (
          <button
            type="button"
            className="tool-btn real-file-action changed-file-action"
            title={blocker ?? `从「${group.name}」取消暂存`}
            disabled={Boolean(blocker)}
            onClick={() => void runGit({ kind: 'unstage', files: [file.path] }, group.path)}
          >
            取消暂存
          </button>
        ) : null}
        {discardable ? (
          <button
            type="button"
            className="tool-btn real-file-action changed-file-action danger"
            title={discardBlocker ?? `丢弃「${group.name}」中 ${file.path} 未提交的修改`}
            disabled={Boolean(discardBlocker)}
            onClick={() => void discardChangedFiles(group.path, [file], file.path)}
          >
            取消更改
          </button>
        ) : null}
      </>
    )
  }

  const createBranch = async () => {
    const current = branches?.[0]?.branch
    if (!current || !gitPath) return
    const answer = await promptAction({
      title: '新建分支',
      description: `从当前分支 ${current} 创建并切换过去。`,
      label: '分支名称',
      placeholder: 'feature/…',
      maxLength: 200,
      confirmLabel: '创建'
    })
    if (answer === null) return
    const name = answer.trim()
    if (!name) return
    void runGit({ kind: 'create', name, ref: `refs/heads/${current}`, checkout: true }, gitPath)
  }

  // 导览和文件页都要读同一个文件 diff；抽出来复用，导览不新增后端接口。
  const fetchDiff = useCallback(
    async (project: string, file: string) => {
      if (!rpc || !activeId) return null
      return conversation?.taskId
        ? await rpc.call('tasks.diff', { id: conversation.taskId, repo: project, file }).catch(() => null)
        : await rpc.call('conversations.diff', { id: activeId, project, file }).catch(() => null)
    },
    [rpc, activeId, conversation?.taskId]
  )

  const { stageId: latestStageId, latestTurn, tools } = dockStage
  // Lines this turn's agent wrote, for the diff's per-line owner marks. A line a person later
  // changed no longer matches, so it reads as theirs again.
  // raw 保留原始缩进：持久归属按行内容哈希，去掉空白会让缩进代码永远对不上；
  // lines 去空白后的集合只用于后端不可用时按工具输入做本轮推断。
  const agentWrites = useMemo(() => {
    const lines = new Set<string>()
    const raw: string[] = []
    const take = (value: unknown, depth = 0) => {
      if (typeof value === 'string') {
        for (const line of value.split('\n')) {
          const text = line.trim()
          if (!text) continue
          lines.add(text)
          raw.push(line)
        }
        return
      }
      if (!value || typeof value !== 'object' || depth > 3) return
      for (const [key, each] of Object.entries(value)) {
        if (/^(new_string|content|newText|new_str|patch)$/.test(key)) take(each, depth + 1)
        else if (typeof each === 'object') take(each, depth + 1)
      }
    }
    for (const item of tools) {
      if (!/edit|write|apply_patch/i.test(item.name)) continue
      try {
        take(JSON.parse(item.input ?? '{}'))
      } catch {
        // An input that is not JSON has no lines to attribute.
      }
    }
    return { lines, raw }
  }, [tools])

  // 持久归属是增强信息：写入失败只在控制台留痕，diff 继续用本轮工具输入推断。
  const recordAttribution = useCallback(
    async (file: string) => {
      if (!rpc || !activeId || !latestStageId || !agentWrites.raw.length) return
      try {
        await rpc.call('attribution.record', {
          conversationId: activeId,
          path: file,
          stageId: latestStageId,
          lines: agentWrites.raw
        })
      } catch (error) {
        console.warn('行归属写入失败，diff 继续按本轮工具输入推断', error)
      }
    },
    [rpc, activeId, latestStageId, agentWrites]
  )

  // 打开文件 diff：先完成归属写入再设置 diff，让 DiffView 首次读取就能拿到记录；
  // 写入失败不阻塞打开，只降级到启发式标记。focus 有值时同时定位到导览点击的行。
  // 返回 false 表示 core 没有给出 diff（文件或仓库已不存在），重新打开时据此丢弃历史。
  const openDiff = async (project: string, file: string, focus?: ReviewFocus): Promise<boolean> => {
    setGitReview(null)
    setDiffFocus(focus ?? null)
    const [result] = await Promise.all([fetchDiff(project, file), recordAttribution(file)])
    setDiff(result ? { path: file, text: result.diff, truncated: result.truncated, key: 'worktree', project } : null)
    setAttributionNonce((value) => value + 1)
    return result !== null
  }

  // 历史分页：core 用 offset 和上次的 tips 快照续读；刷新后列表换了就以新列表为准。
  const loadMoreHistory = async (project: string) => {
    const entry = repoHistories[project]
    if (!rpc || !entry || entry.next === null || historyMore !== null) return
    setHistoryMore(project)
    try {
      const history = await rpc.call('git.history', {
        ...targetFor(project),
        ref: 'HEAD',
        offset: entry.next,
        query: '',
        tips: entry.tips
      })
      setRepoHistories((current) => {
        const previous = current[project]
        // 读取期间刷新或切换过仓库时，旧分页结果不能覆盖新列表。
        if (!previous || previous.next !== entry.next) return current
        return {
          ...current,
          [project]: {
            commits: [...previous.commits, ...history.commits],
            tips: history.tips,
            next: history.next,
            error: null
          }
        }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setRepoHistories((current) => {
        const previous = current[project]
        return previous ? { ...current, [project]: { ...previous, error: message } } : current
      })
    } finally {
      setHistoryMore(null)
    }
  }

  // 提交详情：git.detail 给出父提交和文件列表，再按 base/sha 调 git.diff 取单文件差异。
  // project 必须由历史所属的仓库传进来，多仓库时不会把提交读到主仓库上。
  const openCommit = async (sha: string, project: string) => {
    if (!rpc || !project || reviewBusy) return
    setReviewBusy(true)
    setGitError(null)
    try {
      const detail = await rpc.call('git.detail', { ...targetFor(project), sha })
      setGitReview({ kind: 'commit', project, detail })
      setDiff(null)
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error))
    } finally {
      setReviewBusy(false)
    }
  }

  // 分支对比：git.compare 以所选仓库的 HEAD 为基准；文件差异继续用 git.diff，base 取共同祖先。
  const openCompare = async (project: string, ref: string) => {
    if (!rpc || !project || !ref || reviewBusy) return
    setReviewBusy(true)
    setGitError(null)
    try {
      const comparison = await rpc.call('git.compare', { ...targetFor(project), ref })
      setGitReview({ kind: 'compare', project, ref, comparison })
      setDiff(null)
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error))
    } finally {
      setReviewBusy(false)
    }
  }

  const openCommittedDiff = async (base: string | null, sha: string, file: string, key: string, project: string) => {
    if (!rpc || !project) return
    setReviewBusy(true)
    setGitError(null)
    try {
      const result = await rpc.call('git.diff', { ...targetFor(project), base, sha, file })
      setDiffFocus(null)
      setDiff({ path: file, text: result.diff, truncated: result.truncated, key, project, base, sha })
      setAttributionNonce((value) => value + 1)
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error))
    } finally {
      setReviewBusy(false)
    }
  }

  // 关闭当前 diff 时记下作用域和定位行；重新打开时按 worktree / 提交 / 对比走原来的 RPC。
  const rememberOpenDiff = useCallback(() => {
    if (!diff || !activeId) return
    const line = diffFocus ? (diffFocus.newNo ?? diffFocus.oldNo) : null
    rememberClosedView({
      kind: 'diff',
      conversationId: activeId,
      project: diff.project,
      path: diff.path,
      diffKey: diff.key,
      ...(diff.base !== undefined ? { base: diff.base } : {}),
      ...(diff.sha !== undefined ? { sha: diff.sha } : {}),
      ...(line !== null
        ? { line, side: diffFocus?.newNo === null && diffFocus.oldNo !== null ? 'old' : 'new' }
        : {})
    })
  }, [diff, diffFocus, activeId])

  // 只有一次重新打开在途，连按快捷键不会重复读取、重复压入归属记录。
  const reopening = useRef(false)

  // 打开一条关闭历史；文件先读一次验证工作区仍然可用，Diff 先取到内容再替换面板。
  // 返回 false 表示目标已过期，调用方会丢弃这条历史并继续尝试下一条。
  const reopenClosedView = useCallback(
    async (entry: ClosedViewEntry): Promise<boolean> => {
      if (!rpc || !activeId || entry.conversationId !== activeId) return false
      if (entry.kind === 'file') {
        const target =
          entry.line !== undefined
            ? { line: entry.line, ...(entry.col !== undefined ? { col: entry.col } : {}) }
            : undefined
        const opened = await openExplorerFile(activeId, entry.path, target, {
          scrollTop: entry.scrollTop,
          scrollLeft: entry.scrollLeft,
          source: entry.source
        })
        if (!opened.ok) return false
        setTab('file')
        return true
      }
      const focus = focusForClosedView(entry)
      if (entry.diffKey === 'worktree' || !entry.sha) {
        const result = await fetchDiff(entry.project, entry.path)
        if (!result) return false
        setTab('git')
        setGitReview(null)
        setDiffFocus(focus)
        setDiff({
          path: entry.path,
          text: result.diff,
          truncated: result.truncated,
          key: 'worktree',
          project: entry.project
        })
        setAttributionNonce((value) => value + 1)
        return true
      }
      const result = await rpc
        .call('git.diff', { ...targetFor(entry.project), base: entry.base ?? null, sha: entry.sha, file: entry.path })
        .catch(() => null)
      if (!result) return false
      setTab('git')
      setGitReview(null)
      setDiffFocus(focus)
      setDiff({
        path: entry.path,
        text: result.diff,
        truncated: result.truncated,
        key: entry.diffKey,
        project: entry.project,
        base: entry.base ?? null,
        sha: entry.sha
      })
      setAttributionNonce((value) => value + 1)
      return true
    },
    [rpc, activeId, fetchDiff, targetFor]
  )

  // 从当前会话最新的关闭历史往前找，跳过并清掉已过期的文件和 diff。
  const reopenLastClosed = useCallback(async () => {
    if (!rpc || !activeId || reopening.current) return
    const candidates = closedViewsFor(activeId)
    if (!candidates.length) {
      notify('没有可重新打开的视图。')
      return
    }
    reopening.current = true
    try {
      for (const entry of candidates) {
        const opened = await reopenClosedView(entry)
        // 成功或失败都消费这条历史：失败说明目标已不存在，成功则视图已经打开。
        forgetClosedView(entry.id)
        if (opened) return
      }
      notify('关闭的文件或 Diff 已不存在，历史已清理。')
    } finally {
      reopening.current = false
    }
  }, [rpc, activeId, notify, reopenClosedView])

  // 统一快捷键和命令事件入口；输入框里的同名组合仍留给编辑行为。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!matchesKeybindingAction('reopen-closed-view', event)) return
      if (isEditableEventTarget(event.target)) return
      if (!activeId) return
      event.preventDefault()
      void reopenLastClosed()
    }
    const onCommand = () => void reopenLastClosed()
    window.addEventListener('keydown', onKey)
    window.addEventListener('assay:reopen-closed-view', onCommand)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('assay:reopen-closed-view', onCommand)
    }
  }, [activeId, reopenLastClosed])

  // 所有计数都从仓库分组取，任务的每个仓库各自贡献自己的文件和提交。
  const changedFiles = repoGroups.flatMap((group) => group.files)
  const stagedTotal = stagedFileCount(changedFiles)
  const changeTotals = changedFiles.reduce(
    (totals, file) => ({
      additions: totals.additions + (file.additions ?? 0),
      deletions: totals.deletions + (file.deletions ?? 0)
    }),
    { additions: 0, deletions: 0 }
  )
  // 每个文件带上所属仓库路径，导览点击 hunk 时才能复用 openDiff。
  const guideFiles = useMemo(
    () => repoGroups.flatMap((group) => group.files.map((file) => ({ ...file, project: group.path }))),
    [repoGroups]
  )
  const commitRows = repoGroups.flatMap((group) =>
    group.commits.map((commit) => ({ ...commit, project: group.path, repoLabel: repoBranchLabel(group) }))
  )
  const commits = commitRows
  const canAct = Boolean(task && (task.status === 'review' || (task.status === 'running' && task.awaitingInput)))
  // A failed or expired check is evidence the turn did not pass; accepting it would hide that.
  const blockingChecks = latestChecks.filter((check) => check.status === 'failed' || check.status === 'stale')
  // A check that fell below the last accepted run is a quality regression, even when it passes.
  const regressedChecks = latestChecks.filter((check) => check.baseline?.verdict === 'regressed')
  const canAccept = task?.status === 'review' ? blockingChecks.length === 0 && regressedChecks.length === 0 : canAct
  const running = conversation?.chat?.turn === 'running' || dockStage.streaming
  const turnLabel = latestTurn
    ? latestTurn.state === 'failed'
      ? '本轮失败'
      : latestTurn.state === 'interrupted'
        ? '本轮已停止'
        : '本轮已完成'
    : '还没有回合'
  // 右栏头部只展示当前工作目录；标题过长时省略，悬停可读完整路径。
  // 任务会话显示 agent 实际工作的 worktree，而不是 Git 目标所在的父仓库。
  const workspacePath = conversation?.workspacePath ?? branches?.[0]?.path ?? '项目'
  // 文件树和动态文件页签共用同一个项目根；没有可用路径时返回空串，由面板显示空态。
  const explorerRoot = conversation?.workspacePath ?? branches?.[0]?.path ?? ''

  useEffect(() => {
    const onOpenDock = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      // 既有 assay:open-dock 只用于可放大视图；别名解析与 open-dock-tab 共用同一份映射。
      const next = resolveDockTab(event.detail, isDockTab)
      if (next && isFocusTab(next)) setTab(next)
    }
    window.addEventListener('assay:open-dock', onOpenDock)
    return () => window.removeEventListener('assay:open-dock', onOpenDock)
  }, [])

  useEffect(() => {
    const onOpenDiff = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const target = parseOpenDiffDetail(event.detail)
      if (!target) return
      // 任务没有事件里的 project 时只能用 tasks.* 返回的仓库路径；worktree 路径会被 core 拒绝。
      const project =
        target.project ??
        (conversation?.taskId ? gitPath : workspacePath)
      if (!project) return
      setTab('git')
      // 事件里带行号时才定位；只有文件时保持原来的“打开整个 diff”行为。
      void openDiff(project, target.file, focusForOpenDiff(target) ?? undefined)
    }
    window.addEventListener('assay:open-diff', onOpenDiff)
    return () => window.removeEventListener('assay:open-diff', onOpenDiff)
  }, [openDiff, workspacePath, conversation?.taskId, gitPath])

  const refreshState = (
    <button type="button" className="btn small ghost" disabled={loading} onClick={() => void reload()}>
      刷新
    </button>
  )

  return (
    <aside className={`dock dock-polished${focused ? ' dock-focused' : ''}`} aria-label="工作台">
      <div className="dock-tabs" role="tablist" aria-label="右栏" onKeyDown={moveTabFocus}>
        {tabs.map((each, index) => (
          <Fragment key={each.id}>
            {index > 0 && tabs[index - 1]?.group !== each.group ? (
              <span className="dock-tab-sep" aria-hidden="true" />
            ) : null}
            <button
              type="button"
              role="tab"
              id={dockTabDomId(each.id)}
              className="dock-tab"
              aria-selected={tab === each.id}
              aria-controls={dockPanelDomId(each.id)}
              tabIndex={rovingTabIndex(activeTabKey, each.id)}
              onPointerEnter={() => preloadTab(each.id)}
              onFocus={() => preloadTab(each.id)}
              onClick={() => {
                setTab(each.id)
                if (each.id === 'accept') setDelivery('accept')
              }}
            >
              {each.label}
              {each.id === 'git' && changedFiles.length > 0 ? <span className="badge" title={`${changedFiles.length} 个改动文件`}>•</span> : null}
              {each.id === 'terminal' ? <TerminalUnreadBadge /> : null}
              {each.id === 'accept' && checks && checks.some((check) => check.status === 'failed') ? (
                <span className="badge warn">!</span>
              ) : null}
            </button>
          </Fragment>
        ))}
        <ExplorerFileTabs
          conversationId={activeId}
          root={explorerRoot}
          selected={tab === 'file'}
          selectedPath={activeFilePath}
          activeKey={activeTabKey}
          onSelect={() => setTab('file')}
        />
      </div>

      <div className="dock-head">
        <div className="dock-path" title={workspacePath}>
          <Icon name="folder" size={12} />
          <span>{workspacePath}</span>
        </div>
        <div className="dock-follow">
          <span
            className={`state-dot ${running ? 'run' : latestTurn?.state === 'failed' || latestTurn?.state === 'interrupted' ? 'wait' : 'ok'}`}
            aria-hidden="true"
          />
          <span className="dock-follow-text">{running ? '本轮进行中' : turnLabel}</span>
          {closedCount > 0 ? (
            <button
              type="button"
              className="icon-btn tiny"
              title={reopenShortcut ? `重新打开上次关闭的视图（${reopenShortcut}）` : '重新打开上次关闭的视图'}
              aria-label="重新打开上次关闭的视图"
              onClick={() => void reopenLastClosed()}
            >
              <Icon name="refresh" size={12} />
            </button>
          ) : null}
          <button type="button" className="icon-btn tiny" title="刷新" aria-label="刷新" onClick={() => void reload()}>
            <Icon name="refresh" size={12} />
          </button>
        </div>
        {canFocus ? (
          <button
            type="button"
            className="btn small ghost dock-focus-btn"
            aria-pressed={focused}
            title={focused ? '退出聚焦（Esc）' : '聚焦到主视图'}
            onClick={() => (focused ? exitFocus() : enterFocus())}
          >
            {focused ? '退出聚焦' : '聚焦'}
          </button>
        ) : null}
      </div>

      <div className="dock-body" ref={bodyRef}>
        {tab === 'accept' ? (
          <div className="delivery-tabs" role="tablist" aria-label="交付" onKeyDown={moveDeliveryFocus}>
            {DELIVERY_VIEWS.map((view) => (
              <button
                key={view}
                type="button"
                role="tab"
                id={deliveryTabDomId(view)}
                aria-selected={delivery === view}
                tabIndex={rovingTabIndex(delivery, view)}
                onPointerEnter={() => preloadDockPanels(deliveryPanelKinds(view))}
                onFocus={() => preloadDockPanels(deliveryPanelKinds(view))}
                onClick={() => setDelivery(view)}
              >
                {deliveryLabel[view]}
              </button>
            ))}
          </div>
        ) : null}
        {tab === 'turn' ? (
          <div className="panel" data-active="true" {...panelA11y}>
            {running ? (
              <div className="turn-progress" role="progressbar" aria-label="本轮进行中">
                <span />
              </div>
            ) : null}
            <div className="real-stat-row">
              <div className="real-stat">
                <b>{tools.length}</b>
                <span>工具调用</span>
              </div>
              <div className="real-stat">
                <b>{tfsDetection ? '—' : changedFiles.length}</b>
                <span>{tfsDetection ? 'TFS 挂起更改' : conversation?.taskId ? '任务改动' : '未提交改动'}</span>
              </div>
              <div className="real-stat">
                <b>{tfsDetection ? '—' : commits.length}</b>
                <span>{tfsDetection ? 'TFS 变更集' : '提交'}</span>
              </div>
            </div>
            <div>
              <div className="section-label">
                本轮工具
                {loading ? <span className="right">读取中…</span> : null}
              </div>
              <div className="real-stack">
                {tools.length ? (
                  <div className="tool-groups">
                    {TOOL_GROUPS.map((group) => {
                      const grouped = tools.filter((item) => toolGroupOf(item.name) === group.id)
                      if (!grouped.length) return null
                      return (
                        <div className="tool-group" key={group.id} role="group" aria-label={`${group.label}工具`}>
                          <button
                            type="button"
                            className="tool-group-head"
                            aria-expanded={!collapsedGroups.has(group.id)}
                            onClick={() =>
                              setCollapsedGroups((current) => {
                                const next = new Set(current)
                                if (next.has(group.id)) next.delete(group.id)
                                else next.add(group.id)
                                return next
                              })
                            }
                          >
                            <Icon name="chevron" size={10} className="tool-group-chevron" />
                            <span>{group.label}</span>
                            <span className="tool-group-count">{grouped.length}</span>
                          </button>
                          {collapsedGroups.has(group.id)
                            ? null
                            : grouped.map((item) => <ToolRow key={`${item.stageId}:${item.id}`} item={item} />)}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <DockState action={refreshState}>这一回合还没有工具调用。</DockState>
                )}
              </div>
            </div>
            <div>
              <div className="section-label">改动文件</div>
              {tfsDetection ? (
                <DockState
                  action={
                    <button type="button" className="btn small ghost" onClick={() => setTab('tfs')}>
                      打开 TFS
                    </button>
                  }
                >
                  TFVC 项目的挂起更改在 TFS 页签查看、勾选和签入。
                </DockState>
              ) : repoGroups.length ? (
                <div className="changed-tree-groups">
                  {repoGroups.map((group) => (
                    <div className="changed-tree-group" key={group.path}>
                      {repoGroups.length > 1 ? (
                        <div className="changed-tree-repo" title={group.path}>
                          <Icon name="folder" size={11} />
                          <span>{group.name}</span>
                        </div>
                      ) : null}
                      {group.files.length ? (
                        <ChangedFileTree
                          files={group.files}
                          onOpen={(file) => {
                            setTab('git')
                            void openDiff(group.path, file.path)
                          }}
                          actions={fileActions(group, (file) => {
                            setTab('git')
                            void openDiff(group.path, file.path)
                          })}
                        />
                      ) : (
                        <DockState action={refreshState}>没有改动。</DockState>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <DockState action={refreshState}>没有改动。</DockState>
              )}
            </div>
            {activeId ? (
              <details
                className="dock-section"
                onToggle={(event) => setSubagentsOpen(event.currentTarget.open)}
              >
                <summary>子执行</summary>
                {subagentsOpen ? <LazyAgentPanel conversationId={activeId} /> : null}
              </details>
            ) : null}
          </div>
        ) : null}

        {tab === 'files' ? (
          <div className="panel" data-active="true" {...panelA11y}>
            {activeId ? (
              <ExplorerPanel
                conversationId={activeId}
                root={explorerRoot}
                onOpenFileTab={() => setTab('file')}
              />
            ) : (
              <DockState>打开一个会话后查看项目文件。</DockState>
            )}
          </div>
        ) : null}

        {tab === 'file' && activeId && activeFilePath ? (
          <div className="panel explorer-file-panel" data-active="true" {...panelA11y}>
            <ExplorerFilePanel
              conversationId={activeId}
              root={explorerRoot}
              path={activeFilePath}
            />
          </div>
        ) : null}

        {tab === 'tfs' ? (
          <div className="panel tfs-panel" data-active="true" {...panelA11y}>
            {tfsDetection ? (
              <TfsPanel project={tfsDetection.project} />
            ) : (
              <DockState>这个项目不是 TFVC 工作区。</DockState>
            )}
          </div>
        ) : null}

        {tab === 'git' ? (
          <div className={`panel git-panel${diff ? ' git-panel-diff' : gitReview ? ' git-panel-review' : ''}`} data-active="true" {...panelA11y}>
            {diff ? (
              <>
                <div className="diff-head">
                  <span className="diff-file">{diff.path}</span>
                  {diff.key !== 'worktree' ? (
                    <span className="git-diff-scope">{diff.key.startsWith('compare:') ? '分支对比' : '提交'}</span>
                  ) : null}
                  <button
                    type="button"
                    className="icon-btn tiny"
                    onClick={() => {
                      rememberOpenDiff()
                      setDiff(null)
                      setDiffFocus(null)
                    }}
                    aria-label="返回改动列表"
                    title="返回改动列表"
                  >
                    <Icon name="back" size={14} />
                  </button>
                </div>
                {rpc && activeId ? (
                  <DiffView
                    rpc={rpc}
                    conversationId={activeId}
                    path={diff.path}
                    text={diff.text}
                    agentLines={agentWrites.lines}
                    focus={diffFocus}
                    attributionNonce={attributionNonce}
                    diffKey={diff.key}
                    notify={notify}
                  />
                ) : (
                  <pre className="real-diff">{diff.text}</pre>
                )}
                {diff.truncated ? <div className="note">差异过大，只显示前面部分。</div> : null}
              </>
            ) : gitReview ? (
              <GitReviewView
                review={gitReview}
                busy={reviewBusy}
                error={gitError}
                onOpenFile={(base, sha, file, key) => void openCommittedDiff(base, sha, file, key, gitReview.project)}
                onBack={() => {
                  setGitReview(null)
                  setGitError(null)
                }}
              />
            ) : (
              <>
                {/* 顶部只做总览；提交信息与动作放在每个仓库自己的卡片里，避免跨仓库误提交。 */}
                <div className="git-commit-bar git-summary-bar">
                  <div className="git-change-summary">
                    <span>{repoGroups.length} 个仓库</span>
                    <span>{changedFiles.length} 个改动</span>
                    {stagedTotal > 0 ? <span className="staged">{stagedTotal} 已暂存</span> : null}
                    {changeTotals.additions > 0 ? <span className="add">+{changeTotals.additions}</span> : null}
                    {changeTotals.deletions > 0 ? <span className="del">−{changeTotals.deletions}</span> : null}
                  </div>
                  {gitError ? <DockState kind="error">{gitError}</DockState> : null}
                </div>

                <div className="git-view-tabs" role="tablist" aria-label="Git 视图">
                  {GIT_VIEWS.map((view) => (
                    <button
                      key={view.id}
                      type="button"
                      role="tab"
                      aria-selected={gitView === view.id}
                      onClick={() => setGitView(view.id)}
                    >
                      {view.label}
                    </button>
                  ))}
                </div>

                {/* 内层视图各自独立滚动；长改动列表不会把整页拖长。 */}
                <div className="git-view-body">
                  {gitView === 'changes' ? (
                    repoGroups.length ? (
                      <div className="repo-groups">
                        {repoGroups.map((group) => {
                          const message = messageFor(group.path)
                          const stagedCount = stagedFileCount(group.files)
                          const generateBlocker = repoActionBlocker(group, 'generate', { busy: gitBusy || generatingRepo !== null })
                          const commitBlocker = repoActionBlocker(group, 'commit', { message, busy: gitBusy })
                          const pushBlocker = repoActionBlocker(group, 'push', { busy: gitBusy })
                          const fetchBlocker = repoActionBlocker(group, 'fetch', { busy: gitBusy })
                          const pullBlocker = repoActionBlocker(group, 'pull', { busy: gitBusy })
                          const pendingKind = gitPending?.repo === group.path ? gitPending.kind : null
                          const pendingBusy = (kind: string) => pendingKind === kind
                          return (
                            <section className="repo-group" key={group.path} aria-label={`仓库 ${group.name}`}>
                              <header className="repo-group-head">
                                <Icon name="folder" size={11} />
                                <div className="repo-group-title">
                                  <span className="repo-group-name">{group.name}</span>
                                  <span className="repo-group-path mono" title={group.path}>{group.path}</span>
                                </div>
                                <span className="repo-group-branch mono" title={repoBranchLabel(group)}>
                                  {group.detached ? 'detached' : (group.branch ?? '无分支')}
                                </span>
                                {group.ahead || group.behind ? (
                                  <span className="repo-group-sync">
                                    {group.ahead ? `↑${group.ahead}` : ''}
                                    {group.ahead && group.behind ? ' ' : ''}
                                    {group.behind ? `↓${group.behind}` : ''}
                                  </span>
                                ) : null}
                              </header>
                              {(() => {
                                const status = gitStatuses[group.path]
                                const paused = pausedOperation(status)
                                if (!paused || !status) return null
                                const words = pausedOperationText(paused)
                                return (
                                  <div className="repo-operation-banner" role="status">
                                    <div className="repo-operation-main">
                                      <Icon name="alert" size={12} />
                                      <div className="repo-operation-text">
                                        <strong>{words.title}</strong>
                                        <span>
                                          {status.conflicts.length > 0
                                            ? `还有 ${status.conflicts.length} 个文件冲突未解决`
                                            : '冲突已解决，可以继续'}
                                        </span>
                                      </div>
                                      <div className="repo-operation-actions">
                                        <button
                                          type="button"
                                          className="btn small primary"
                                          disabled={gitBusy || status.conflicts.length > 0}
                                          title={status.conflicts.length > 0 ? '先解决全部冲突' : undefined}
                                          aria-busy={pendingBusy('continue') || undefined}
                                          onClick={() => void runGit({ kind: 'continue' }, group.path)}
                                        >
                                          {pendingBusy('continue') ? '处理中…' : words.continueLabel}
                                        </button>
                                        <button
                                          type="button"
                                          className="btn small ghost"
                                          disabled={gitBusy}
                                          aria-busy={pendingBusy('abort') || undefined}
                                          onClick={() => void abortOperation(group.path, words.abortLabel)}
                                        >
                                          {pendingBusy('abort') ? '中止中…' : words.abortLabel}
                                        </button>
                                      </div>
                                    </div>
                                    {status.conflicts.length > 0 ? (
                                      <ul className="repo-conflicts" aria-label="冲突文件">
                                        {status.conflicts.map((file) => (
                                          <li key={file}>
                                            <span className="repo-conflict-path mono" title={file}>{file}</span>
                                            <button
                                              type="button"
                                              className="btn small ghost"
                                              disabled={gitBusy}
                                              title="标记为已解决（git add）"
                                              onClick={() => void runGit({ kind: 'resolve', file }, group.path)}
                                            >
                                              标记已解决
                                            </button>
                                          </li>
                                        ))}
                                      </ul>
                                    ) : null}
                                  </div>
                                )
                              })()}
                              {/* 错误留在出错的那张仓库卡片里：多仓库时不会被另一个仓库的动作覆盖。 */}
                              {repoErrorFor(group.path) ? (
                                <div className="repo-group-error" role="alert">
                                  {repoErrorFor(group.path)}
                                </div>
                              ) : null}
                              {group.hasWorktree ? (
                                <div className="repo-commit-bar">
                                  <AutoGrowTextarea
                                    className="real-input repo-commit-message"
                                    rows={2}
                                    value={message}
                                    onChange={(event) => setMessageFor(group.path, event.target.value)}
                                    placeholder={`提交信息：${group.name}`}
                                    aria-label={`提交信息：${group.name}`}
                                    title="Enter 换行"
                                    disabled={gitBusy}
                                  />
                                  <label className="git-amend">
                                    <input
                                      type="checkbox"
                                      checked={amendFor(group.path)}
                                      onChange={(event) => setAmendByRepo((current) => ({ ...current, [group.path]: event.target.checked }))}
                                    />
                                    修补上一次提交
                                  </label>
                                  <div className="repo-git-actions">
                                    <button
                                      type="button"
                                      className="btn small"
                                      aria-busy={generatingRepo === group.path || undefined}
                                      disabled={Boolean(generateBlocker)}
                                      title={generateBlocker ?? `为「${group.name}」生成提交信息`}
                                      onClick={() => void generateCommitMessage(group.path)}
                                    >
                                      {generatingRepo === group.path ? (
                                        <>
                                          <span className="btn-spinner" aria-hidden="true" />
                                          生成中…
                                        </>
                                      ) : (
                                        '生成信息'
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn small primary"
                                      aria-busy={pendingBusy('commit') || undefined}
                                      disabled={Boolean(commitBlocker)}
                                      title={commitBlocker ?? commitActionTitle(group.name, group.files)}
                                      onClick={() => void commitChanges(group.path)}
                                    >
                                      {pendingBusy('commit') ? (
                                        <>
                                          <span className="btn-spinner" aria-hidden="true" />
                                          提交中…
                                        </>
                                      ) : (
                                        '提交'
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn small"
                                      aria-busy={pendingBusy('push') || undefined}
                                      disabled={Boolean(pushBlocker)}
                                      title={pushBlocker ?? `推送「${group.name}」`}
                                      onClick={() => void runGit({ kind: 'push' }, group.path)}
                                    >
                                      {pendingBusy('push') ? (
                                        <>
                                          <span className="btn-spinner" aria-hidden="true" />
                                          推送中…
                                        </>
                                      ) : (
                                        '推送'
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn small ghost"
                                      aria-busy={pendingBusy('fetch') || undefined}
                                      disabled={Boolean(fetchBlocker)}
                                      title={fetchBlocker ?? `抓取「${group.name}」`}
                                      onClick={() => void runGit({ kind: 'fetch' }, group.path)}
                                    >
                                      {pendingBusy('fetch') ? (
                                        <>
                                          <span className="btn-spinner" aria-hidden="true" />
                                          抓取中…
                                        </>
                                      ) : (
                                        '抓取'
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn small ghost"
                                      aria-busy={pendingBusy('pull') || undefined}
                                      disabled={Boolean(pullBlocker)}
                                      title={pullBlocker ?? `拉取「${group.name}」`}
                                      onClick={() => void runGit({ kind: 'pull' }, group.path)}
                                    >
                                      {pendingBusy('pull') ? (
                                        <>
                                          <span className="btn-spinner" aria-hidden="true" />
                                          拉取中…
                                        </>
                                      ) : (
                                        '拉取'
                                      )}
                                    </button>
                                  </div>
                                  {stagedCount > 0 && stagedCount < group.files.length ? (
                                    <div className="repo-action-note">
                                      提交只包含已暂存的 {stagedCount} 个文件，其余未暂存改动不会一起提交。
                                    </div>
                                  ) : null}
                                  {!group.branch ? <div className="repo-action-note">这个仓库还没有可用分支；抓取仍可用。</div> : null}
                                  {group.branch && !group.upstream ? <div className="repo-action-note">拉取需要先推送建立 upstream。</div> : null}
                                </div>
                              ) : (
                                <div className="repo-action-note">任务还没有 worktree，开始执行后才能提交、推送或抓取。</div>
                              )}
                              {group.files.length ? (
                                <ChangedFileTree
                                  files={group.files}
                                  conflicts={gitStatuses[group.path]?.conflicts}
                                  onOpen={(file) => void openDiff(group.path, file.path)}
                                  actions={fileActions(group, (file) => void openDiff(group.path, file.path))}
                                  onMenu={(target, x, y) => openChangeMenu(group.path, target, x, y)}
                                />
                              ) : (
                                <DockState action={refreshState}>没有改动。</DockState>
                              )}
                            </section>
                          )
                        })}
                      </div>
                    ) : loading ? (
                      <DockState kind="loading">正在读取改动…</DockState>
                    ) : (
                      <DockState action={refreshState}>这个会话没有可读的改动。</DockState>
                    )
                  ) : null}

                  {gitView === 'history' ? (
                    <div className="git-view-stack">
                      {reviewBusy ? <DockState kind="loading">正在读取提交详情…</DockState> : null}
                      {repoGroups.length ? (
                        repoGroups.map((group) => {
                          const entry = repoHistories[group.path]
                          // changes 返回缩写 SHA，历史返回完整 SHA；本轮提交在完整历史里带标记。
                          const roundShas = group.commits.map((commit) => commit.sha)
                          const inRound = (sha: string) => roundShas.some((short) => sha.startsWith(short))
                          return (
                            <section className="repo-history-group" key={group.path} aria-label={`仓库 ${group.name} 的提交历史`}>
                              <header className="repo-history-head">
                                <Icon name="folder" size={11} />
                                <span className="repo-group-name">{group.name}</span>
                                <span className="repo-group-branch mono" title={repoBranchLabel(group)}>
                                  {group.detached ? 'detached' : (group.branch ?? '无分支')}
                                </span>
                              </header>
                              {conversation?.taskId && !group.hasWorktree ? (
                                <DockState>任务还没有 worktree，开始执行后才能查看提交历史。</DockState>
                              ) : entry?.commits.length ? (
                                <div className="real-stack">
                                  {entry.commits.map((commit) => (
                                    <button
                                      type="button"
                                      className="real-file real-file-btn git-history-row"
                                      key={commit.sha}
                                      title={`查看「${group.name}」的提交 ${commit.sha.slice(0, 7)}：${commit.subject}\n${commit.author} · ${new Date(commit.date).toLocaleString()}`}
                                      disabled={reviewBusy}
                                      onClick={() => void openCommit(commit.sha, group.path)}
                                    >
                                      <span className="real-file-meta mono">{commit.sha.slice(0, 7)}</span>
                                      <span className="git-history-subject">{commit.subject}</span>
                                      {inRound(commit.sha) ? <span className="git-history-round">本轮</span> : null}
                                      <time className="repo-history-date" dateTime={commit.date} title={new Date(commit.date).toLocaleString()}>
                                        {new Date(commit.date).toLocaleDateString('zh-CN')}
                                      </time>
                                      <Icon name="chevron" size={12} className="git-history-chevron" />
                                    </button>
                                  ))}
                                  {/* 分页失败时保留已经读到的提交，只把错误补在列表下面。 */}
                                  {entry.error ? <div className="repo-group-error" role="alert">{entry.error}</div> : null}
                                  {entry.next !== null ? (
                                    <button
                                      type="button"
                                      className="btn small ghost"
                                      disabled={historyMore !== null}
                                      onClick={() => void loadMoreHistory(group.path)}
                                    >
                                      {historyMore === group.path ? '读取中…' : '加载更多提交'}
                                    </button>
                                  ) : null}
                                </div>
                              ) : entry?.error ? (
                                <DockState kind="error" action={refreshState}>{entry.error}</DockState>
                              ) : entry ? (
                                <DockState action={refreshState}>这个仓库还没有提交。</DockState>
                              ) : historiesLoading ? (
                                <DockState kind="loading">正在读取提交历史…</DockState>
                              ) : (
                                <DockState action={refreshState}>还没有读到提交历史。</DockState>
                              )}
                            </section>
                          )
                        })
                      ) : loading ? (
                        <DockState kind="loading">正在读取仓库…</DockState>
                      ) : (
                        <DockState action={refreshState}>这个会话没有可读的仓库。</DockState>
                      )}
                    </div>
                  ) : null}

                  {gitView === 'branch' ? (
                    <div className="git-view-stack">
                      {repoGroups.length ? (
                        repoGroups.map((group) => (
                          <div className="real-stat" key={group.path}>
                            <div className="mono real-branch">{repoBranchLabel(group)}</div>
                            <span>{group.path}</span>
                            <div className="note">
                              {group.ahead ? `领先 ${group.ahead} ` : ''}
                              {group.behind ? `落后 ${group.behind} ` : ''}
                              {group.changes !== null ? `${group.changes} 个改动` : ''}
                            </div>
                            {group.branch ? (
                              <div className="plan-actions">
                                <button
                                  type="button"
                                  className="btn small ghost"
                                  disabled={reviewBusy}
                                  title={`对比「${group.name}」的 ${group.branch} 与当前 HEAD`}
                                  onClick={() => void openCompare(group.path, `refs/heads/${group.branch}`)}
                                >
                                  对比
                                </button>
                              </div>
                            ) : null}
                          </div>
                        ))
                      ) : loading ? (
                        <DockState kind="loading">正在读取分支…</DockState>
                      ) : (
                        <DockState action={refreshState}>没有 Git 信息。</DockState>
                      )}
                      {branchOptions?.[0]?.git ? (
                        <div>
                          <div className="section-label">分支</div>
                          <div className="git-branch-row">
                            <select
                              className="real-input"
                              value={branchChoice}
                              onChange={(event) => setBranchChoice(event.target.value)}
                              aria-label="切换分支"
                              disabled={gitBusy}
                            >
                              {branchOptions[0].refs.map((ref) => (
                                <option key={ref} value={ref}>
                                  {ref.replace(/^refs\/(heads|remotes)\//, '')}
                                </option>
                              ))}
                            </select>
                            <button type="button" className="btn" disabled={gitBusy || !branchChoice || branchChoice === `refs/heads/${branchOptions[0].branch}`} onClick={() => void switchBranch()}>
                              切换
                            </button>
                            <button type="button" className="btn" disabled={gitBusy || !branches?.[0]?.branch} onClick={createBranch}>
                              新建
                            </button>
                            <button
                              type="button"
                              className="btn"
                              disabled={reviewBusy || !branchChoice}
                              title="把所选分支与当前 HEAD 对比"
                              onClick={() => {
                                const project = branchOptions[0]?.path
                                if (project) void openCompare(project, branchChoice)
                              }}
                            >
                              对比
                            </button>
                          </div>
                        </div>
                      ) : null}
                      <details
                        className="dock-section"
                        onToggle={(event) => setWorktreesOpen(event.currentTarget.open)}
                      >
                        <summary>工作树</summary>
                        {worktreesOpen ? <LazyWorktreesPanel /> : null}
                      </details>
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        ) : null}

        {tab === 'accept' && delivery === 'check' ? (
          <div className="panel" data-active="true" {...panelA11y}>
            {conversation?.taskId ? (
              <>
                <div className="note">
                  {checkCommands.length ? (
                    <>
                      项目检查命令：
                      {checkCommands.map((command, index) => (
                        <Fragment key={command}>
                          {index > 0 ? ' · ' : ''}
                          <code>{command}</code>
                        </Fragment>
                      ))}
                    </>
                  ) : (
                    '项目还没有配置检查命令；提交验收会直接进入待验收。'
                  )}
                </div>
                {checkRunSupported ? (
                  <>
                    <div className="plan-actions">
                      <button
                        type="button"
                        className="btn"
                        disabled={submitting || checkAction !== null || checkRunDisabledReason !== null}
                        onClick={() => void runCheckOnly()}
                      >
                        {checkAction === 'run' || checkRunning
                          ? '检查中…'
                          : checks?.length
                            ? '重新运行检查'
                            : '运行检查'}
                      </button>
                      {latestFailedCheck ? (
                        <button
                          type="button"
                          className="btn ghost"
                          disabled={submitting || checkAction !== null || handedOffChecks.has(latestFailedCheck.id)}
                          onClick={() => void handoffFailedCheck()}
                          title="把最近一次失败的检查命令和输出发给 Agent，只发送一次"
                        >
                          {handedOffChecks.has(latestFailedCheck.id) ? '失败检查已交给 Agent' : '失败检查发给 Agent'}
                        </button>
                      ) : null}
                    </div>
                    <div className="note">
                      {checkRunDisabledReason ?? '单独运行只记录检查结果，不会提交验收。'}
                    </div>
                  </>
                ) : (
                  <div className="note">当前 core 不支持单独运行检查；提交验收时仍会运行项目检查。</div>
                )}
                {task?.status === 'running' && task.awaitingInput ? (
                  <div className="plan-actions">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={submitting || checkRunning || checkAction !== null}
                      onClick={() => void submitTask()}
                    >
                      {submitting
                        ? checkCommands.length
                          ? '检查中…'
                          : '提交中…'
                        : checkCommands.length
                          ? checks?.length
                            ? '重新运行检查并提交验收'
                            : '运行检查并提交验收'
                          : '提交验收'}
                    </button>
                  </div>
                ) : null}
                {actionError ? <DockState kind="error">{actionError}</DockState> : null}
                {checks && checks.length ? (
                  (() => {
                    const latest = checks[0]
                    if (!latest) return null
                    return (
                      <div className="real-check">
                        <div className="real-check-head">
                          <span className={`status ${latest.status === 'passed' ? 'ok' : latest.status === 'failed' ? 'bad' : 'warn'}`}>
                            {checkLabel[latest.status] ?? latest.status}
                          </span>
                          <span className="mono">{latest.command}</span>
                          <span className="right">
                            {latest.exitCode === null ? '无退出码' : `exit ${latest.exitCode}`} · {Math.round(latest.durationMs / 100) / 10}s
                          </span>
                        </div>
                        <div className={`note${latest.status === 'failed' || latest.status === 'stale' ? ' real-error' : ''}`}>
                          {latest.status === 'passed'
                            ? `检查通过，结果对应当前工作区（HEAD ${latest.head ?? '未记录'} · diff ${latest.diffHash ?? '未记录'}）。`
                            : latest.status === 'failed'
                              ? '检查未通过；任务仍在进行中，失败的命令和输出已发给 Agent。'
                              : latest.status === 'stopped'
                                ? '检查被停止，结果不能作为通过证据。'
                                : `这条检查运行后工作区又发生了变化（HEAD 或工作区 diff 与检查时不同），结果已过期，不能作为本轮证据。检查时 HEAD：${latest.head ?? '未记录'} · diff：${latest.diffHash ?? '未记录'}。`}
                        </div>
                        {latest.baseline ? (
                          <div className={`note${latest.baseline.verdict === 'regressed' ? ' real-error' : ''}`}>
                            {latest.baseline.verdict === 'regressed' ? '比基线退步：' : latest.baseline.verdict === 'improved' ? '比基线改善：' : '与基线相比：'}
                            上次接受 {checkSummaryLabel(latest.baseline.summary)}；本次 {checkSummaryLabel(latest.summary ?? latest.baseline.summary)}（{checkDeltaLabel(latest.baseline.delta)}）
                          </div>
                        ) : null}
                        {latest.output ? <pre className="real-output">{latest.output.slice(0, 3000)}</pre> : null}
                      </div>
                    )
                  })()
                ) : loading ? (
                  <DockState kind="loading">正在读取检查…</DockState>
                ) : (
                  <DockState action={refreshState}>还没有检查结果。</DockState>
                )}
                {checks && checks.length > 1 ? (
                  <details className="check-history">
                    <summary>检查历史 {checks.length}</summary>
                    <ul>
                      {checks.map((check) => (
                        <li key={check.id}>
                          <span className={`status ${check.status === 'passed' ? 'ok' : check.status === 'failed' ? 'bad' : 'warn'}`}>
                            {checkLabel[check.status] ?? check.status}
                          </span>
                          <code>{check.command}</code>
                          <span className="mono">{new Date(check.createdAt).toLocaleString()}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </>
            ) : (
              <DockState>这是自由聊天，没有任务检查项。任务会话的检查运行后会出现在这里。</DockState>
            )}
          </div>
        ) : null}

        {tab === 'accept' && delivery === 'guide' ? (
          <div className="panel dock-composite-panel" data-active="true" {...panelA11y}>
            <LazyReviewGuide
              taskId={conversation?.taskId ?? null}
              files={guideFiles}
              checks={checks}
              loading={loading}
              loadDiff={fetchDiff}
              onOpen={(project, file, focus) => {
                setTab('git')
                void openDiff(project, file, focus)
              }}
            />
          </div>
        ) : null}

        {tab === 'accept' && delivery === 'chain' && rpc && activeId && conversation?.taskId ? (
          <div className="panel dock-composite-panel" data-active="true" {...panelA11y}>
            <LazyTaskChain
              rpc={rpc}
              taskId={conversation.taskId}
              onOpenFile={(project, file) => {
                // 复用交付页现有的 diff 打开路径：先切到文件页，再加载该文件差异。
                setTab('git')
                void openDiff(project, file)
              }}
              onOpenPr={(url) => {
                // 与拉取请求面板一致：优先用内置浏览器，不可用时退回系统浏览器。
                void rpc
                  .call('browser.newTab', { conversationId: activeId, url })
                  .then((tab) => openBrowserTab(tab.id))
                  .catch(() => window.open(url, '_blank'))
              }}
            />
          </div>
        ) : null}

        {tab === 'browser' ? (
          <div className="panel real-browser-panel" data-active="true" {...panelA11y}>
            <LazyBrowserPanel />
          </div>
        ) : null}

        {terminalOpened ? (
          <div
            className="panel real-terminal-panel"
            data-active={tab === 'terminal' || undefined}
            role="tabpanel"
            id={dockPanelDomId('terminal')}
            aria-labelledby={dockTabDomId('terminal')}
            tabIndex={tab === 'terminal' ? 0 : -1}
            hidden={tab !== 'terminal'}
          >
            <LazyTerminalPanel
              cwd={conversation?.workspacePath ?? branches?.[0]?.path ?? ''}
              conversationId={activeId ?? ''}
              visible={tab === 'terminal'}
            />
            {activeId ? (
              <details
                className="dock-section"
                onToggle={(event) => setPortsOpen(event.currentTarget.open)}
              >
                <summary>端口</summary>
                {portsOpen ? <LazyPortsPanel conversationId={activeId} /> : null}
              </details>
            ) : null}
          </div>
        ) : null}

        {tab === 'accept' && delivery === 'pr' && rpc && activeId && conversation?.taskId ? (
          <div className="panel dock-composite-panel" data-active="true" {...panelA11y}>
            <LazyPullRequestsPanel
              rpc={rpc}
              conversationId={activeId}
              taskId={conversation.taskId}
              notify={notify}
            />
          </div>
        ) : null}

        {tab === 'accept' && delivery === 'accept' ? (
          <div className="panel" data-active="true" {...panelA11y}>
            <div className="real-stat-row">
              <div className="real-stat">
                <b>{task ? (taskStatusLabel[task.status] ?? task.status) : '—'}</b>
                <span>任务状态</span>
              </div>
              <div className="real-stat">
                <b>{checks?.length ?? 0}</b>
                <span>检查</span>
              </div>
              <div className="real-stat">
                <b>{commits.length}</b>
                <span>提交</span>
              </div>
            </div>
            <div className="turn-evidence">
              <div>
                <span>HEAD</span>
                <code>{[...new Set((checks ?? []).map((check) => check.head).filter(Boolean))].join(', ') || '未记录'}</code>
              </div>
              <div>
                <span>Diff</span>
                <code>{[...new Set((checks ?? []).map((check) => check.diffHash).filter(Boolean))].join(', ') || '未记录'}</code>
              </div>
              <div>
                <span>检查</span>
                <code>{latestChecks.filter((check) => check.status === 'passed').length} 通过 · {blockingChecks.length} 失败/过期 · {regressedChecks.length} 退步</code>
              </div>
            </div>
            <div className="note">验收是任务级的：Agent 停下后先提交验收，待验收时再接受完成；退回会让 Agent 按原因重做。</div>
            {task?.status === 'review' && blockingChecks.length ? (
              <div className="note real-error">
                本轮还有 {blockingChecks.length} 项检查失败或已过期，不能直接接受；请让 Agent 修复后重新检查。
              </div>
            ) : null}
            {task?.status === 'review' && regressedChecks.length ? (
              <div className="note real-error">
                本轮有 {regressedChecks.length} 项检查比基线退步，不能直接接受；请修复后重新检查。
              </div>
            ) : null}
            {actionError ? <DockState kind="error">{actionError}</DockState> : null}
            <div>
              <div className="section-label">退回原因（可选）</div>
              <input
                className="real-input"
                value={redoReason}
                onChange={(event) => setRedoReason(event.target.value)}
                placeholder="例如：缺少测试，或与需求不符"
              />
            </div>
            <div className="plan-actions">
              <button
                type="button"
                className="btn primary"
                disabled={submitting || (task?.status === 'review' ? !canAccept : !canAct)}
                onClick={() => void (task?.status === 'review' ? acceptTask() : submitTask())}
              >
                {submitting
                  ? task?.status === 'review'
                    ? '处理中…'
                    : checkCommands.length
                      ? '检查中…'
                      : '提交中…'
                  : task?.status === 'review'
                    ? '接受并完成'
                    : task?.status === 'done'
                      ? '已完成'
                      : task?.status === 'abandoned'
                        ? '已放弃'
                        : task?.status === 'running' && !task.awaitingInput
                          ? '等待 Agent'
                          : checkCommands.length
                            ? '运行检查并提交验收'
                            : '提交验收'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={submitting || !task || !['review', 'done', 'abandoned'].includes(task.status)}
                onClick={() => void redoTask()}
              >
                退回重做
              </button>
            </div>
            {task?.status === 'running' && !task.awaitingInput ? <div className="note">Agent 还在执行；本轮结束后才能验收。</div> : null}
            {task?.status === 'running' && task.awaitingInput ? (
              <div className="note">
                Agent 已停下，可以提交验收。
                {checkCommands.length
                  ? ` 提交时会先运行项目检查（${checkCommands.join('、')}）；检查失败会保留任务进行中，并把失败命令和输出发给 Agent。`
                  : ''}
              </div>
            ) : null}
          </div>
        ) : null}
        {/* 未激活页签保留空的面板壳，页签的 aria-controls 始终有目标；
            壳内不挂载内容，因此不会提前下载懒加载分块。 */}
        {tabs
          .filter((each) => each.id !== tab)
          .map((each) => (
            <div
              key={each.id}
              role="tabpanel"
              id={dockPanelDomId(each.id)}
              aria-labelledby={dockTabDomId(each.id)}
              hidden
            />
          ))}
        {fileTabPaths
          .filter((path) => !(tab === 'file' && path === activeFilePath))
          .map((path) => {
            const key = fileTabKey(path)
            return (
              <div
                key={key}
                role="tabpanel"
                id={dockPanelDomId(key)}
                aria-labelledby={dockTabDomId(key)}
                hidden
              />
            )
          })}
      </div>
      {changeMenu
        ? (() => {
            const menu = changeMenu
            const group = repoOf(menu.project)
            const blocker = group ? repoActionBlocker(group, 'stage', { busy: gitBusy }) : '没有找到这个仓库。'
            const discardBlocker = group ? repoActionBlocker(group, 'discard', { busy: gitBusy }) : '没有找到这个仓库。'
            const stageable = menu.files.filter((file) => fileStagingState(file).canStage).map((file) => file.path)
            const unstageable = menu.files.filter((file) => fileStagingState(file).canUnstage).map((file) => file.path)
            const discardable = menu.files.filter(canDiscardFile)
            const suffix = (count: number) => (menu.directory ? ` (${count})` : '')
            const first = menu.files[0]
            // 右栏 .dock 带 backdrop-filter，会成为 fixed 定位的包含块并裁剪溢出；挂到 body 才能按视口坐标显示。
            return createPortal(
              <div className="git-change-menu" role="menu" aria-label={menu.label} style={{ left: menu.x, top: menu.y }}>
                <div className="git-change-menu-title" title={menu.label}>
                  {menu.directory ? '文件夹' : '文件'} · {menu.label}
                </div>
                {!menu.directory && first ? (
                  <button
                    type="button"
                    role="menuitem"
                    autoFocus
                    onClick={() => {
                      setChangeMenu(null)
                      if (group) void openDiff(group.path, first.path)
                    }}
                  >
                    查看 Diff
                  </button>
                ) : null}
                {stageable.length > 0 ? (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={Boolean(blocker)}
                    title={blocker ?? `暂存到「${group?.name ?? menu.project}」`}
                    onClick={() => {
                      setChangeMenu(null)
                      void runGit({ kind: 'stage', files: stageable }, menu.project)
                    }}
                  >
                    暂存{suffix(stageable.length)}
                  </button>
                ) : null}
                {unstageable.length > 0 ? (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={Boolean(blocker)}
                    title={blocker ?? `从「${group?.name ?? menu.project}」取消暂存`}
                    onClick={() => {
                      setChangeMenu(null)
                      void runGit({ kind: 'unstage', files: unstageable }, menu.project)
                    }}
                  >
                    取消暂存{suffix(unstageable.length)}
                  </button>
                ) : null}
                {stageable.length > 0 || unstageable.length > 0 ? (
                  <span className="git-change-menu-separator" role="separator" />
                ) : null}
                {discardable.length > 0 ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="danger"
                    disabled={Boolean(discardBlocker)}
                    title={discardBlocker ?? `丢弃「${menu.label}」未提交的修改`}
                    onClick={() => {
                      setChangeMenu(null)
                      void discardChangedFiles(menu.project, discardable, menu.label)
                    }}
                  >
                    取消更改{suffix(discardable.length)}
                  </button>
                ) : null}
              </div>,
              document.body
            )
          })()
        : null}
    </aside>
  )
}
