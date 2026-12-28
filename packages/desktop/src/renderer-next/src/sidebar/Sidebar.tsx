import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { agentDescriptor, isSnoozed, isWorkingConversation, type Conversation, type ConversationMessageHit, type ConversationSearchHit, type ProjectGroupInfo } from '@antumi/protocol'
import { projects } from '../app/demo'
import { archivedChats, groupConversations, pickProjectFolder, prefetchConversation, sourceAutoFromTask, sourceAutoInfo, useCore, type ProjectGroup } from '../core/core'
import { useShell } from '../app/store'
import { startNewChat } from '../app/start-new-chat'
import { openProjectDialog, projectDialogNote } from '../app/project-dialog'
import { canShowSystemNotifications, showConversationNotification } from '../app/system-notifications'
import { MemoryPanel } from '../app/MemoryPanel'
import { Icon, type IconName } from '../ui/Icon'
import { BrandMark } from '../ui/BrandMark'
import { confirmAction } from '../ui/confirm'
import { promptAction } from '../ui/prompt'
import {
  MAX_PROJECT_NAME,
  PROJECT_COLOR_CHOICES,
  projectDisplayKey,
  projectDisplayName,
  projectFolderName,
  useProjectDisplay
} from '../core/project-display'
import { AgentMark } from '../ui/AgentMark'
import { SourceAutoBadge } from '../ui/SourceAutoBadge'
import {
  clearHandledNeedsHistory,
  formatNeedsTime,
  markNeedsHistoryHandled,
  mergeNeedsHistory,
  readNeedsHistory,
  readNeedsPreferences,
  restoreNeedsHistory,
  saveNeedsHistory,
  saveNeedsPreferences,
  type NeedsPreferences
} from './needs-history'
import {
  buildNeedItems,
  type NeedItem,
  type NeedsCategory
} from './needs-items'
import { groupRootForConversation, groupRootsByMember, isNestedMember } from './project-group'
import './needs.css'
import './sidebar-polish.css'
import './project-group.css'

// 搜索结果高亮：只包住命中的片段，保留原文大小写；needle 已由调用方转成小写。
function Highlight({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>
  const lower = text.toLowerCase()
  const parts: ReactNode[] = []
  let cursor = 0
  let match = lower.indexOf(needle, cursor)
  while (match !== -1) {
    if (match > cursor) parts.push(text.slice(cursor, match))
    parts.push(
      <mark className="search-hit" key={`${match}-${parts.length}`}>
        {text.slice(match, match + needle.length)}
      </mark>
    )
    cursor = match + needle.length
    match = lower.indexOf(needle, cursor)
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}

// 输入框自己持有即时文本，稍后才把查询交给整个侧栏过滤：逐字输入不会重画全部项目与会话行。
const SEARCH_DEBOUNCE_MS = 120

function SidebarSearchBox({
  query,
  onQuery,
  inputRef
}: {
  query: string
  onQuery: (value: string) => void
  inputRef: { current: HTMLInputElement | null }
}) {
  const [value, setValue] = useState(query)
  const committed = useRef(query)
  const timer = useRef<number | null>(null)

  useEffect(() => {
    if (query === committed.current) return
    committed.current = query
    setValue(query)
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }, [query])

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    []
  )

  const commit = (next: string) => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    const changed = committed.current !== next
    committed.current = next
    setValue(next)
    if (changed) onQuery(next)
  }

  const change = (next: string) => {
    setValue(next)
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      timer.current = null
      if (committed.current === next) return
      committed.current = next
      onQuery(next)
    }, SEARCH_DEBOUNCE_MS)
  }

  return (
    <div className={`search${value ? ' has-query' : ''}`}>
      <Icon name="search" size={14} className="search-icon" />
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(event) => change(event.target.value)}
        onBlur={() => {
          if (value !== committed.current) commit(value)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !value) return
          event.preventDefault()
          event.stopPropagation()
          commit('')
        }}
        placeholder="搜索聊天、消息、项目"
        aria-label="搜索"
      />
      {value ? (
        <button
          type="button"
          className="search-clear"
          title="清除搜索"
          aria-label="清除搜索"
          onClick={() => {
            commit('')
            inputRef.current?.focus()
          }}
        >
          <Icon name="plus" size={12} />
        </button>
      ) : (
        <kbd className="search-kbd" title="按 / 聚焦搜索">
          /
        </kbd>
      )}
    </div>
  )
}

// 项目显示名只改界面，不改磁盘文件夹；按项目路径保存，重启后仍生效。
const COLLAPSED_KEY = 'assay.collapsedProjects'
const SIDEBAR_MODE_KEY = 'assay.sidebarMode'
// 已标为已读/忽略的提醒按条目 id 保存；该收件箱跨 workspace 共用，所以不加 workspace 前缀。
const NEEDS_IGNORED_KEY = 'assay.needsIgnored'

const TASK_STATUS_LABEL: Record<string, string> = { pending: '待开始', running: '进行中', review: '待验收', done: '已完成', abandoned: '已放弃' }

const NEEDS_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'wait', label: '等待回答' },
  { id: 'failed', label: '失败' },
  { id: 'done', label: '已完成' }
] as const

type NeedsFilter = (typeof NEEDS_FILTERS)[number]['id']

// 会话生命周期视图：工作中、已结算、已休眠、已归档；四者是互斥的入口。
const LIFECYCLE_VIEWS = [
  { id: 'working', label: '进行中' },
  { id: 'settled', label: '已结算' },
  { id: 'snoozed', label: '已休眠' },
  { id: 'archived', label: '已归档' }
] as const
type LifecycleView = (typeof LIFECYCLE_VIEWS)[number]['id']
const LIFECYCLE_KEY = 'assay.lifecycleView'
// 视图选项（滑杆菜单）里的四种列表；菜单同时承载状态（生命周期）与项目排序。
type SidebarMode = 'projects' | 'recent' | 'tasks' | 'needs'
const SIDEBAR_VIEWS: ReadonlyArray<{ id: SidebarMode; label: string; icon: IconName }> = [
  { id: 'projects', label: '项目', icon: 'folder' },
  { id: 'recent', label: '最近会话', icon: 'clock' },
  { id: 'tasks', label: '任务', icon: 'list' },
  { id: 'needs', label: '需要我', icon: 'alert' }
]
type ProjectSort = 'activity' | 'name'
const PROJECT_SORT_KEY = 'assay.projectSort'
function readProjectSort(): ProjectSort {
  try {
    return localStorage.getItem(PROJECT_SORT_KEY) === 'name' ? 'name' : 'activity'
  } catch {
    return 'activity'
  }
}
const SIDEBAR_SELECTION_KEY = 'assay.sidebarSelection'

export type LifecycleSnapshot = {
  settledAt: number | null
  snoozedUntil: number | null
  pinnedAt: number | null
  archivedAt: number | null
  autoSettleDisabled: boolean
}

export type LifecycleAction = 'settle' | 'unsettle' | 'snooze' | 'wake' | 'pin' | 'archive' | 'unarchive' | 'autoSettle'

// 撤销计划按 RPC 顺序排列：先撤销本次动作，再把结算会清掉的休眠/置顶逐项放回。
// 恢复 pin 放在最后，因为结算类步骤会再次清掉它；固定顺序也让客户端与测试一致。
export type LifecycleUndoStep =
  | { kind: 'settle'; id: string }
  | { kind: 'unsettle'; id: string }
  | { kind: 'wake'; id: string }
  | { kind: 'snooze'; id: string; until: number }
  | { kind: 'pin'; id: string; pinned: boolean }
  | { kind: 'archive'; id: string; archived: boolean }
  | { kind: 'autoSettle'; id: string; disabled: boolean }

export function buildLifecycleUndo(action: LifecycleAction, before: LifecycleSnapshot, id: string): LifecycleUndoStep[] {
  const steps: LifecycleUndoStep[] = []
  switch (action) {
    case 'settle':
      if (before.settledAt != null) return steps
      steps.push({ kind: 'unsettle', id })
      if (before.snoozedUntil != null) steps.push({ kind: 'snooze', id, until: before.snoozedUntil })
      if (before.pinnedAt != null) steps.push({ kind: 'pin', id, pinned: true })
      return steps
    case 'unsettle':
      if (before.settledAt == null) return steps
      steps.push({ kind: 'settle', id })
      if (before.snoozedUntil != null) steps.push({ kind: 'snooze', id, until: before.snoozedUntil })
      if (before.pinnedAt != null) steps.push({ kind: 'pin', id, pinned: true })
      return steps
    case 'snooze':
      steps.push({ kind: 'wake', id })
      if (before.settledAt != null) steps.push({ kind: 'settle', id })
      if (before.snoozedUntil != null) steps.push({ kind: 'snooze', id, until: before.snoozedUntil })
      if (before.pinnedAt != null) steps.push({ kind: 'pin', id, pinned: true })
      return steps
    case 'wake':
      if (before.snoozedUntil != null) steps.push({ kind: 'snooze', id, until: before.snoozedUntil })
      return steps
    case 'pin':
      steps.push({ kind: 'pin', id, pinned: before.pinnedAt != null })
      return steps
    case 'archive':
      if (before.archivedAt == null) steps.push({ kind: 'archive', id, archived: false })
      return steps
    case 'unarchive':
      if (before.archivedAt != null) steps.push({ kind: 'archive', id, archived: true })
      return steps
    case 'autoSettle':
      steps.push({ kind: 'autoSettle', id, disabled: before.autoSettleDisabled })
      return steps
  }
}

function readLifecycleView(): LifecycleView {
  try {
    const saved = localStorage.getItem(LIFECYCLE_KEY)
    return saved === 'settled' || saved === 'snoozed' || saved === 'archived' ? saved : 'working'
  } catch {
    return 'working'
  }
}

function readSidebarSelection(): string | null {
  try {
    return localStorage.getItem(SIDEBAR_SELECTION_KEY)
  } catch {
    return null
  }
}

function saveSidebarSelection(id: string | null): void {
  try {
    if (id) localStorage.setItem(SIDEBAR_SELECTION_KEY, id)
    else localStorage.removeItem(SIDEBAR_SELECTION_KEY)
  } catch {
    // A blocked store only forgets the selection after restart.
  }
}

// 运行中、等待回答或有待处理请求时，结算/休眠会被 core 拒绝；界面先给出同样的禁用理由。
function lifecycleBlocker(conversation: Conversation): string | null {
  if (conversation.archivedAt != null) return '已归档，请先恢复会话'
  if (conversation.starting) return 'Agent 正在启动，请稍后'
  if (conversation.chat?.turn === 'running') return 'Agent 正在工作，结束后再操作'
  if (conversation.chat?.turn === 'awaiting') return '正在等你回答，请先处理'
  if (conversation.chat?.request) return '还有待处理的请求'
  if (conversation.chat?.betweenTurns) return '还有后台任务在运行'
  return null
}

function lifecycleSnapshot(conversation: Conversation): LifecycleSnapshot {
  return {
    settledAt: conversation.settledAt ?? null,
    snoozedUntil: conversation.snoozedUntil ?? null,
    pinnedAt: conversation.pinnedAt ?? null,
    archivedAt: conversation.archivedAt ?? null,
    autoSettleDisabled: conversation.autoSettleDisabled ?? false
  }
}

// 自定义休眠也给出可读的结束时间；超出范围的输入不提交。
function snoozeChoices(): Array<{ label: string; until: number }> {
  const now = Date.now()
  const hour = 60 * 60_000
  const nine = new Date(now)
  nine.setHours(9, 0, 0, 0)
  const today = nine.getTime() > now + hour
  if (!today) nine.setDate(nine.getDate() + 1)
  return [
    { label: '1 小时', until: now + hour },
    { label: '4 小时', until: now + 4 * hour },
    { label: today ? '今天 9 点' : '明天 9 点', until: nine.getTime() },
    { label: '3 天', until: now + 72 * hour }
  ]
}

function readStringSet(key: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [])
  } catch {
    return new Set()
  }
}

function readCollapsed(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [])
  } catch {
    return new Set()
  }
}

// A turn under way, or the process still starting, means deleting stops a live agent.
function isConversationRunning(conversation: Conversation): boolean {
  return Boolean(conversation.starting) || conversation.chat?.turn === 'running' || conversation.chat?.turn === 'awaiting'
}

export function Sidebar() {
  const activeChatId = useShell((state) => state.activeChatId)
  const draft = useShell((state) => state.draft)
  const project = useShell((state) => state.draftProject)
  const openChat = useShell((state) => state.openChat)
  const openDraft = useShell((state) => state.openDraft)
  const notify = useShell((state) => state.notify)
  const setDraftProject = useShell((state) => state.setDraftProject)
  const setBoardOpen = useShell((state) => state.setBoardOpen)
  const sidebarCollapsed = useShell((state) => state.sidebarCollapsed)
  const setSidebarCollapsed = useShell((state) => state.setSidebarCollapsed)
  const [query, setQuery] = useState('')
  // “/”聚焦搜索框时复用同一个 input，避免再建一个受控状态。
  const searchInput = useRef<HTMLInputElement>(null)
  const [hits, setHits] = useState<ConversationSearchHit[]>([])
  const [messageHits, setMessageHits] = useState<ConversationMessageHit[]>([])
  const [searchStatus, setSearchStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [searchNonce, setSearchNonce] = useState(0)
  const [menuId, setMenuId] = useState<string | null>(null)
  const [chatMenuPos, setChatMenuPos] = useState<{ left: number; top: number } | null>(null)
  const [projectMenu, setProjectMenu] = useState<string | null>(null)
  // anchorTop / anchorBottom 记录触发按钮的上下边，用于挂载后判断向下还是向上展开。
  const [projectMenuPos, setProjectMenuPos] = useState<{
    left: number
    top: number
    anchorTop: number
    anchorBottom: number
  } | null>(null)
  const projectMenuRef = useRef<HTMLDivElement>(null)
  const [deletingProject, setDeletingProject] = useState<string | null>(null)
  const projectNames = useProjectDisplay((state) => state.names)
  const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed)
  const [projectSort, setProjectSort] = useState<ProjectSort>(readProjectSort)
  const projectColors = useProjectDisplay((state) => state.colors)
  const pinnedProjects = useProjectDisplay((state) => state.pinned)
  const [mode, setMode] = useState<SidebarMode>(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_MODE_KEY)
      return saved === 'tasks' || saved === 'needs' || saved === 'recent' ? saved : 'projects'
    } catch {
      return 'projects'
    }
  })
  // Each project starts with its five newest chats; the button below loads ten more at a time.
  const [chatLimits, setChatLimits] = useState<Record<string, number>>({})
  // 已归档/已结算/休眠列表也按批展开，避免几百条时一次画出全部行。
  const [lifecycleLimits, setLifecycleLimits] = useState<Record<string, number>>({})
  const [needsOnly, setNeedsOnly] = useState(false)
  const [needFilter, setNeedFilter] = useState<NeedsFilter>('all')
  const [ignoredNeeds, setIgnoredNeeds] = useState<Set<string>>(() => readStringSet(NEEDS_IGNORED_KEY))
  // 收件箱历史与通知偏好都只留在本机，跨 workspace 共用。
  const [needsHistory, setNeedsHistory] = useState(readNeedsHistory)
  const [showNeedsHistory, setShowNeedsHistory] = useState(false)
  const [needsPreferences, setNeedsPreferences] = useState<NeedsPreferences>(readNeedsPreferences)
  // 上一次同步时仍在收件箱的 key；首次同步用 null 表示“尚未建立基线”。
  const previousActiveNeeds = useRef<ReadonlySet<string> | null>(null)
  // 本次会话已经建立过基线的提醒 token，避免为启动前就在收件箱里的提醒补发通知。
  const knownNeedTokens = useRef<ReadonlySet<string>>(new Set())
  const needsBaselineReady = useRef(false)
  const [showArchived, setShowArchived] = useState(false)
  const [lifecycle, setLifecycle] = useState<LifecycleView>(readLifecycleView)
  // 休眠到期后要让“已休眠”里的会话自动回到“进行中”，所以视图按分钟推进。
  const [clock, setClock] = useState(() => Date.now())
  const [snoozeMenuId, setSnoozeMenuId] = useState<string | null>(null)
  const [viewMenuOpen, setViewMenuOpen] = useState(false)
  const [undoPlan, setUndoPlan] = useState<{ message: string; steps: LifecycleUndoStep[] } | null>(null)
  const undoTimer = useRef<number | null>(null)
  const lifecycleReconciled = useRef(false)
  const [picking, setPicking] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  // 多仓库项目：按根路径保存扫描结果；成员行、任务归属和去重都读这一份。
  const [groups, setGroups] = useState<Record<string, ProjectGroupInfo>>({})
  const [groupStatus, setGroupStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [groupError, setGroupError] = useState<string | null>(null)
  // 每次手动刷新加一，触发重新扫描；首次加载不加，走 core 的短缓存。
  const [groupNonce, setGroupNonce] = useState(0)
  const coreStatus = useCore((state) => state.status)
  const coreConversations = useCore((state) => state.conversations)
  const tasks = useCore((state) => state.tasks)
  const rpc = useCore((state) => state.rpc)
  const coreActiveId = useCore((state) => state.activeId)
  const selectCore = useCore((state) => state.select)
  const rememberProject = useCore((state) => state.rememberProject)
  const forgetProject = useCore((state) => state.forgetProject)
  const recentProjects = useCore((state) => state.recentProjects)
  const renameConversation = useCore((state) => state.renameConversation)
  const setPinned = useCore((state) => state.setPinned)
  const setArchived = useCore((state) => state.setArchived)
  const restoreArchived = useCore((state) => state.restoreArchived)
  const unread = useCore((state) => state.unread)
  const deleteConversation = useCore((state) => state.deleteConversation)
  const real = coreStatus === 'connected'
  // 旧版 core 没有这些 RPC；不显示入口，避免点出 method-not-found。
  const lifecycleSupported = real && Boolean(rpc?.features.includes('conversation-lifecycle'))
  // 项目组同样按能力开关：旧 core 不扫描，也不把任务会话收回组根。
  const groupSupported = real && Boolean(rpc?.features.includes('project-groups'))
  // 生命周期互斥：进行中 = 未归档、未结算、当前不在休眠窗口内。已休眠到期后自动回到这里。
  const workingConversations = useMemo(
    () => (real ? coreConversations.filter((conversation) => isWorkingConversation(conversation, clock)) : []),
    [real, coreConversations, clock]
  )
  // Connected: only real projects. Also show remembered folders that have no conversation yet.
  const conversationById = useMemo(
    () => new Map(coreConversations.map((conversation) => [conversation.id, conversation])),
    [coreConversations]
  )
  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks])
  const memberRoots = useMemo(
    () => (groupSupported ? groupRootsByMember(Object.values(groups)) : new Map<string, string>()),
    [groupSupported, groups]
  )
  // 从项目组发起的任务在成员仓库的 worktree 里运行，但列表里属于项目组根，避免同一任务在根和
  // 成员仓库各出现一次。直接在某成员仓库打开的普通聊天保持原样，单仓库项目不受影响。
  const realProjects = useMemo(() => {
    const list = groupConversations(workingConversations, tasks)
    const taskRoots = new Map<string, string>()
    for (const conversation of workingConversations) {
      const root = groupRootForConversation(conversation, tasks, memberRoots)
      if (root) taskRoots.set(conversation.id, root)
    }
    if (taskRoots.size > 0 || memberRoots.size > 0) {
      const byId = new Map(list.map((project) => [project.id, project]))
      const roots = new Set([...taskRoots.values(), ...memberRoots.values()])
      // 组根即使暂时没有会话也保留一行，成员和任务才归得回来。
      for (const root of roots) {
        if (byId.has(root)) continue
        const project: ProjectGroup = { id: root, name: projectFolderName(root), color: 'var(--text-3)', chats: [] }
        list.push(project)
        byId.set(root, project)
      }
      for (const project of list) {
        project.chats = project.chats.filter((chat) => {
          const root = taskRoots.get(chat.id)
          if (!root || root === project.id) return true
          byId.get(root)?.chats.push({ ...chat, projectId: root })
          return false
        })
      }
      // 只为被移动的会话临时出现的项目随之消失；组根保留。
      for (let index = list.length - 1; index >= 0; index--) {
        const project = list[index]!
        if (project.chats.length === 0 && !roots.has(project.id)) list.splice(index, 1)
      }
      for (const project of list) {
        project.chats.sort(
          (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
        )
      }
    }
    for (const path of recentProjects) {
      // 嵌套仓库不是独立项目；组根已经代表它们出现在列表里。
      if (isNestedMember(path, memberRoots)) continue
      if (!list.some((project) => project.id === path)) {
        list.push({
          id: path,
          name: projectFolderName(path),
          color: 'var(--text-3)',
          chats: []
        })
      }
    }
    return list
  }, [workingConversations, tasks, memberRoots, recentProjects])
  const realProjectKey = useMemo(
    () => realProjects.map((project) => project.id).sort().join('\n'),
    [realProjects]
  )
  const source = real ? realProjects : projects
  const shownActiveId = real ? coreActiveId : activeChatId
  // 已归档列表只认 core 的 archivedAt，不再维护本机索引；重连后状态与 core 一致。
  const archived = useMemo(() => archivedChats(coreConversations, tasks), [coreConversations, tasks])
  const settledConversations = useMemo(
    () => (real ? coreConversations.filter((conversation) => conversation.archivedAt == null && conversation.settledAt != null) : []),
    [real, coreConversations]
  )
  const snoozedConversations = useMemo(
    () => (real
      ? coreConversations.filter(
          (conversation) => conversation.archivedAt == null && conversation.settledAt == null && isSnoozed(conversation, clock)
        )
      : []),
    [real, coreConversations, clock]
  )
  // 任务和“需要我”视图没有生命周期分区，回到工作中；演示模式也没有。
  const effectiveLifecycle: LifecycleView =
    lifecycleSupported && (mode === 'projects' || mode === 'recent') ? lifecycle : 'working'
  const lifecycleCounts: Record<LifecycleView, number> = {
    working: workingConversations.length,
    settled: settledConversations.length,
    snoozed: snoozedConversations.length,
    archived: archived.length
  }

  // Message bodies are searched in core, debounced; the local title/project match still applies.
  useEffect(() => {
    const text = query.trim()
    if (!real || !rpc || text.length < 2) {
      setHits([])
      setMessageHits([])
      setSearchStatus('idle')
      return
    }
    let disposed = false
    setSearchStatus('loading')
    const timer = setTimeout(() => {
      if (rpc.features.includes('history-search')) {
        // 新 core：分页扫描有上限，返回每个会话的多条命中，并带可定位的 itemId。
        void rpc
          .call('conversations.searchHistory', { query: text, includeTasks: true })
          .then((result) => {
            if (disposed) return
            setMessageHits(result.hits)
            setHits([])
            setSearchStatus('done')
          })
          .catch(() => {
            if (disposed) return
            setMessageHits([])
            setHits([])
            setSearchStatus('error')
          })
        return
      }
      void rpc
        .call('conversations.search', { query: text, includeTasks: true })
        .then((found) => {
          if (disposed) return
          setHits(found)
          setMessageHits([])
          setSearchStatus('done')
        })
        .catch(() => {
          if (disposed) return
          setHits([])
          setMessageHits([])
          setSearchStatus('error')
        })
    }, 250)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [query, real, rpc, searchNonce])

  // 休眠到期只需分钟级精度；只在实际连接 core 时推进。
  useEffect(() => {
    if (!real) return
    const timer = window.setInterval(() => setClock(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [real])

  // 项目组只在项目集合变化、重连或手动刷新时整批扫描；core 自己缓存结果，列表滚动不重复扫盘。
  useEffect(() => {
    if (!groupSupported || !rpc) return
    const paths = [...new Set(realProjects.map((project) => project.id))]
      .filter((path) => path !== '__recent__')
      .slice(0, 100)
    if (paths.length === 0) return
    let disposed = false
    // 自动扫描放到首屏渲染之后（约 0.9 秒），把启动/重连时的磁盘扫描从首屏关键路径上挪开；
    // 手动刷新（groupNonce 递增）仍立即执行。
    const timer = window.setTimeout(() => {
      if (disposed) return
      setGroupStatus('loading')
      setGroupError(null)
      void rpc
        .call('projectGroups.list', { paths, ...(groupNonce > 0 ? { refresh: true } : {}) })
        .then((list) => {
          if (disposed) return
          setGroups(Object.fromEntries(list.map((group) => [group.root, group])))
          setGroupStatus('idle')
        })
        .catch((error: unknown) => {
          if (disposed) return
          setGroupStatus('error')
          setGroupError(error instanceof Error ? error.message : String(error))
        })
    }, groupNonce > 0 ? 0 : 900)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [groupSupported, rpc, groupNonce, realProjectKey])

  // 重连后 core 可能先选中另一个会话；用本机记录的选择校准一次，已归档/已删除的则交给 core。
  useEffect(() => {
    if (coreStatus !== 'connected') {
      lifecycleReconciled.current = false
      return
    }
    if (lifecycleReconciled.current) return
    lifecycleReconciled.current = true
    const saved = readSidebarSelection()
    if (!saved) return
    const found = coreConversations.find((conversation) => conversation.id === saved)
    if (!found || found.archivedAt != null) {
      saveSidebarSelection(null)
      return
    }
    if (found.id !== coreActiveId) void selectCore(found.id)
  }, [coreStatus, coreActiveId, coreConversations, selectCore])

  // 撤销窗口固定 5 秒；卸载时清掉计时器。
  useEffect(() => () => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current)
  }, [])

  // “/”在非输入状态下聚焦搜索；输入框内按 Esc 由输入框自己清空。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key !== '/') return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      event.preventDefault()
      searchInput.current?.focus()
      searchInput.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The menu closes on a click elsewhere or Escape, including one on another chat's button.
  useEffect(() => {
    if (!menuId && !projectMenu) return
    const closeChatMenu = () => {
      setMenuId(null)
      setChatMenuPos(null)
      setSnoozeMenuId(null)
      setProjectMenu(null)
      setProjectMenuPos(null)
    }
    document.addEventListener('scroll', closeChatMenu, true)
    window.addEventListener('resize', closeChatMenu)
    return () => {
      document.removeEventListener('scroll', closeChatMenu, true)
      window.removeEventListener('resize', closeChatMenu)
    }
  }, [menuId, projectMenu])

  // 项目菜单挂在 body 上，挂载后按实际高度校正：底部空间不足时向上翻转，避免被视口裁掉。
  useLayoutEffect(() => {
    if (!projectMenu || !projectMenuPos) return
    const menu = projectMenuRef.current
    if (!menu) return
    const height = menu.getBoundingClientRect().height
    const belowTop = projectMenuPos.anchorBottom + 4
    const top =
      belowTop + height <= window.innerHeight - 8
        ? belowTop
        : Math.max(8, projectMenuPos.anchorTop - 4 - height)
    if (Math.abs(top - projectMenuPos.top) > 0.5) {
      setProjectMenuPos({ ...projectMenuPos, top })
    }
  }, [projectMenu, projectMenuPos])

  useEffect(() => {
    if (!menuId && !projectMenu && !viewMenuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-chat-menu]') || target?.closest('[data-project-menu]') || target?.closest('[data-view-menu]')) return
      setMenuId(null)
      setProjectMenu(null)
      setSnoozeMenuId(null)
      setViewMenuOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuId(null)
        setProjectMenu(null)
        setSnoozeMenuId(null)
        setViewMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuId, projectMenu, viewMenuOpen])

  // 历史变化后写回本机；写入失败只影响重启后的历史。
  useEffect(() => {
    saveNeedsHistory(needsHistory)
  }, [needsHistory])

  // The sidebar and Ctrl/Cmd+N share one entry: the draft decides project, agent and model.
  const startChat = async (path?: string) => {
    if (!real) return
    await startNewChat(path)
    // 新聊天可能停在草稿页，也可能已经建好会话；只记录实际打开的那一个。
    const shell = useShell.getState()
    saveSidebarSelection(shell.draft ? null : shell.activeChatId)
  }

  const selectConversation = async (id: string) => {
    saveSidebarSelection(id)
    await selectCore(id)
  }

  const changeLifecycle = (view: LifecycleView) => {
    setLifecycle(view)
    setSnoozeMenuId(null)
    try {
      localStorage.setItem(LIFECYCLE_KEY, view)
    } catch {
      // A blocked store only forgets the view after restart.
    }
  }

  // 5 秒撤销窗：只保留最后一次动作；新动作覆盖旧计划。
  const offerUndo = (message: string, steps: LifecycleUndoStep[]) => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current)
    if (!steps.length) {
      setUndoPlan(null)
      undoTimer.current = null
      notify(message)
      return
    }
    setUndoPlan({ message, steps })
    undoTimer.current = window.setTimeout(() => {
      setUndoPlan(null)
      undoTimer.current = null
    }, 5000)
  }

  const runUndoStep = async (step: LifecycleUndoStep): Promise<void> => {
    switch (step.kind) {
      case 'settle':
        if (!rpc) throw new Error('core 未连接')
        await rpc.call('conversations.settle', { id: step.id })
        return
      case 'unsettle':
        if (!rpc) throw new Error('core 未连接')
        await rpc.call('conversations.unsettle', { id: step.id })
        return
      case 'wake':
        if (!rpc) throw new Error('core 未连接')
        await rpc.call('conversations.wake', { id: step.id })
        return
      case 'snooze':
        if (!rpc) throw new Error('core 未连接')
        await rpc.call('conversations.snooze', { id: step.id, until: step.until })
        return
      case 'pin':
        await setPinned(step.id, step.pinned)
        return
      case 'archive':
        await setArchived(step.id, step.archived)
        return
      case 'autoSettle':
        if (!rpc) throw new Error('core 未连接')
        await rpc.call('conversations.setAutoSettle', { id: step.id, disabled: step.disabled })
        return
    }
  }

  const undoLast = async () => {
    const plan = undoPlan
    if (!plan) return
    if (undoTimer.current !== null) {
      window.clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
    setUndoPlan(null)
    try {
      for (const step of plan.steps) await runUndoStep(step)
      notify('已撤销')
    } catch (error) {
      notify(`撤销失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const settleConversation = async (chat: { id: string; title: string }) => {
    setMenuId(null)
    setSnoozeMenuId(null)
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    const blocked = lifecycleBlocker(conversation)
    if (blocked) {
      notify(blocked)
      return
    }
    if (!rpc) {
      notify('core 未连接')
      return
    }
    const before = lifecycleSnapshot(conversation)
    try {
      await rpc.call('conversations.settle', { id: chat.id })
      offerUndo(`已结算「${chat.title}」`, buildLifecycleUndo('settle', before, chat.id))
    } catch (error) {
      notify(`结算失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const unsettleConversation = async (chat: { id: string; title: string }) => {
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    if (!rpc) {
      notify('core 未连接')
      return
    }
    const before = lifecycleSnapshot(conversation)
    try {
      await rpc.call('conversations.unsettle', { id: chat.id })
      offerUndo(`「${chat.title}」已回到进行中`, buildLifecycleUndo('unsettle', before, chat.id))
    } catch (error) {
      notify(`恢复失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const snoozeConversation = async (chat: { id: string; title: string }, until: number) => {
    setMenuId(null)
    setSnoozeMenuId(null)
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    const blocked = lifecycleBlocker(conversation)
    if (blocked) {
      notify(blocked)
      return
    }
    if (until <= Date.now()) {
      notify('请选择将来的时间')
      return
    }
    if (!rpc) {
      notify('core 未连接')
      return
    }
    const before = lifecycleSnapshot(conversation)
    try {
      await rpc.call('conversations.snooze', { id: chat.id, until })
      offerUndo(`已暂停「${chat.title}」`, buildLifecycleUndo('snooze', before, chat.id))
    } catch (error) {
      notify(`暂停失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const wakeConversation = async (chat: { id: string; title: string }) => {
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    if (!rpc) {
      notify('core 未连接')
      return
    }
    const before = lifecycleSnapshot(conversation)
    try {
      await rpc.call('conversations.wake', { id: chat.id })
      offerUndo(`已唤醒「${chat.title}」`, buildLifecycleUndo('wake', before, chat.id))
    } catch (error) {
      notify(`唤醒失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const toggleAutoSettle = async (conversation: Conversation) => {
    if (!rpc) {
      notify('core 未连接')
      return
    }
    const disabled = !(conversation.autoSettleDisabled ?? false)
    const before = lifecycleSnapshot(conversation)
    try {
      await rpc.call('conversations.setAutoSettle', { id: conversation.id, disabled })
      offerUndo(
        `「${conversation.title}」已${disabled ? '关闭' : '开启'}自动归档`,
        buildLifecycleUndo('autoSettle', before, conversation.id)
      )
    } catch (error) {
      notify(`设置失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const customSnooze = async (chat: { id: string; title: string }) => {
    setSnoozeMenuId(null)
    const answer = await promptAction({
      title: '暂停会话',
      description: '到了时间会回到「进行中」。',
      label: '暂停小时数',
      initial: '8',
      maxLength: 4,
      confirmLabel: '暂停'
    })
    if (answer === null) return
    const hours = Number(answer)
    if (!Number.isFinite(hours) || hours <= 0) {
      notify('请输入大于 0 的小时数')
      return
    }
    void snoozeConversation(chat, Date.now() + hours * 60 * 60_000)
  }

  const addProject = async () => {
    if (picking) return
    setPicking(true)
    try {
      const path = await pickProjectFolder()
      // Cancelling is not an error: nothing changes and nothing is said.
      if (!path) return
      const result = await openProjectDialog({ path, allowStartChat: true, allowBranchSelection: true })
      if (!result) return
      rememberProject(result.path)
      if (draft) {
        // 已存在项目的路径大小写/斜杠可能不同，草稿选择要对应最近项目列表里的那一条。
        const key = projectDisplayKey(result.path)
        const known = useCore.getState().recentProjects.find((each) => projectDisplayKey(each) === key)
        setDraftProject(known ?? result.path)
      }
      if (result.startChat) {
        // 与“新聊天”走同一入口：按已就绪/上次使用的 Agent 建会话并复用空会话，不再写死 claude。
        await startNewChat(result.path, { branch: result.branch })
        const shell = useShell.getState()
        saveSidebarSelection(shell.draft ? null : shell.activeChatId)
      }
      notify(`${result.existing ? '已更新项目' : '已添加项目'}：${projectDisplayName(result.path)}${projectDialogNote(result)}`)
    } catch (error) {
      notify(`选择项目或创建会话失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPicking(false)
    }
  }

  const renameChat = async (chat: { id: string; title: string }) => {
    setMenuId(null)
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    const answer = await promptAction({
      title: '重命名聊天',
      label: '聊天名称',
      initial: conversation.title,
      maxLength: 200,
      confirmLabel: '保存'
    })
    if (answer === null) return
    const title = answer.trim()
    if (!title || title === conversation.title) return
    if (title.length > 200) {
      notify('标题不能超过 200 个字符')
      return
    }
    try {
      await renameConversation(chat.id, title)
      notify('已重命名')
    } catch (error) {
      notify(`重命名失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const togglePin = async (chat: { id: string; title: string }) => {
    setMenuId(null)
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    const before = lifecycleSnapshot(conversation)
    try {
      await setPinned(chat.id, conversation.pinnedAt == null)
      offerUndo(
        conversation.pinnedAt == null ? '已置顶' : '已取消置顶',
        buildLifecycleUndo('pin', before, chat.id)
      )
    } catch (error) {
      notify(`置顶失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const archiveChat = async (chat: { id: string; title: string }) => {
    setMenuId(null)
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    if (conversation.taskId) {
      notify('任务会话不能归档，请先删除任务')
      return
    }
    const before = lifecycleSnapshot(conversation)
    try {
      await setArchived(chat.id, true)
      offerUndo(`已归档「${chat.title}」`, buildLifecycleUndo('archive', before, chat.id))
      if (coreActiveId !== chat.id) return
      // 归档的会话仍留在 core 的列表里，挑选下一个时要跳过它和其他已归档会话。
      const remaining = useCore.getState().conversations.filter(
        (conversation) => conversation.id !== chat.id && conversation.archivedAt == null
      )
      const next = remaining[0]
      if (next) {
        openChat(next.id)
        await selectConversation(next.id)
      } else {
        saveSidebarSelection(null)
        openDraft()
      }
    } catch (error) {
      notify(`归档失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const restoreArchivedChat = async (entry: { id: string; title: string }) => {
    const conversation = conversationById.get(entry.id)
    const before = conversation ? lifecycleSnapshot(conversation) : null
    try {
      await restoreArchived(entry.id)
      offerUndo(
        `已恢复「${entry.title}」`,
        before ? buildLifecycleUndo('unarchive', before, entry.id) : []
      )
    } catch (error) {
      notify(`恢复失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 归档后的删除仍然走会话删除：core 负责停进程，本机只需要把记录移除。
  const deleteArchivedChat = async (entry: { id: string; title: string }) => {
    const confirmed = await confirmAction({
      title: `删除已归档的「${entry.title}」？`,
      description: '聊天记录和项目记录会一并删除，删除后无法恢复。',
      confirmLabel: '删除聊天',
      danger: true
    })
    if (!confirmed) return
    try {
      await deleteConversation(entry.id)
      notify(`已删除「${entry.title}」`)
    } catch (error) {
      notify(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const projectName = (project: { id: string; name: string }) =>
    projectNames[projectDisplayKey(project.id)] ?? project.name
  const projectColor = (project: { id: string; color: string }) =>
    projectColors[projectDisplayKey(project.id)] ?? project.color
  const projectNameOf = (path: string) =>
    projectNames[projectDisplayKey(path)] ?? projectFolderName(path)
  const isPinned = (id: string) => pinnedProjects.has(projectDisplayKey(id))

  const toggleProjectPin = (id: string) => {
    setProjectMenu(null)
    const persisted = useProjectDisplay.getState().update(id, { pinned: !isPinned(id) })
    if (!persisted) notify('本机存储不可用，固定状态重启后可能无法保留')
  }

  const chooseProjectColor = (id: string, color: string) => {
    setProjectMenu(null)
    const persisted = useProjectDisplay.getState().update(id, { color })
    if (!persisted) notify('本机存储不可用，颜色重启后可能无法保留')
  }

  const changeMode = (next: SidebarMode) => {
    setMode(next)
    try {
      localStorage.setItem(SIDEBAR_MODE_KEY, next)
    } catch {
      // A blocked store only forgets the view after restart.
    }
  }

  const changeProjectSort = (next: ProjectSort) => {
    setProjectSort(next)
    try {
      localStorage.setItem(PROJECT_SORT_KEY, next)
    } catch {
      // A blocked store only forgets the order after restart.
    }
  }

  const startTask = async (id: string) => {
    if (!rpc) {
      notify('core 未连接')
      return
    }
    try {
      const task = await rpc.call('tasks.start', { id, allowBypass: false })
      if (task.conversationId) {
        openChat(task.conversationId)
        await selectConversation(task.conversationId)
      }
    } catch (error) {
      notify(`启动任务失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const toggleProject = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
      } catch {
        // A blocked store only forgets the fold after restart.
      }
      return next
    })
  }

  const revealProject = (path: string) => {
    const reveal = window.antumi?.revealFile
    if (!reveal) {
      notify('当前环境无法打开文件管理器')
      return
    }
    void reveal([path]).catch((error: unknown) => notify(`打开失败：${error instanceof Error ? error.message : String(error)}`))
  }

  const copyProjectPath = async (path: string) => {
    setProjectMenu(null)
    try {
      await navigator.clipboard.writeText(path)
      notify('已复制项目路径')
    } catch {
      notify(`复制失败，路径：${path}`)
    }
  }

  const renameProject = async (project: { id: string; name: string }) => {
    setProjectMenu(null)
    const current = projectName(project)
    const raw = await promptAction({
      title: '重命名项目',
      description: '只改界面显示名，不改文件夹，也不影响 Git。',
      label: '项目名称',
      initial: current,
      maxLength: MAX_PROJECT_NAME,
      confirmLabel: '保存'
    })
    if (raw === null) return
    const answer = raw.trim()
    if (!answer || answer === current) return
    if (answer.length > MAX_PROJECT_NAME) {
      notify(`项目名不能超过 ${MAX_PROJECT_NAME} 个字符`)
      return
    }
    const persisted = useProjectDisplay.getState().update(project.id, { name: answer })
    notify(`已重命名项目${persisted ? '' : '（本机存储不可用，重启后可能无法保留）'}`)
  }

  // 删除项目会先删掉它下面的聊天；任务 worktree 由 core 保留，不随项目一起丢。
  const removeProject = async (project: { id: string; name: string; chats: { id: string }[] }) => {
    setProjectMenu(null)
    if (deletingProject) return
    const pathOf = (conversation: Conversation) =>
      conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath
    // 项目组的任务会话可能还停在成员 worktree 路径上；它仍属于这个组，删除项目时要一起处理。
    const memberPaths = new Set(groups[project.id]?.repos.map((repo) => repo.path) ?? [])
    const belongsToGroupTask = (conversation: Conversation): boolean => {
      if (!conversation.taskId || memberPaths.size === 0) return false
      const task = tasks.find((each) => each.id === conversation.taskId)
      const repos = task?.repos.filter((repo) => !repo.reference) ?? []
      return repos.length > 1 && repos.every((repo) => memberPaths.has(repo.path))
    }
    const children = coreConversations.filter(
      (conversation) => pathOf(conversation) === project.id || belongsToGroupTask(conversation)
    )
    if (children.length) {
      const running = children.some(isConversationRunning)
      const confirmed = await confirmAction({
        title: `删除项目「${project.name}」？`,
        description: `项目下的 ${children.length} 个聊天/任务会一并删除${running ? '，正在运行的 Agent 会被停止' : ''}。任务 worktree 会保留在磁盘上，但删除后无法恢复。`,
        confirmLabel: '删除项目',
        danger: true
      })
      if (!confirmed) return
    }
    setDeletingProject(project.id)
    try {
      const wasActive = children.some((conversation) => conversation.id === coreActiveId)
      for (const conversation of children) await deleteConversation(conversation.id)
      await forgetProject(project.id)
      if (wasActive) openDraft()
      notify(children.length ? `已删除项目「${project.name}」` : `已从最近项目移除「${project.name}」`)
    } catch (error) {
      notify(`删除项目失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setDeletingProject(null)
    }
  }

  const removeChat = async (chat: { id: string; title: string }) => {
    setMenuId(null)
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    const stopping = isConversationRunning(conversation) ? '正在运行的 Agent 会被停止。' : ''
    const confirmed = await confirmAction({
      title: conversation.taskId
        ? `删除任务「${conversation.title}」？`
        : `删除聊天「${conversation.title}」？`,
      description: conversation.taskId
        ? `任务记录会一并删除，现有 worktree 会保留。${stopping}聊天记录删除后无法恢复。`
        : `聊天记录和项目记录会一并删除。${stopping}删除后无法恢复。`,
      confirmLabel: conversation.taskId ? '删除任务' : '删除聊天',
      danger: true
    })
    if (!confirmed) return

    // 位置按可见（未归档）列表计算，避免已归档会话把索引错位。
    const visible = coreConversations.filter((each) => each.archivedAt == null)
    const index = visible.findIndex((each) => each.id === chat.id)
    try {
      await deleteConversation(chat.id)
      if (coreActiveId !== chat.id) return
      // Keep the user near where the deleted one was; archived chats never become the next active.
      const remaining = useCore.getState().conversations.filter(
        (conversation) => conversation.archivedAt == null
      )
      const next = remaining[index < 0 ? 0 : Math.min(index, remaining.length - 1)] ?? remaining[0]
      if (next) {
        openChat(next.id)
        await selectConversation(next.id)
      } else {
        saveSidebarSelection(null)
        openDraft()
      }
    } catch (error) {
      notify(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const needle = query.trim().toLowerCase()
  const conversationProjectPath = (conversation: Conversation) =>
    conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath
  // 每个会话先展示最新一条命中；点开时用它的 itemId 直接定位到对应回合。
  const { messageByConversation, hitById } = useMemo(() => {
    const byConversation = new Map<string, ConversationMessageHit>()
    for (const hit of messageHits) {
      if (conversationById.get(hit.conversationId)?.archivedAt != null) continue
      if (!byConversation.has(hit.conversationId)) byConversation.set(hit.conversationId, hit)
    }
    // 搜索结果也可能命中已归档会话；它们不在活动列表里，不参与当前列表的命中提示。
    const byId = new Map<string, string>([
      ...hits
        .filter((hit) => conversationById.get(hit.conversationId)?.archivedAt == null)
        .map((hit): [string, string] => [hit.conversationId, hit.snippet]),
      ...[...byConversation].map(([conversationId, hit]): [string, string] => [conversationId, hit.snippet])
    ])
    return { messageByConversation: byConversation, hitById: byId }
  }, [messageHits, hits, conversationById])
  const sorted = useMemo(() => {
    const conversationPath = (conversation: Conversation) =>
      conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath
    const matchesLifecycleQuery = (conversation: Conversation) =>
      !needle ||
      conversation.title.toLowerCase().includes(needle) ||
      projectNameOf(conversationPath(conversation)).toLowerCase().includes(needle) ||
      hitById.has(conversation.id)
    const lifecycleOrder = (a: Conversation, b: Conversation) =>
      Number(b.pinnedAt != null) - Number(a.pinnedAt != null) || b.updatedAt - a.updatedAt
    const visibleSettled = settledConversations.filter(matchesLifecycleQuery).sort(lifecycleOrder)
    const visibleSnoozed = snoozedConversations.filter(matchesLifecycleQuery).sort(lifecycleOrder)
    const visibleArchived = archived.filter(
      (entry) =>
        !needle || entry.title.toLowerCase().includes(needle) || projectNameOf(entry.path).toLowerCase().includes(needle)
    )
    const shown = source
      .map((project) => ({
        ...project,
        chats: (needle
          ? project.chats.filter(
              (chat) =>
                chat.title.toLowerCase().includes(needle) ||
                projectNameOf(project.id).toLowerCase().includes(needle) ||
                hitById.has(chat.id)
            )
          : project.chats
        ).filter((chat) => !needsOnly || chat.state === 'wait')
      }))
      .filter((project) => (!needle && !needsOnly) || project.chats.length > 0)
    const activityOf = (project: (typeof shown)[number]) =>
      project.chats.reduce((latest, chat) => Math.max(latest, chat.updatedAt ?? 0), 0)
    const ordered = [...shown].sort(
      (a, b) =>
        Number(pinnedProjects.has(projectDisplayKey(b.id))) - Number(pinnedProjects.has(projectDisplayKey(a.id))) ||
        (projectSort === 'name'
          ? a.name.localeCompare(b.name)
          : activityOf(b) - activityOf(a) || a.name.localeCompare(b.name))
    )
    const recentChats = ordered
      .flatMap((project) => project.chats)
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    const taskOrder: Record<string, number> = { running: 0, review: 1, pending: 2, done: 3, abandoned: 4 }
    const visibleTasks = [...tasks].sort(
      (a, b) => (taskOrder[a.status] ?? 9) - (taskOrder[b.status] ?? 9) || a.title.localeCompare(b.title)
    )
    return { visibleSettled, visibleSnoozed, visibleArchived, shown, ordered, recentChats, visibleTasks }
  }, [needle, hitById, settledConversations, snoozedConversations, archived, source, needsOnly, pinnedProjects, projectSort, tasks])
  const { visibleSettled, visibleSnoozed, visibleArchived, shown, ordered, recentChats, visibleTasks } = sorted
  // 任务和会话合并成同一个收件箱：等待回答/批准、失败、已完成未读。
  // 任务已经代表过的会话不会再重复成一条会话提醒；已归档会话只在“已归档”区出现。
  const needsItems = useMemo(() => buildNeedItems({
    conversations: coreConversations.filter((conversation) => conversation.archivedAt == null),
    tasks,
    unread,
    projectLabel: (path) => (path ? projectNameOf(path) : '未归属项目')
  }), [coreConversations, tasks, unread])
  const activeNeeds = useMemo(
    () => needsItems.filter((item) => !ignoredNeeds.has(item.key)),
    [needsItems, ignoredNeeds]
  )
  // 旧版本的 history 用 review 表示待验收；筛选“已完成”时一并兼容。
  const matchesNeedsFilter = (category: string) =>
    needFilter === 'all' || category === needFilter || (needFilter === 'done' && category === 'review')
  const visibleNeeds = useMemo(
    () => activeNeeds.filter((item) => matchesNeedsFilter(item.category)),
    [activeNeeds, needFilter]
  )
  const needsCategoryCounts = useMemo(() => {
    const counts: Record<NeedsCategory, number> = { wait: 0, failed: 0, done: 0 }
    for (const item of activeNeeds) counts[item.category] += 1
    return counts
  }, [activeNeeds])
  // 历史区只展示已处理的提醒，并跟随当前筛选。
  const handledNeedsHistory = useMemo(
    () => needsHistory.filter((entry) => entry.handledAt !== null),
    [needsHistory]
  )
  const visibleNeedsHistory = useMemo(
    () => handledNeedsHistory.filter((entry) => matchesNeedsFilter(entry.category)),
    [handledNeedsHistory, needFilter]
  )
  // 条目第一次进入收件箱的时间，用来显示“等了多久”；历史尚未记录时退回更新时间。
  const needsSeenAt = useMemo(() => new Map(needsHistory.map((entry) => [entry.key, entry.seenAt])), [needsHistory])
  const needsNow = Date.now()

  // 收件箱变化时同步历史：新提醒记下进入时间，消失的提醒记为已处理。
  // 用签名做依赖，避免每次渲染都因新数组重跑。
  const needsSignature = useMemo(
    () => needsItems
      .map((item) => `${item.key}\u0000${item.category}\u0000${item.title}\u0000${item.meta}\u0000${item.conversationId ?? ''}`)
      .join('\u0001'),
    [needsItems]
  )
  useEffect(() => {
    if (!real || coreStatus !== 'connected') {
      // 断开时清掉基线，重连后的第一次同步会重新对齐，而不是把旧条目误判为已处理。
      previousActiveNeeds.current = null
      return
    }
    const previous = previousActiveNeeds.current
    const now = Date.now()
    setNeedsHistory((current) => mergeNeedsHistory(current, needsItems, previous, now))
    previousActiveNeeds.current = new Set(needsItems.map((item) => item.key))
  }, [coreStatus, needsSignature, real])

  // 只在窗口不活跃时补发任务进入待验收的系统通知；会话与失败提醒由 AgentNotifications
  // 负责，这里不去重复发送。偏好本身也存 localStorage。
  useEffect(() => {
    // 只在实际连上 core、收件箱数据完整时才建立基线或发通知；启动阶段的空列表
    // 不能当作基线，否则连上后会把已有提醒误当成新提醒补发。
    if (!real || coreStatus !== 'connected') return
    const tokens = new Set(needsItems.map((item) => `${item.key}\u0000${item.category}`))
    const introduced = needsBaselineReady.current
      ? needsItems.filter((item) => !knownNeedTokens.current.has(`${item.key}\u0000${item.category}`))
      : []
    knownNeedTokens.current = tokens
    // 启动时只建立基线：不为启动前已经在收件箱里的提醒补发通知。
    if (!needsBaselineReady.current) {
      needsBaselineReady.current = true
      return
    }
    if (!needsPreferences.systemNotifications) return
    // 只补发任务进入待验收的系统通知；会话的等待/完成通知由 AgentNotifications 负责，
    // 这里不重复发送同一件事。
    const pending = introduced.filter((item) => item.source === 'task' && item.category === 'done')
    if (!pending.length) return
    if (needsPreferences.inactiveOnly && document.hasFocus()) return
    if (!canShowSystemNotifications()) return
    for (const item of pending) {
      showConversationNotification(item.title, item.meta, item.conversationId)
    }
  }, [coreStatus, needsSignature, needsPreferences, real])

  const saveIgnoredNeeds = (next: Set<string>) => {
    setIgnoredNeeds(next)
    try {
      localStorage.setItem(NEEDS_IGNORED_KEY, JSON.stringify([...next]))
    } catch {
      // A blocked store only forgets the dismissal after restart.
    }
  }

  const markNeedRead = (item: NeedItem) => {
    if (ignoredNeeds.has(item.key)) return
    const next = new Set(ignoredNeeds)
    next.add(item.key)
    saveIgnoredNeeds(next)
    const now = Date.now()
    setNeedsHistory((current) => markNeedsHistoryHandled(current, [item], now))
  }

  const markAllNeedsRead = () => {
    if (!activeNeeds.length) return
    const next = new Set(ignoredNeeds)
    for (const item of needsItems) next.add(item.key)
    saveIgnoredNeeds(next)
    const now = Date.now()
    setNeedsHistory((current) => markNeedsHistoryHandled(current, needsItems, now))
    notify('已把需要你的提醒全部标为已读')
  }

  const restoreIgnoredNeeds = () => {
    if (!ignoredNeeds.size) return
    const restored = new Set(ignoredNeeds)
    setIgnoredNeeds(new Set())
    try {
      localStorage.removeItem(NEEDS_IGNORED_KEY)
    } catch {
      // A blocked store only forgets the restoration after restart.
    }
    setNeedsHistory((current) => restoreNeedsHistory(current, restored))
    notify('已恢复忽略的提醒')
  }

  const clearNeedsHistory = () => {
    setNeedsHistory((current) => clearHandledNeedsHistory(current))
    notify('已清空已处理的提醒历史')
  }

  const changeNeedsPreference = (key: keyof NeedsPreferences, value: boolean) => {
    const next = { ...needsPreferences, [key]: value }
    setNeedsPreferences(next)
    saveNeedsPreferences(next)
  }

  const displayProjects =
    mode === 'tasks' || mode === 'needs'
      ? []
      : mode === 'recent'
        ? [{ id: '__recent__', name: '最近会话', color: 'var(--text-3)', chats: recentChats }]
        : ordered
  const projectIds = ordered.map((project) => project.id)
  const allCollapsed = projectIds.length > 0 && projectIds.every((id) => collapsed.has(id))
  const toggleAllProjects = () => {
    const next = allCollapsed ? [] : projectIds
    setCollapsed(new Set(next))
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
    } catch {
      // A blocked store only forgets the fold after restart.
    }
  }
  const projectNeedsCount = source.reduce((count, project) => count + project.chats.filter((chat) => chat.state === 'wait').length, 0)
  // 连接 core 时用收件箱自身计数，已标为已读的条目不再计入；演示模式保留原有项目计数。
  const needsCount = real ? activeNeeds.length : projectNeedsCount
  const activeConversation = coreConversations.find((conversation) => conversation.id === coreActiveId)
  const activeProjectPath = activeConversation
    ? (activeConversation.projectGroupPath ?? activeConversation.projectPaths[0] ?? activeConversation.workspacePath)
    : null
  // 活动会话实际工作的仓库：项目组里高亮对应的成员行，而不是整组都亮。
  const activeRepoPaths = new Set(
    activeConversation ? [activeConversation.workspacePath, ...activeConversation.projectPaths] : []
  )
  const searching = needle.length >= 2 && real

  // 已结算 / 已休眠 / 已归档的扁平列表。动作都直接连 core 的 RPC，列表随 changed 广播刷新。
  const renderLifecycleList = () => {
    if (!real) return null
    if (effectiveLifecycle === 'archived') {
      const limit = needle ? Number.POSITIVE_INFINITY : (lifecycleLimits.archived ?? 20)
      const shownArchived = visibleArchived.slice(0, limit)
      const remaining = visibleArchived.length - shownArchived.length
      return (
        <section className="lifecycle-section" aria-label="已归档会话">
          <div className="lifecycle-list">
            {shownArchived.map((entry) => (
              <div className="lifecycle-row" key={entry.id}>
                <button
                  type="button"
                  className="lifecycle-item"
                  title={entry.path}
                  onClick={() => {
                    openChat(entry.id)
                    void selectConversation(entry.id)
                  }}
                >
                  <span className="lifecycle-text">
                    <span className="lifecycle-title">
                      {entry.autoSource ? <SourceAutoBadge source={entry.autoSource} /> : null}
                      {entry.title}
                    </span>
                    <span className="lifecycle-meta">
                      {projectNameOf(entry.path)} · 归档于 {formatNeedsTime(entry.archivedAt, clock)}
                    </span>
                  </span>
                </button>
                <div className="lifecycle-actions">
                  <button
                    type="button"
                    className="lifecycle-action"
                    title={`恢复「${entry.title}」`}
                    onClick={() => void restoreArchivedChat(entry)}
                  >
                    恢复
                  </button>
                  <button
                    type="button"
                    className="lifecycle-action danger"
                    title={`删除「${entry.title}」`}
                    onClick={() => void deleteArchivedChat(entry)}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
            {remaining > 0 ? (
              <button
                type="button"
                className="load-more-chats"
                onClick={() => setLifecycleLimits((current) => ({ ...current, archived: (current.archived ?? 20) + 20 }))}
              >
                <Icon name="chevron" size={10} />
                加载更早的 {Math.min(20, remaining)} 个已归档会话
              </button>
            ) : null}
          </div>
          {!visibleArchived.length ? (
            <div className="side-empty">{needle ? '没有匹配的已归档会话。' : '还没有已归档的会话。'}</div>
          ) : null}
        </section>
      )
    }

    const conversations = effectiveLifecycle === 'settled' ? visibleSettled : visibleSnoozed
    const limit = needle ? Number.POSITIVE_INFINITY : (lifecycleLimits[effectiveLifecycle] ?? 20)
    const shownConversations = conversations.slice(0, limit)
    const remaining = conversations.length - shownConversations.length
    return (
      <section className="lifecycle-section" aria-label={effectiveLifecycle === 'settled' ? '已结算会话' : '休眠中的会话'}>
        <div className="lifecycle-list">
          {shownConversations.map((conversation) => {
            const blocked = lifecycleBlocker(conversation)
            const archiveBlocker = conversation.taskId ? '任务会话不能归档，请先删除任务' : blocked
            const autoSettleOn = !(conversation.autoSettleDisabled ?? false)
            const autoSource = sourceAutoInfo(conversation, conversation.taskId ? taskById.get(conversation.taskId) : undefined)
            return (
              <div className="lifecycle-row" key={conversation.id}>
                <button
                  type="button"
                  className="lifecycle-item"
                  aria-current={conversation.id === shownActiveId}
                  title={conversation.title}
                  onClick={() => {
                    openChat(conversation.id)
                    void selectConversation(conversation.id)
                  }}
                >
                  <span className="agent-avatar" data-agent={conversation.agent} aria-hidden="true">
                    <AgentMark agent={conversation.agent} size={12} />
                  </span>
                  <span className="lifecycle-text">
                    <span className={`lifecycle-title${unread.includes(conversation.id) ? ' unread' : ''}`}>
                      {conversation.pinnedAt != null ? <Icon name="pin" size={10} className="chat-pin" /> : null}
                      {autoSource ? <SourceAutoBadge source={autoSource} /> : null}
                      <Highlight text={conversation.title} needle={needle} />
                    </span>
                    <span className="lifecycle-meta">
                      {projectNameOf(conversationProjectPath(conversation))}
                      {' · '}
                      {effectiveLifecycle === 'settled'
                        ? `已结算${conversation.settledAt != null ? ` ${formatNeedsTime(conversation.settledAt, clock)}` : ''}`
                        : `休眠到 ${new Date(conversation.snoozedUntil ?? clock).toLocaleString('zh-CN', { hour12: false })}`}
                    </span>
                  </span>
                </button>
                <div className="lifecycle-actions">
                  {effectiveLifecycle === 'settled' ? (
                    <button
                      type="button"
                      className="lifecycle-action"
                      title="回到进行中"
                      onClick={() => void unsettleConversation(conversation)}
                    >
                      回到进行中
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="lifecycle-action"
                      title="立即回到进行中"
                      onClick={() => void wakeConversation(conversation)}
                    >
                      唤醒
                    </button>
                  )}
                  <button
                    type="button"
                    className="lifecycle-action"
                    title={conversation.pinnedAt != null ? '取消置顶' : '置顶'}
                    onClick={() => void togglePin({ id: conversation.id, title: conversation.title })}
                  >
                    {conversation.pinnedAt != null ? '取消置顶' : '置顶'}
                  </button>
                  <button
                    type="button"
                    className="lifecycle-action"
                    title={archiveBlocker ?? '归档'}
                    disabled={Boolean(archiveBlocker)}
                    onClick={() => void archiveChat({ id: conversation.id, title: conversation.title })}
                  >
                    归档
                  </button>
                  <button
                    type="button"
                    className="lifecycle-action"
                    title={autoSettleOn ? '关闭自动归档' : '开启自动归档'}
                    onClick={() => void toggleAutoSettle(conversation)}
                  >
                    自动归档：{autoSettleOn ? '开' : '关'}
                  </button>
                </div>
              </div>
            )
          })}
          {remaining > 0 ? (
            <button
              type="button"
              className="load-more-chats"
              onClick={() =>
                setLifecycleLimits((current) => ({
                  ...current,
                  [effectiveLifecycle]: (current[effectiveLifecycle] ?? 20) + 20
                }))
              }
            >
              <Icon name="chevron" size={10} />
              加载更早的 {Math.min(20, remaining)} 个会话
            </button>
          ) : null}
        </div>
        {!conversations.length ? (
          <div className="side-empty">
            {needle
              ? '没有匹配的会话。'
              : effectiveLifecycle === 'settled'
                ? '还没有已结算的会话。'
                : '还没有休眠中的会话。'}
          </div>
        ) : null}
      </section>
    )
  }

  return (
    <aside className="sidebar" id="app-sidebar" aria-label="项目与聊天">
      <div className="side-brand">
        <div className="mark" title="Assay">
          <BrandMark size={26} />
        </div>
        <span className="brand-name">Assay</span>
        <button
          type="button"
          className="sidebar-collapse-toggle"
          title={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
          aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
          aria-pressed={sidebarCollapsed}
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
        >
          <Icon name="sidebar" size={15} />
        </button>
      </div>

      <div className="side-actions">
        <button type="button" className="new-chat" title="新聊天" onClick={() => void startChat()}>
          <Icon name="plus" size={16} />
          新聊天 <kbd>Ctrl N</kbd>
        </button>
        <SidebarSearchBox query={query} onQuery={setQuery} inputRef={searchInput} />
        {searching ? (
          <div
            className={`search-note${searchStatus === 'loading' ? ' loading' : ''}${searchStatus === 'error' ? ' error' : ''}`}
            role="status"
            aria-live="polite"
          >
            {searchStatus === 'loading' ? (
              <>
                <span className="search-spinner" aria-hidden="true" />
                正在搜索消息…
              </>
            ) : null}
            {searchStatus === 'error' ? (
              <>
                消息搜索失败
                <button type="button" onClick={() => setSearchNonce((value) => value + 1)}>
                  重试
                </button>
              </>
            ) : null}
            {searchStatus === 'done' && shown.length === 0 ? '没有匹配的聊天或消息' : null}
            {searchStatus === 'done' && shown.length > 0 && (messageHits.length > 0 || hits.length > 0)
              ? `${messageHits.length || hits.length} 条消息命中`
              : null}
          </div>
        ) : null}
      </div>

      <div className="side-scroll">
        <div className="projects-head">
          <span className="section-label">
            {mode === 'needs'
              ? '需要我'
              : mode === 'tasks'
                ? '任务'
                : effectiveLifecycle === 'working'
                  ? mode === 'recent'
                    ? '最近会话'
                    : '项目'
                  : LIFECYCLE_VIEWS.find((view) => view.id === effectiveLifecycle)?.label}
            {mode === 'needs' && activeNeeds.length ? <span className="needs-total">{activeNeeds.length}</span> : null}
            {(mode === 'projects' || mode === 'recent') && effectiveLifecycle !== 'working'
              ? <span className="lifecycle-total">{lifecycleCounts[effectiveLifecycle]}</span>
              : null}
          </span>
          <div className="project-tools">
            {mode === 'tasks' ? (
              <button type="button" className="needs-filter" onClick={() => setBoardOpen(true)}>
                看板
              </button>
            ) : null}
            {(mode === 'projects' || mode === 'recent') && effectiveLifecycle === 'working' ? (
              <>
                {mode !== 'recent' ? (
                  <button
                    type="button"
                    className={`icon-btn tiny collapse-all${allCollapsed ? ' all-collapsed' : ''}`}
                    title={allCollapsed ? '展开全部项目' : '折叠全部项目'}
                    aria-label={allCollapsed ? '展开全部项目' : '折叠全部项目'}
                    onClick={toggleAllProjects}
                    disabled={projectIds.length === 0}
                  >
                    <Icon name="fold" size={17} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-btn tiny add-project"
                  title="添加项目"
                  aria-label="添加项目"
                  onClick={() => void addProject()}
                  disabled={picking}
                >
                  <Icon name="folderPlus" size={18} />
                </button>
              </>
            ) : null}
            <div className="view-menu-wrap" data-view-menu>
              <button
                type="button"
                className="icon-btn tiny view-options"
                title="视图选项"
                aria-label="视图选项"
                aria-haspopup="menu"
                aria-expanded={viewMenuOpen}
                onClick={() => {
                  setProjectMenu(null)
                  setMenuId(null)
                  setSnoozeMenuId(null)
                  setViewMenuOpen((open) => !open)
                }}
              >
                <Icon name="sliders" size={17} />
              </button>
              {viewMenuOpen ? (
                <div className="chat-menu view-menu" role="menu" aria-label="视图选项">
                  <div className="view-menu-label">视图</div>
                  {SIDEBAR_VIEWS.map((view) => {
                    const selected = mode === view.id
                    return (
                      <button
                        key={view.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        className={`view-menu-item${selected ? ' selected' : ''}`}
                        onClick={() => {
                          changeMode(view.id)
                          setViewMenuOpen(false)
                        }}
                      >
                        <Icon name={view.icon} size={15} />
                        <span className="view-menu-text">{view.label}</span>
                        {view.id === 'needs' && needsCount > 0 ? <span className="view-menu-count">{needsCount}</span> : null}
                        {selected ? <Icon name="check" size={14} className="view-menu-check" /> : <span className="view-menu-check" aria-hidden="true" />}
                      </button>
                    )
                  })}
                  {lifecycleSupported && (mode === 'projects' || mode === 'recent') ? (
                    <>
                      <div className="view-menu-divider" role="separator" />
                      <div className="view-menu-label">状态</div>
                      {LIFECYCLE_VIEWS.map((view) => {
                        const selected = effectiveLifecycle === view.id
                        return (
                          <button
                            key={view.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            className={`view-menu-item${selected ? ' selected' : ''}`}
                            onClick={() => {
                              changeLifecycle(view.id)
                              setViewMenuOpen(false)
                            }}
                          >
                            <span className="view-menu-dot" data-lifecycle={view.id} aria-hidden="true" />
                            <span className="view-menu-text">{view.label}</span>
                            {lifecycleCounts[view.id] > 0 ? <span className="view-menu-count">{lifecycleCounts[view.id]}</span> : null}
                            {selected ? <Icon name="check" size={14} className="view-menu-check" /> : <span className="view-menu-check" aria-hidden="true" />}
                          </button>
                        )
                      })}
                    </>
                  ) : null}
                  {mode === 'projects' && effectiveLifecycle === 'working' ? (
                    <>
                      <div className="view-menu-divider" role="separator" />
                      <div className="view-menu-label">项目排序</div>
                      {([{ id: 'activity', label: '最近活动', icon: 'clock' }, { id: 'name', label: '名称', icon: 'list' }] as const).map((option) => {
                        const selected = projectSort === option.id
                        return (
                          <button
                            key={option.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            className={`view-menu-item${selected ? ' selected' : ''}`}
                            onClick={() => {
                              changeProjectSort(option.id)
                              setViewMenuOpen(false)
                            }}
                          >
                            <Icon name={option.icon} size={15} />
                            <span className="view-menu-text">{option.label}</span>
                            {selected ? <Icon name="check" size={14} className="view-menu-check" /> : <span className="view-menu-check" aria-hidden="true" />}
                          </button>
                        )
                      })}
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* 扫描失败只提示一次，不随每个项目重复；成员行保留上一次成功的结果。 */}
        {groupSupported && groupStatus === 'error' && groupError ? (
          <div className="project-scan-error" role="status">
            仓库扫描失败：{groupError}
          </div>
        ) : null}

        {mode === 'needs' ? (
          <>
            <div className="needs-toolbar">
              <div className="needs-filters" role="group" aria-label="需要我筛选">
                {NEEDS_FILTERS.map((filter) => {
                  const count =
                    filter.id === 'all'
                      ? activeNeeds.length
                      : needsCategoryCounts[filter.id]
                  return (
                    <button
                      key={filter.id}
                      type="button"
                      className={`needs-filter${needFilter === filter.id ? ' active' : ''}`}
                      aria-pressed={needFilter === filter.id}
                      onClick={() => setNeedFilter(filter.id)}
                    >
                      {filter.label}
                      {count > 0 ? <span className="needs-filter-count">{count}</span> : null}
                    </button>
                  )
                })}
              </div>
              <div className="needs-actions">
                <button
                  type="button"
                  className="needs-action accent"
                  title="把当前所有需要你的提醒标为已读"
                  onClick={markAllNeedsRead}
                  disabled={!activeNeeds.length}
                >
                  全部已读
                </button>
                <button
                  type="button"
                  className="needs-action"
                  title="恢复所有被忽略的提醒"
                  onClick={restoreIgnoredNeeds}
                  disabled={!ignoredNeeds.size}
                >
                  恢复忽略{ignoredNeeds.size ? ` ${ignoredNeeds.size}` : ''}
                </button>
              </div>
            </div>
            <div className="task-list">
              {visibleNeeds.map((item) => (
                <div className={`task-row needs-row needs-${item.category}`} key={item.key}>
                  <span
                    className={`state-dot ${item.dot}`}
                    role="img"
                    aria-label={`状态：${item.label}`}
                    title={item.label}
                  />
                  <button
                    type="button"
                    className="task-item needs-item"
                    title={`${item.title}${item.request ? ` · ${item.request}` : ''}`}
                    aria-label={`${item.action}：${item.title}`}
                    onClick={() => {
                      openChat(item.conversationId)
                      if (real) void selectConversation(item.conversationId)
                    }}
                  >
                    <span className="task-title">{item.title}</span>
                    <span className="task-meta needs-meta">
                      <span className={`needs-kind needs-kind-${item.category}`}>
                        {item.label}
                      </span>
                      <span className="needs-project" title={item.project}>
                        {item.project}
                      </span>
                      <time
                        className="needs-age"
                        dateTime={new Date(needsSeenAt.get(item.key) ?? item.at).toISOString()}
                      >
                        {formatNeedsTime(needsSeenAt.get(item.key) ?? item.at, needsNow)}
                      </time>
                    </span>
                    {item.request ? (
                      <span className="needs-request" title={item.request}>
                        {item.request}
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    className="needs-read"
                    title="标为已读（相当于忽略这条提醒）"
                    aria-label={`标为已读：${item.title}`}
                    onClick={() => markNeedRead(item)}
                  >
                    已读
                  </button>
                </div>
              ))}
              {!visibleNeeds.length ? (
                <div className="needs-empty" role="status">
                  <span className="needs-empty-mark" aria-hidden="true">
                    <Icon name="check" size={14} />
                  </span>
                  <span className="needs-empty-title">
                    {!needsItems.length
                      ? '现在没有需要你的事'
                      : !activeNeeds.length
                        ? '都处理完了'
                        : '这个分类下没有提醒'}
                  </span>
                  <span className="needs-empty-hint">
                    {!needsItems.length
                      ? 'Agent 等待回答、失败或完成未读时会出现在这里。'
                      : !activeNeeds.length
                        ? '需要你的提醒都已标为已读，可以恢复忽略找回。'
                        : '切回“全部”看看其他提醒。'}
                  </span>
                  {needFilter !== 'all' && activeNeeds.length ? (
                    <button type="button" className="needs-empty-action" onClick={() => setNeedFilter('all')}>
                      查看全部 {activeNeeds.length}
                    </button>
                  ) : null}
                  {!activeNeeds.length && ignoredNeeds.size ? (
                    <button type="button" className="needs-empty-action" onClick={restoreIgnoredNeeds}>
                      恢复忽略的 {ignoredNeeds.size} 条
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            {handledNeedsHistory.length ? (
              <div className="needs-history">
                <div className="needs-history-head">
                  <button
                    type="button"
                    className="archive-toggle"
                    aria-expanded={showNeedsHistory}
                    onClick={() => setShowNeedsHistory((value) => !value)}
                  >
                    <Icon name="chevron" size={10} className="needs-history-chevron" />
                    历史 <span>{handledNeedsHistory.length}</span>
                  </button>
                  {showNeedsHistory ? (
                    <button
                      type="button"
                      className="needs-filter"
                      title="清空已处理的提醒历史"
                      onClick={clearNeedsHistory}
                    >
                      清空
                    </button>
                  ) : null}
                </div>
                {showNeedsHistory ? (
                  <div className="task-list needs-history-list">
                    {visibleNeedsHistory.map((entry) => (
                      <div className="task-row needs-history-row" key={entry.key}>
                        <span className={`state-dot ${entry.outcome === 'resolved' ? 'ok' : ''}`} />
                        <button
                          type="button"
                          className="task-item"
                          title={entry.title}
                          onClick={() => {
                            if (!entry.conversationId) return
                            openChat(entry.conversationId)
                            if (real) void selectConversation(entry.conversationId)
                          }}
                        >
                          <span className="task-title">{entry.title}</span>
                          <span className="task-meta">
                            {entry.meta} · {entry.outcome === 'resolved' ? '已处理' : '已读'} · 进入{' '}
                            {formatNeedsTime(entry.seenAt, needsNow)}
                          </span>
                        </button>
                      </div>
                    ))}
                    {!visibleNeedsHistory.length ? (
                      <div className="side-empty">
                        {needFilter === 'all' ? '还没有已处理的提醒。' : '这个筛选下没有已处理的提醒。'}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="needs-prefs">
              <span className="section-label">通知偏好</span>
              <label>
                <input
                  type="checkbox"
                  checked={needsPreferences.systemNotifications}
                  onChange={(event) => changeNeedsPreference('systemNotifications', event.target.checked)}
                />
                待验收任务发系统通知
              </label>
              <label style={needsPreferences.systemNotifications ? undefined : { opacity: 0.45, cursor: 'default' }}>
                <input
                  type="checkbox"
                  checked={needsPreferences.inactiveOnly}
                  disabled={!needsPreferences.systemNotifications}
                  onChange={(event) => changeNeedsPreference('inactiveOnly', event.target.checked)}
                />
                仅在窗口不活跃时提示
              </label>
              <span className="hint">会话与失败提醒沿用现有 Agent 通知；这里只补充任务进入待验收时的系统通知。</span>
            </div>
          </>
        ) : null}

        {mode === 'tasks' ? (
          <div className="task-list">
            {visibleTasks.map((task) => {
              const autoSource = sourceAutoFromTask(task)
              return <div className="task-row" key={task.id}>
                <span
                  className={`state-dot ${task.status === 'running' ? 'run' : task.status === 'review' ? 'warn' : task.status === 'done' ? 'ok' : ''}`}
                  role="img"
                  aria-label={`状态：${TASK_STATUS_LABEL[task.status] ?? task.status}`}
                  title={TASK_STATUS_LABEL[task.status] ?? task.status}
                />
                <button
                  type="button"
                  className="task-item"
                  onClick={() => {
                    if (task.conversationId) {
                      openChat(task.conversationId)
                      if (real) void selectConversation(task.conversationId)
                    } else if (task.status === 'pending') {
                      void startTask(task.id)
                    }
                  }}
                  title={task.title}
                >
                  <span className="task-title">
                    {autoSource ? <SourceAutoBadge source={autoSource} /> : null}
                    {task.title}
                  </span>
                  <span className="task-meta">
                    {task.repos[0] ? projectNameOf(task.repos[0].path) : ''}
                    {task.agent
                      ? `${task.repos[0] ? ' · ' : ''}${agentDescriptor(task.agent).label}`
                      : ''}
                  </span>
                </button>
              </div>
            })}
            {!visibleTasks.length ? <div className="side-empty">还没有任务。在项目菜单里新建任务。</div> : null}
          </div>
        ) : null}

        {effectiveLifecycle === 'working' ? displayProjects.map((project) => {
          const isRecent = project.id === '__recent__'
          const info = isRecent ? undefined : groups[project.id]
          const folded = !isRecent && collapsed.has(project.id) && !needle && !needsOnly
          const filtering = Boolean(needle) || needsOnly
          const limit = filtering ? Number.POSITIVE_INFINITY : (chatLimits[project.id] ?? 5)
          const activeIndex = project.chats.findIndex((chat) => chat.id === shownActiveId)
          const visibleChats = project.chats.slice(0, Math.max(limit, activeIndex + 1))
          const remaining = project.chats.length - visibleChats.length
          return (
          <section key={project.id} className="project">
            {isRecent ? null : (
            <div
              className={`project-row${activeProjectPath === project.id ? ' current' : ''}${folded ? ' folded' : ''}${isPinned(project.id) ? ' pinned' : ''}${projectMenu === project.id ? ' menu-open' : ''}`}
            >
              <button
                type="button"
                className="p-collapse"
                aria-expanded={!folded}
                aria-label={folded ? `展开 ${projectName(project)}` : `折叠 ${projectName(project)}`}
                title={folded ? '展开会话' : '折叠会话'}
                onClick={() => toggleProject(project.id)}
              >
                <Icon name="folder" size={16} className="p-ico" style={{ color: projectColor(project) }} />
                <Icon name="chevron" size={12} className="p-chevron" />
              </button>
              <span className="p-name" title={`${projectName(project)} · ${project.id}`}>
                {isPinned(project.id) ? <Icon name="pin" size={10} className="p-pin" /> : null}
                {/* 优先在下划线后换行，搜索时保留连续文本，支持跨分隔符匹配。 */}
                {needle ? (
                  <Highlight text={projectName(project)} needle={needle} />
                ) : (
                  projectName(project).split(/(?<=_)/).map((part, index) => (
                    <span key={index}>
                      {index > 0 && <wbr />}
                      {part}
                    </span>
                  ))
                )}
              </span>
              <span className="project-counts">
                <span className="p-count" title={`${project.chats.length} 个会话`}>
                  {project.chats.length}
                </span>
                {info?.group ? (
                  <span className="p-group-count" title={`项目组：包含 ${info.repos.length} 个 Git 仓库`}>
                    <Icon name="branch" size={9} />
                    {info.repos.length}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                className="p-add"
                title="在此项目新建聊天"
                aria-label={`在${projectName(project)}新建聊天`}
                onClick={() => void startChat(project.id)}
              >
                <Icon name="plus" size={15} />
              </button>
              {real ? (
                <div className="project-menu-wrap" data-project-menu>
                  <button
                    type="button"
                    className="project-more"
                    title="项目操作"
                    aria-label={`项目操作：${projectName(project)}`}
                    aria-haspopup="menu"
                    aria-expanded={projectMenu === project.id}
                    onClick={(event) => {
                      if (projectMenu === project.id) {
                        setProjectMenu(null)
                        setProjectMenuPos(null)
                        return
                      }
                      const rect = event.currentTarget.getBoundingClientRect()
                      // 先按菜单最大高度估算，挂载后再按实际高度修正。
                      const estimatedHeight = 290
                      const openUp = rect.bottom + 4 + estimatedHeight > window.innerHeight - 8
                      setProjectMenu(project.id)
                      setProjectMenuPos({
                        left: Math.max(8, Math.min(rect.right - 176, window.innerWidth - 184)),
                        top: openUp ? Math.max(8, rect.top - 4 - estimatedHeight) : rect.bottom + 4,
                        anchorTop: rect.top,
                        anchorBottom: rect.bottom
                      })
                    }}
                  >
                    <Icon name="dots" size={15} />
                  </button>
                  {projectMenu === project.id && projectMenuPos
                    ? createPortal(
                    <div
                      ref={projectMenuRef}
                      className="chat-menu project-menu chat-menu-portal"
                      role="menu"
                      data-project-menu
                      style={projectMenuPos}
                    >
                      <button type="button" role="menuitem" onClick={() => revealProject(project.id)}>
                        在文件管理器中打开
                      </button>
                      <button type="button" role="menuitem" onClick={() => void copyProjectPath(project.id)}>
                        复制项目路径
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProjectMenu(null)
                          setDraftProject(project.id)
                          openDraft('task')
                        }}
                      >
                        新建任务
                      </button>
                      {info?.group ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setProjectMenu(null)
                            setGroupNonce((value) => value + 1)
                          }}
                        >
                          重新扫描仓库成员
                        </button>
                      ) : null}
                      <button type="button" role="menuitem" onClick={() => toggleProjectPin(project.id)}>
                        {isPinned(project.id) ? '取消固定项目' : '固定项目'}
                      </button>
                      <div className="project-colors" role="group" aria-label="项目颜色">
                        {PROJECT_COLOR_CHOICES.map((color) => (
                          <button
                            key={color}
                            type="button"
                            className={`project-color${projectColor(project) === color ? ' selected' : ''}`}
                            style={{ background: color }}
                            aria-label={`使用颜色 ${color}`}
                            aria-pressed={projectColor(project) === color}
                            onClick={() => chooseProjectColor(project.id, color)}
                          />
                        ))}
                      </div>
                      <button type="button" role="menuitem" onClick={() => void renameProject(project)}>
                        重命名项目
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="danger"
                        disabled={deletingProject === project.id}
                        onClick={() => void removeProject(project)}
                      >
                        {deletingProject === project.id
                          ? '正在删除…'
                          : project.chats.length
                            ? `删除项目及 ${project.chats.length} 个聊天…`
                            : '从最近项目移除'}
                      </button>
                    </div>,
                    document.body
                    )
                    : null}
                </div>
              ) : null}
            </div>
            )}
            {!isRecent && info?.group ? (
              <div className="project-repos" aria-label={`${projectName(project)} 的仓库成员`}>
                <div className="project-repos-head">
                  <span className="section-label">仓库成员</span>
                  <span className="project-repos-meta">
                    {info.repos.length}{info.truncated ? '+' : ''} 个仓库
                  </span>
                  <button
                    type="button"
                    className="icon-btn tiny project-repos-refresh"
                    title="重新扫描仓库成员"
                    aria-label="重新扫描仓库成员"
                    disabled={groupStatus === 'loading'}
                    onClick={() => setGroupNonce((value) => value + 1)}
                  >
                    <Icon name="refresh" size={11} />
                  </button>
                </div>
                {info.repos.map((repo) => (
                  <div
                    className={`project-repo${activeRepoPaths.has(repo.path) ? ' current' : ''}`}
                    key={repo.path}
                    title={repo.path}
                  >
                    <Icon name="branch" size={11} className="project-repo-ico" />
                    <span className="project-repo-name">{repo.name}</span>
                    <span className="project-repo-relative mono">{repo.relative}</span>
                    <span
                      className="project-repo-branch mono"
                      title={repo.detached ? 'detached HEAD' : (repo.branch ?? '没有分支')}
                    >
                      {repo.detached ? 'detached' : (repo.branch ?? '无分支')}
                    </span>
                    {repo.ahead || repo.behind ? (
                      <span className="project-repo-sync" title="相对 upstream">
                        {repo.ahead ? `↑${repo.ahead}` : ''}
                        {repo.ahead && repo.behind ? ' ' : ''}
                        {repo.behind ? `↓${repo.behind}` : ''}
                      </span>
                    ) : null}
                    {repo.changes > 0 ? (
                      <span className="project-repo-dirty" title={`${repo.changes} 个未提交改动`}>
                        {repo.changes}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="icon-btn tiny project-repo-open"
                      title="在文件管理器中打开仓库"
                      aria-label={`在文件管理器中打开 ${repo.name}`}
                      onClick={() => revealProject(repo.path)}
                    >
                      <Icon name="folder" size={11} />
                    </button>
                  </div>
                ))}
                {info.truncated ? (
                  <div className="project-repos-note">
                    只扫描到前 {info.repos.length} 个仓库，可缩小项目范围或调高扫描深度。
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className={`chat-collapse${folded ? ' folded' : ''}`} inert={folded}>
              <div className="chat-collapse-inner">
                <div className={isRecent ? 'chat-list recent' : 'chat-list'}>
                  {visibleChats.map((chat) => {
                    const menuConversation = conversationById.get(chat.id)
                    const lifecycleBlocked = menuConversation ? lifecycleBlocker(menuConversation) : 'core 未连接'
                    const autoSettleOn = !(menuConversation?.autoSettleDisabled ?? false)
                    return (
                    <div key={chat.id} className={`chat-row${chat.pinned ? ' pinned' : ''}`}>
                      <button
                        type="button"
                        className="chat-item"
                        aria-current={!draft && chat.id === shownActiveId}
                        onMouseEnter={() => prefetchConversation(chat.id)}
                        onFocus={() => prefetchConversation(chat.id)}
                        onClick={() => {
                          openChat(chat.id)
                          if (!real) return
                          const hit = messageByConversation.get(chat.id)
                          void selectConversation(chat.id).then(() => {
                            if (hit?.itemId && useCore.getState().selectError === null) {
                              useCore.getState().requestReveal(chat.id, hit.itemId)
                            }
                          })
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault()
                          setMenuId(chat.id)
                        }}
                      >
                        <span className="agent-avatar" data-agent={chat.agentKind ?? 'claude'}>
                          <AgentMark agent={chat.agentKind} size={12} />
                          {chat.state !== 'idle' ? (
                            <span
                              className={`agent-state-dot ${chat.state}`}
                              role="img"
                              aria-label={chat.meta || chat.agent}
                              title={chat.meta || chat.agent}
                            >
                              {chat.state === 'ok' ? (
                                <Icon name="check" size={10} />
                              ) : chat.state === 'wait' ? (
                                <Icon name="alert" size={10} />
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                        <span className="chat-text">
                          <span
                            className={`chat-title${unread.includes(chat.id) ? ' unread' : ''}`}
                            title={chat.branch ? `${chat.title} · ${chat.branch}` : chat.title}
                          >
                            {chat.pinned ? <Icon name="pin" size={10} className="chat-pin" /> : null}
                            {chat.autoSource ? <SourceAutoBadge source={chat.autoSource} /> : null}
                            <Highlight text={chat.title} needle={needle} />
                          </span>
                          {hitById.get(chat.id) ? (
                            <span className="chat-snippet" title={hitById.get(chat.id)}>
                              <Highlight text={hitById.get(chat.id) ?? ''} needle={needle} />
                            </span>
                          ) : chat.updatedAt ? (
                            <span className="chat-meta">{formatNeedsTime(chat.updatedAt, clock)}</span>
                          ) : null}
                        </span>
                      </button>
                      {real ? (
                        <div className="chat-menu-wrap" data-chat-menu>
                          <button
                            type="button"
                            className="chat-more"
                            title="聊天操作"
                            aria-label={`聊天操作：${chat.title}`}
                            aria-haspopup="menu"
                            aria-expanded={menuId === chat.id}
                            onClick={(event) => {
                              if (menuId === chat.id) {
                                setMenuId(null)
                                setChatMenuPos(null)
                                setSnoozeMenuId(null)
                                return
                              }
                              const rect = event.currentTarget.getBoundingClientRect()
                              setSnoozeMenuId(null)
                              setMenuId(chat.id)
                              setChatMenuPos({
                                left: Math.max(8, Math.min(rect.right - 120, window.innerWidth - 132)),
                                top: Math.min(rect.bottom + 4, window.innerHeight - 180)
                              })
                            }}
                          >
                            <Icon name="dots" size={14} />
                          </button>
                          {menuId === chat.id && chatMenuPos
                            ? createPortal(
                            <div className="chat-menu chat-menu-portal" role="menu" data-chat-menu style={chatMenuPos}>
                              <button type="button" role="menuitem" onClick={() => void togglePin(chat)}>
                                {conversationById.get(chat.id)?.pinnedAt != null ? '取消置顶' : '置顶'}
                              </button>
                              <button type="button" role="menuitem" onClick={() => void renameChat(chat)}>
                                重命名
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenuId(null)
                                  void navigator.clipboard
                                    .writeText(chat.title)
                                    .then(() => notify('已复制会话标题'))
                                    .catch(() => notify('复制失败'))
                                }}
                              >
                                复制标题
                              </button>
                              {lifecycleSupported ? (
                                <>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={Boolean(lifecycleBlocked)}
                                    title={lifecycleBlocked ?? '结算后从进行中移出，可在“已结算”找回'}
                                    onClick={() => void settleConversation(chat)}
                                  >
                                    结算并收起
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={Boolean(lifecycleBlocked)}
                                    title={lifecycleBlocked ?? '暂停后从进行中移出，到时间自动回来'}
                                    onClick={() => setSnoozeMenuId(snoozeMenuId === chat.id ? null : chat.id)}
                                  >
                                    稍后处理…
                                  </button>
                                  {snoozeMenuId === chat.id ? (
                                    <div className="chat-menu-sub" role="group" aria-label="暂停时长">
                                      {snoozeChoices().map((choice) => (
                                        <button
                                          key={choice.label}
                                          type="button"
                                          role="menuitem"
                                          onClick={() => void snoozeConversation(chat, choice.until)}
                                        >
                                          {choice.label}
                                        </button>
                                      ))}
                                      <button type="button" role="menuitem" onClick={() => void customSnooze(chat)}>
                                        自定义…
                                      </button>
                                    </div>
                                  ) : null}
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={!menuConversation}
                                    title={menuConversation ? (autoSettleOn ? '关闭后不再被自动归档' : '重新允许自动归档') : 'core 未连接'}
                                    onClick={() => {
                                      if (menuConversation) void toggleAutoSettle(menuConversation)
                                    }}
                                  >
                                    自动归档：{autoSettleOn ? '开' : '关'}
                                  </button>
                                </>
                              ) : null}
                              {conversationById.get(chat.id)?.taskId ? null : (
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={Boolean(lifecycleBlocked)}
                                  title={lifecycleBlocked ?? '归档'}
                                  onClick={() => void archiveChat(chat)}
                                >
                                  归档
                                </button>
                              )}
                              <button type="button" role="menuitem" className="danger" onClick={() => void removeChat(chat)}>
                                删除
                              </button>
                            </div>,
                            document.body
                          )
                            : null}
                        </div>
                      ) : null}
                    </div>
                    )
                  })}
                  {remaining > 0 ? (
                    <button
                      type="button"
                      className="load-more-chats"
                      onClick={() =>
                        setChatLimits((current) => ({
                          ...current,
                          [project.id]: (current[project.id] ?? 5) + 10
                        }))
                      }
                    >
                      <Icon name="chevron" size={10} />
                      还有 {remaining} 个会话{remaining > 10 ? ' · 展开更多' : ''}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </section>
          )
        }) : renderLifecycleList()}
        {mode !== 'tasks' && effectiveLifecycle === 'working' && shown.length === 0 ? (
          <div className={`side-empty${needle ? ' search-state' : ''}`}>
            <span>
              {needle
                ? real && searchStatus === 'loading'
                  ? '正在搜索…'
                  : real && searchStatus === 'error'
                    ? '搜索失败，请重试。'
                    : real
                      ? '换个关键词试试。'
                      : '演示数据中没有匹配项。'
                : real
                  ? needsOnly
                    ? '没有需要你处理的会话。'
                    : '还没有项目。点 + 添加文件夹。'
                  : '演示数据为空。'}
            </span>
            {/* 搜索空态也要能就地退出，不必再回顶部点叉号。 */}
            {needle ? (
              <button
                type="button"
                className="search-clear-empty"
                onClick={() => {
                  setQuery('')
                  searchInput.current?.focus()
                }}
              >
                清除搜索
              </button>
            ) : null}
          </div>
        ) : null}
        {real && archived.length && mode !== 'projects' && mode !== 'recent' ? (
          <section className="archive-section">
            <button type="button" className="archive-toggle" onClick={() => setShowArchived((value) => !value)}>
              已归档 <span>{archived.length}</span>
            </button>
            {showArchived
              ? archived.map((entry) => (
                  <div className="archived-row" key={entry.id}>
                    <span title={entry.path}>{entry.autoSource ? <SourceAutoBadge source={entry.autoSource} /> : null}{entry.title}</span>
                    <div className="archived-actions">
                      <button
                        type="button"
                        className="tool-btn"
                        title={`恢复「${entry.title}」`}
                        aria-label={`恢复「${entry.title}」`}
                        onClick={() => void restoreArchivedChat(entry)}
                      >
                        恢复
                      </button>
                      <button
                        type="button"
                        className="tool-btn danger"
                        title={`删除「${entry.title}」`}
                        aria-label={`删除「${entry.title}」`}
                        onClick={() => void deleteArchivedChat(entry)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))
              : null}
          </section>
        ) : null}
      </div>

      {undoPlan ? (
        <div className="lifecycle-undo" role="status" aria-live="polite">
          <span className="lifecycle-undo-text">{undoPlan.message}</span>
          <button type="button" className="lifecycle-undo-action" onClick={() => void undoLast()}>
            撤销
          </button>
        </div>
      ) : null}

      <div className="side-foot">
        <div className="side-foot-actions">
          <button
            type="button"
            className="side-settings"
            title="记忆与知识"
            aria-label="记忆与知识"
            aria-haspopup="dialog"
            aria-expanded={memoryOpen}
            onClick={() => setMemoryOpen(true)}
          >
            <Icon name="spark" size={15} />
            <span>记忆</span>
          </button>
          <button
            type="button"
            className="side-settings"
            title="设置"
            aria-label="设置"
            onClick={() => {
              useShell.getState().setSettingsOpen(true)
              window.dispatchEvent(new Event('assay:open-settings'))
            }}
          >
            <Icon name="gear" size={15} />
            <span>设置</span>
          </button>
        </div>
      </div>
      {memoryOpen ? <MemoryPanel onClose={() => setMemoryOpen(false)} /> : null}
    </aside>
  )
}
