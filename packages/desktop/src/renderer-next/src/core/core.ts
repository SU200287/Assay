import { agentDescriptor, chatItemsAfterLatestContextClear, connectRpc, coreUrl, CoreEndpoint, PROTOCOL_VERSION, type AgentKind, type ChatItem, type ChatOption, type ChatPermissionMode, type Conversation, type RpcConnection, type Task, type BrowserHandoff, type BrowserTab } from '@antumi/protocol'
import { create } from 'zustand'
import { applyChatDeltas, type ChatDelta } from './chat-deltas'
import { projectDisplayKey } from './project-display'
import { withinTimeLimit } from './timeout'
import {
  deleteConversationCache,
  forgetPrefetchedConversation,
  loadConversationCache,
  saveConversationCache,
  takePrefetchedConversation,
  warmConversationCache,
  type CachedConversation
} from './conversation-cache'

export type CoreStatus = 'demo' | 'connecting' | 'connected' | 'error'

// 结束一轮（interrupt）应当很快；杀死进程（stop）要等退出，给的时间更长。
const STOP_TURN_BUDGET_MS = 15_000
const STOP_KILL_BUDGET_MS = 30_000
// 读取端点和建立连接本身也要有上限：preload/主进程或 socket 卡住时，
// “正在连接 core”不能永远留在界面上，失败后要能进入错误态给出重试。
const ENDPOINT_BUDGET_MS = 3_000
const CONNECT_BUDGET_MS = 5_000

export type NewChatOptions = {
  agent: AgentKind
  model?: string
  effort?: string
  permissionMode?: ChatPermissionMode
  modelProvider?: string
}

// An archived chat as the sidebar lists it, derived from the core conversation rather than a local
// index: archivedAt is the authority, so a reconnect cannot bring an archived chat back as active.
export type ArchivedChat = { id: string; title: string; path: string; archivedAt: number; autoSource?: SourceAutoInfo }

type CoreState = {
  status: CoreStatus
  error: string | null
  rpc: RpcConnection | null
  conversations: Conversation[]
  tasks: Task[]
  recentProjects: string[]
  // Chats that settled or started waiting while they were not the open one. Persisted so the
  // needs inbox survives a restart, and bounded so an old install cannot grow it without limit.
  unread: string[]
  itemsByConversation: Record<string, ChatItem[]>
  // Opens, oldest read first: only this many conversations keep their loaded items in memory.
  cacheOrder: string[]
  // 每个会话看到的最后一批 chat item 水位；重连时作为 afterSequence 发给 core。
  chatSequences: Record<string, number>
  // Each chat page's token for the items before it: the item cursor new cores serve, or the stage
  // cursor an older core serves. `truncated` is only set by an older core.
  pages: Record<string, { before: string | null; cursor?: string | null; truncated?: boolean }>
  activeId: string | null
  // 正在从 core 取首屏的会话；对话区据此显示骨架，而不是停在旧内容上装作没点。
  selectingId: string | null
  // 打开或向上翻页失败时的原因；重试入口由对话区显示。
  selectError: string | null
  handoff: { conversationId: string | null; tab: BrowserTab; handoff: BrowserHandoff } | null
  connect: (attempts?: number) => Promise<void>
  create: (projectPaths: string[], text: string, options: NewChatOptions, images?: string[]) => Promise<string>
  // Opens a conversation page without starting an agent; the first sent message starts it.
  createDeferred: (projectPaths: string[], options: NewChatOptions) => Promise<string>
  createTask: (projectPaths: string[], text: string, options: NewChatOptions) => Promise<string>
  moveTask: (id: string, status: Task['status']) => Promise<void>
  rememberProject: (path: string) => void
  forgetProject: (path: string) => Promise<void>
  renameConversation: (id: string, title: string) => Promise<void>
  setPinned: (id: string, pinned: boolean) => Promise<void>
  setArchived: (id: string, archived: boolean) => Promise<void>
  restoreArchived: (id: string) => Promise<void>
  deleteConversation: (id: string) => Promise<void>
  removeConversation: (id: string) => void
  select: (id: string) => Promise<void>
  // 补拉一个已加载会话的尾页并重新订阅实时消息；漏掉的回合条目由它接回来。
  resyncChat: (id: string) => Promise<void>
  // 取下一页更早的条目；真正取到一页返回 true，没有更多或已有一页在跑返回 false。
  loadEarlier: () => Promise<boolean>
  // 跳到一条尚未加载的消息：取以它结尾的一页，并用一条缺口提示接上已加载内容。
  loadAround: (itemId: string) => Promise<boolean>
  // 全局搜索点击结果后，让 RealThread 打开并定位到这条消息。
  revealRequest: { conversationId: string; itemId: string } | null
  requestReveal: (conversationId: string, itemId: string) => void
  clearRevealRequest: () => void
  send: (text: string) => Promise<void>
  stop: (force?: boolean) => Promise<void>
  setOption: (option: ChatOption, value: string) => Promise<void>
  handoffToAgent: (id: string, agent: AgentKind, note: string) => Promise<void>
  retryTurn: (id: string, stageId: string, itemId: string) => Promise<void>
  forkConversation: (id: string, stageId: string, itemId: string) => Promise<string>
  respond: (
    requestId: string,
    decision: 'allow' | 'allowForSession' | 'deny',
    extra?: { choice?: string; message?: string; answers?: Record<string, string[]> }
  ) => Promise<void>
}

// Mirrors the old renderer's endpoint resolution: the preload bridge inside Electron, and
// ?port=&token= when the shell is opened in a plain browser.
async function resolveEndpoint(): Promise<CoreEndpoint | null> {
  const bridge = window.antumi
  if (bridge?.getCoreEndpoint) {
    const endpoint = await withinTimeLimit(
      bridge.getCoreEndpoint(),
      ENDPOINT_BUDGET_MS,
      'core 端点读取超时'
    )
    const parsed = CoreEndpoint.nullable().safeParse(endpoint)
    return parsed.success ? parsed.data : null
  }
  const query = new URLSearchParams(window.location.search)
  const port = Number(query.get('port'))
  const token = query.get('token')
  return port && token ? { port, token, pid: 0, protocolVersion: PROTOCOL_VERSION } : null
}

// Opens the preload folder picker. Resolves the chosen path, or null when the user cancels; a
// missing bridge is an error the caller shows, not a silent no-op.
export async function pickProjectFolder(defaultPath?: string, title?: string): Promise<string | null> {
  const pick = window.antumi?.pickFolder
  if (!pick) throw new Error('当前环境无法打开文件夹选择器')
  const picked = await pick(defaultPath, title ?? '选择项目文件夹')
  return typeof picked === 'string' && picked.trim() ? picked : null
}

const LAST_CONVERSATION_KEY = 'assay.lastConversation'

const UNREAD_KEY = 'assay.unreadChats'
// Enough for months of work without letting a stale profile keep an unbounded array.
export const UNREAD_LIMIT = 500

// 用户添加但还没用来建会话的项目：core 只记得用过的项目，这里本机保存一份，
// 重连时与 core 的最近项目合并，勾掉「立即新建聊天」后重启也不会丢。
const ADDED_PROJECTS_KEY = 'assay.addedProjects'
export const ADDED_PROJECTS_LIMIT = 100

function readAddedProjects(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ADDED_PROJECTS_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .slice(0, ADDED_PROJECTS_LIMIT)
  } catch {
    return []
  }
}

function writeAddedProjects(paths: readonly string[]): void {
  try {
    localStorage.setItem(ADDED_PROJECTS_KEY, JSON.stringify(paths.slice(0, ADDED_PROJECTS_LIMIT)))
  } catch {
    // 本机存储被禁用时只影响重启后的最近项目列表，不阻止这次添加。
  }
}

function uniqueProjects(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const path of paths) {
    const key = projectDisplayKey(path)
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(path)
  }
  return result
}

export function addUnread(unread: string[], id: string, limit = UNREAD_LIMIT): string[] {
  if (unread.includes(id)) return unread
  return [...unread, id].slice(-Math.max(1, limit))
}

export function removeUnread(unread: string[], id: string): string[] {
  return unread.includes(id) ? unread.filter((each) => each !== id) : unread
}

// 一次会话状态变化后应保留的未读集合：只有完成或开始等待、且当前没有打开的会话才标未读；
// 归档的会话永远不算未读。返回原数组表示没有变化，调用方据此跳过持久化。
export function unreadAfterChange({
  unread,
  conversationId,
  previous,
  conversation,
  activeId
}: {
  unread: string[]
  conversationId: string
  previous?: Pick<Conversation, 'starting' | 'chat'>
  conversation: Pick<Conversation, 'starting' | 'chat' | 'archivedAt'>
  activeId: string | null
}): string[] {
  if (conversation.archivedAt != null) return removeUnread(unread, conversationId)
  if (conversationId === activeId) return removeUnread(unread, conversationId)
  const waiting = conversation.chat?.turn === 'awaiting'
  const wasRunning = Boolean(previous?.starting) || previous?.chat?.turn === 'running'
  const settled = wasRunning && conversation.chat?.turn === 'idle'
  return waiting || settled ? addUnread(unread, conversationId) : unread
}

// core 的列表是唯一依据：已删除或已归档的会话不再保留未读，同时守住存储上限。
export function reconcileUnread(
  unread: string[],
  conversations: readonly Pick<Conversation, 'id' | 'archivedAt'>[]
): string[] {
  const live = new Set(
    conversations
      .filter((conversation) => conversation.archivedAt == null)
      .map((conversation) => conversation.id)
  )
  const next = unread.filter((id) => live.has(id))
  const bounded = next.length > UNREAD_LIMIT ? next.slice(-UNREAD_LIMIT) : next
  return bounded.length === unread.length ? unread : bounded
}

// 已归档列表直接取 core 的 archivedAt，按归档时间倒序；标题和路径只是跟随会话显示。
export function archivedChats(conversations: readonly Conversation[], tasks: readonly Task[] = []): ArchivedChat[] {
  return conversations
    .flatMap((conversation) => {
      if (conversation.archivedAt == null) return []
      const task = conversation.taskId ? tasks.find((each) => each.id === conversation.taskId) : undefined
      const autoSource = sourceAutoInfo(conversation, task)
      return [{
        id: conversation.id,
        title: conversation.title,
        path: conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath,
        archivedAt: conversation.archivedAt,
        ...(autoSource ? { autoSource } : {})
      }]
    })
    .sort((a, b) => b.archivedAt - a.archivedAt)
}

function parseUnread(raw: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(parsed)) return []
    const ids = parsed.filter((value): value is string => typeof value === 'string')
    return [...new Set(ids)].slice(-UNREAD_LIMIT)
  } catch {
    return []
  }
}

function readUnread(): string[] {
  try {
    return parseUnread(localStorage.getItem(UNREAD_KEY))
  } catch {
    return []
  }
}

function writeUnread(ids: string[]): void {
  try {
    localStorage.setItem(UNREAD_KEY, JSON.stringify(ids))
  } catch {
    // 未读跨重启保留只是便利；写入失败时收件箱仍按本次会话状态工作。
  }
}

function lastConversationId(): string | null {
  try {
    return localStorage.getItem(LAST_CONVERSATION_KEY)
  } catch {
    return null
  }
}

function mergeItems(current: ChatItem[], incoming: ChatItem[]): ChatItem[] {
  const byId = new Map(current.map((item) => [item.id, item]))
  for (const item of incoming) byId.set(item.id, item)
  return [...byId.values()]
}

// 首屏与向上翻页的条数：只取最近一段，剩余历史由 item 游标接着取。
const CHAT_TAIL_LIMIT = 120
const CHAT_OLDER_LIMIT = 120
const CHAT_AROUND_LIMIT = 120
// 同一会话的向上翻页只允许一条在跑；后来者等同一次结果，避免 IntersectionObserver、
// 按钮和位置恢复同时触发时重复取同一页。
const loadingEarlier = new Map<string, Promise<boolean>>()
// 跳到旧消息时同一会话只允许一个 detached 窗口在拼，避免两次跳转把顺序交叉。
const loadingAround = new Set<string>()
// 同一会话的补拉一次只跑一份：发送回执、回合状态变化和窗口聚焦可能同时触发。
const resyncing = new Set<string>()
let selectGeneration = 0
// 窗口刚被通知唤起、core 还在连接时记下要打开的会话，连接完成后再切过去；
// 否则 connect 会按“上次会话”自动选择，把通知点击的目标覆盖掉。
let pendingSelectId: string | null = null

export type ChatPageToken = { before: string | null; cursor?: string | null; truncated?: boolean }

export function hasEarlierChatPage(page: { before: string | null; cursor?: string | null } | undefined): boolean {
  if (!page) return false
  // item 游标模式只认 cursor：before 是给旧客户端的 stage 位置，读完时仍可能留着 stage id。
  return page.cursor !== undefined ? page.cursor !== null : Boolean(page.before)
}

/**
 * 把重新选中会话时保留的旧条目与本次取回的尾页合并，并决定下一次向前翻页用的游标。
 *
 * 保留的条目必须能接上本次尾页（包含尾页最早的流程条目），否则它是过期或不完整的本地快照，
 * 单独与尾页拼接会得到一段看似连续、实际中间缺了历史的消息。旧页令牌只有在保留条目确实更早
 * 或已读到更早页时才继续有效；缓存快照声称已到会话开头、但合并后实际从尾页才开始时，
 * 必须改用尾页游标，否则界面会认为没有更早历史而再也加载不回来。
 */
export function resolveSelectedChatPage(options: {
  currentItems: ChatItem[] | undefined
  pageItems: ChatItem[]
  pageToken: ChatPageToken
  retainedToken: ChatPageToken | undefined
  reset: boolean
}): { items: ChatItem[]; token: ChatPageToken } {
  const { currentItems, pageItems, pageToken, reset } = options
  const tailHead = pageItems.find((item) => item.kind !== 'state')
  const retained =
    !reset && currentItems !== undefined && currentItems.length > 0 &&
    (tailHead === undefined || currentItems.some((item) => item.id === tailHead.id))
      ? currentItems
      : undefined
  const items = retained ? mergeItems(retained, pageItems) : pageItems
  const retainedToken = retained ? options.retainedToken : undefined
  if (!retainedToken) return { items, token: pageToken }
  const retainedOlder =
    tailHead !== undefined &&
    retained !== undefined &&
    retained.some((item) => item.kind !== 'state' && item.at < tailHead.at)
  const keepRetained =
    hasEarlierChatPage(retainedToken) || retainedOlder || !hasEarlierChatPage(pageToken)
  return { items, token: keepRetained ? retainedToken : pageToken }
}

// 内存里保留已加载条目的会话数：够在最近的会话间来回切换，又不让长会话的条目长期占着内存。
export const CACHED_CONVERSATIONS = 5
// 除了会话数，再按条目文本的粗略字节预算收紧，避免 5 个超长会话同时常驻。
export const CACHED_CONVERSATION_BYTES = 32 * 1024 * 1024
const CHAT_ITEM_OVERHEAD_BYTES = 512

function estimateChatItemBytes(item: ChatItem): number {
  const record = item as unknown as Record<string, unknown>
  let bytes = CHAT_ITEM_OVERHEAD_BYTES
  for (const key of ['text', 'input', 'output', 'detail']) {
    const value = record[key]
    if (typeof value === 'string') bytes += value.length * 2
  }
  return bytes
}

function estimateConversationBytes(items: readonly ChatItem[]): number {
  let total = 0
  for (const item of items) total += estimateChatItemBytes(item)
  return total
}
const CACHE_SAVE_DELAY = 800
const cacheSaveTimers = new Map<string, ReturnType<typeof setTimeout>>()
// 当前连接对应的 core 进程；core 重启后 chat item 序号从头开始，旧 afterSequence 不能再用。
let coreInstance: string | null = null

export function keepCachedConversation(
  state: CoreState,
  id: string
): Pick<CoreState, 'cacheOrder' | 'itemsByConversation' | 'pages'> {
  const cacheOrder = [...state.cacheOrder.filter((each) => each !== id), id]
  const sizes = new Map<string, number>()
  let totalBytes = 0
  for (const conversationId of cacheOrder) {
    const bytes = estimateConversationBytes(state.itemsByConversation[conversationId] ?? [])
    sizes.set(conversationId, bytes)
    totalBytes += bytes
  }
  const evicted = new Set<string>()
  let remaining = cacheOrder.length
  for (const each of cacheOrder) {
    if (remaining <= CACHED_CONVERSATIONS && totalBytes <= CACHED_CONVERSATION_BYTES) break
    if (each === id || each === state.activeId) continue
    evicted.add(each)
    remaining -= 1
    totalBytes -= sizes.get(each) ?? 0
  }
  if (evicted.size === 0) {
    return { cacheOrder, itemsByConversation: state.itemsByConversation, pages: state.pages }
  }
  const itemsByConversation = { ...state.itemsByConversation }
  const pages = { ...state.pages }
  for (const each of evicted) {
    delete itemsByConversation[each]
    delete pages[each]
  }
  return { cacheOrder: cacheOrder.filter((each) => !evicted.has(each)), itemsByConversation, pages }
}

function scheduleConversationCacheSave(id: string): void {
  const previous = cacheSaveTimers.get(id)
  if (previous) clearTimeout(previous)
  cacheSaveTimers.set(id, setTimeout(() => {
    cacheSaveTimers.delete(id)
    const state = useCore.getState()
    const items = state.itemsByConversation[id]
    const page = state.pages[id]
    if (!items?.length || !page) return
    void saveConversationCache(id, { items, page })
  }, CACHE_SAVE_DELAY))
}

// 悬停/聚焦预热只在指针停留片刻后才读 IndexedDB 并校验整份快照；鼠标扫过列表时不会每条都解析。
let prefetchTimer: ReturnType<typeof setTimeout> | null = null
let prefetchTarget: string | null = null

/** 悬停/聚焦侧栏会话时预热本地快照；不发起网络请求。 */
export function prefetchConversation(id: string): void {
  prefetchTarget = id
  if (prefetchTimer !== null) clearTimeout(prefetchTimer)
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null
    const target = prefetchTarget
    prefetchTarget = null
    if (target) void warmConversationCache(target)
  }, 140)
}

// 流式输出可能在一帧内到达很多条增量；先攒起来，在下一帧（后台用定时器兜底）合并成一次
// store 更新，避免每个 token 都重渲染整棵会话树。
const pendingChatDeltas: ChatDelta[] = []
const CHAT_DELTA_MIN_INTERVAL_MS = 24
let chatDeltaFrame: number | null = null
let chatDeltaTimer: ReturnType<typeof setTimeout> | null = null
let lastChatDeltaFlushAt = 0

function clearChatDeltaSchedule(): void {
  if (chatDeltaFrame !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(chatDeltaFrame)
  }
  chatDeltaFrame = null
  if (chatDeltaTimer !== null) {
    clearTimeout(chatDeltaTimer)
    chatDeltaTimer = null
  }
}

/** 立即应用攒下的流式增量；其他条目写入前调用它，保证增量不会跨事件乱序。 */
function flushPendingChatDeltas(): void {
  clearChatDeltaSchedule()
  if (!pendingChatDeltas.length) return
  lastChatDeltaFlushAt = Date.now()
  const deltas = pendingChatDeltas.splice(0, pendingChatDeltas.length)
  useCore.setState((state) => {
    const itemsByConversation = applyChatDeltas(state.itemsByConversation, deltas)
    return itemsByConversation ? { itemsByConversation } : state
  })
  // 内存缓存会随切换被淘汰；流式输出停下一小段时间后把最新条目写进本地快照，
  // 否则回来时只剩会话刚创建时的旧快照，中间的历史会被截掉。
  for (const conversationId of new Set(deltas.map((delta) => delta.conversationId))) {
    scheduleConversationCacheSave(conversationId)
  }
}

function scheduleChatDeltaFlush(): void {
  if (chatDeltaFrame !== null || chatDeltaTimer !== null) return
  // 流式输出约 25–30fps 的观感已经足够；帧内到达的增量仍会合并，但两次 store 更新至少间隔
  // 24ms，避免 60fps 让 RealThread 根组件每秒多跑一倍多的重渲染。
  const wait = Math.max(0, CHAT_DELTA_MIN_INTERVAL_MS - (Date.now() - lastChatDeltaFlushAt))
  const armFlush = (): void => {
    if (typeof requestAnimationFrame === 'function') {
      chatDeltaFrame = requestAnimationFrame(() => {
        chatDeltaFrame = null
        flushPendingChatDeltas()
      })
    }
    // 后台标签页会暂停 rAF：保留定时器兜底，避免整段输出一直攒在内存里才一次性写入。
    chatDeltaTimer = setTimeout(() => {
      chatDeltaTimer = null
      flushPendingChatDeltas()
    }, 50)
  }
  if (wait <= 0) {
    armFlush()
    return
  }
  chatDeltaTimer = setTimeout(() => {
    chatDeltaTimer = null
    armFlush()
  }, wait)
}

export const useCore = create<CoreState>((set, get) => ({
  status: 'demo',
  error: null,
  rpc: null,
  conversations: [],
  tasks: [],
  recentProjects: readAddedProjects(),
  unread: readUnread(),
  itemsByConversation: {},
  cacheOrder: [],
  chatSequences: {},
  pages: {},
  activeId: null,
  selectingId: null,
  selectError: null,
  revealRequest: null,
  handoff: null,

  connect: async (attempts?: number) => {
    // 只按“是否已有连接”判断。断开后的重连不能被残留的 connecting 状态挡住，
    // 否则 core 在打开会话途中再次重启时，界面会永远停在旧状态。
    if (get().rpc) return
    set({ status: 'connecting', error: null })

    // Electron can open the window before core has written its endpoint. Retry while the bridge is
    // present; in a plain browser a missing ?port=&token= is final.
    const bridged = Boolean(window.antumi?.getCoreEndpoint)
    const tries = attempts ?? (bridged ? 60 : 1)

    const open = async (endpoint: CoreEndpoint) => {
      const pending = connectRpc(coreUrl(endpoint))
      let rpc: RpcConnection
      try {
        rpc = await withinTimeLimit(pending, CONNECT_BUDGET_MS, '连接 core 超时')
      } catch (error) {
        // 超时后才连上的 socket 没有人持有它：连上后立即关掉，避免泄漏。
        void pending.then((late) => late.close()).catch(() => {})
        throw error
      }
      // 两次重连重叠时只留后建立的那条连接，避免旧连接把新连接的状态覆盖回去。
      const current = get().rpc
      if (current && current !== rpc) {
        rpc.close()
        return
      }
      const previousInstance = coreInstance
      coreInstance = rpc.instance ?? null
      if (previousInstance !== null && rpc.instance !== undefined && previousInstance !== rpc.instance) {
        // core 重启后序号重新计数；保留已加载内容，但下一次 select 必须拿快照。
        set({ chatSequences: {} })
      }

      rpc.on('conversations.changed', ({ conversation }) => {
        flushPendingChatDeltas()
        const state = get()
        const index = state.conversations.findIndex((each) => each.id === conversation.id)
        const previous = index === -1 ? undefined : state.conversations[index]
        const conversations = [...state.conversations]
        if (index === -1) conversations.unshift(conversation)
        else conversations[index] = conversation
        const unread = unreadAfterChange({
          unread: state.unread,
          conversationId: conversation.id,
          ...(previous ? { previous } : {}),
          conversation,
          activeId: state.activeId
        })
        if (unread !== state.unread) writeUnread(unread)
        set({ conversations, unread })
        // core 在同一个 flush 里先发 chatItems 再广播 changed；界面上若还没有这一轮
        // 所属 stage 的条目，说明实时通知漏了，补拉尾页（watchChat 同时恢复订阅）。
        // 运行中不补：长回合会把上一轮的 turn 挤出尾页，此时它缺失是正常的。
        const stage = conversation.lastTurn?.stageId
        const items = state.itemsByConversation[conversation.id]
        if (
          state.activeId === conversation.id &&
          conversation.chat?.turn !== 'running' &&
          stage &&
          items?.length &&
          !items.some((item) => item.stageId === stage)
        ) {
          void get().resyncChat(conversation.id)
        }
      })
      rpc.on('tasks.changed', ({ task }) => {
        set((state) => ({ tasks: [task, ...state.tasks.filter((each) => each.id !== task.id)] }))
      })
      rpc.on('tasks.deleted', ({ id }) => {
        set((state) => ({ tasks: state.tasks.filter((each) => each.id !== id) }))
      })
      rpc.on('conversations.deleted', ({ id }) => {
        flushPendingChatDeltas()
        const state = get()
        const unread = removeUnread(state.unread, id)
        if (unread !== state.unread) writeUnread(unread)
        set({ conversations: state.conversations.filter((each) => each.id !== id), unread })
      })
      rpc.on('conversations.chatItems', ({ conversationId, items, replaceStage, sequence }) => {
        // 先落盘攒着的增量，再合并新条目，保持它们原本的到达顺序。
        flushPendingChatDeltas()
        const cleared = items.some((item) => item.kind === 'contextClear')
        set((state) => {
          const current = state.itemsByConversation[conversationId] ?? []
          const kept = replaceStage ? current.filter((item) => item.stageId !== replaceStage) : current
          // /clear 分界到达时丢掉旧条目，并把翻页游标视为已到开头，不再加载清空前的历史。
          const merged = chatItemsAfterLatestContextClear(mergeItems(kept, items))
          return {
            itemsByConversation: { ...state.itemsByConversation, [conversationId]: merged },
            ...(cleared ? { pages: { ...state.pages, [conversationId]: { before: null, cursor: null } } } : {}),
            ...(sequence !== undefined ? { chatSequences: { ...state.chatSequences, [conversationId]: sequence } } : {})
          }
        })
        // 新消息和工具结果也可能在内存缓存被淘汰后才回来，防抖更新本地快照。
        scheduleConversationCacheSave(conversationId)
      })
      rpc.on('browser.handoffChanged', (payload) => {
        set({ handoff: payload })
      })
      rpc.on('conversations.chatDelta', ({ conversationId, itemId, append }) => {
        if (!append) return
        pendingChatDeltas.push({ conversationId, itemId, append })
        scheduleChatDeltaFlush()
      })

      const [conversations, tasks, recentProjects] = await Promise.all([
        rpc.call('conversations.list', { includeTasks: true, includeDelegates: false }),
        rpc.call('tasks.list', {}).catch(() => []),
        rpc.call('projects.recent', {}).catch(() => [])
      ])
      // 重连时以 core 的列表校准未读：归档或删除的会话不会再从本机存储里冒出来。
      const unread = reconcileUnread(get().unread, conversations)
      if (unread !== get().unread) writeUnread(unread)
      // 本机保存的“已添加但未建会话”的项目也要保留，并与 core 的最近项目去重合并。
      const mergedProjects = uniqueProjects([...recentProjects, ...readAddedProjects()])
      // 先装好连接和列表，但保持 connecting：首个会话取到之前留在骨架屏，不闪欢迎页。
      const wasActive = get().activeId
      set({ status: 'connecting', rpc, conversations, tasks, recentProjects: mergedProjects, unread, activeId: null })
      const remembered = lastConversationId()
      // 通知点击的目标优先于断线前会话和上次记录；目标只消费一次，避免后续重连又切回去。
      const requested = pendingSelectId
      pendingSelectId = null
      // 重连优先回到断开前正在看的会话：它的回合状态和最后一段输出都在这段时间里变过。
      // 上次打开的会话可能已经归档；它只能从“已归档”恢复，不能自动回到活动会话。
      const wanted = [requested, wasActive, remembered].find(
        (id) => id !== null && conversations.some((each) => each.id === id && each.archivedAt == null)
      )
      const target =
        conversations.find((each) => each.id === wanted && each.archivedAt == null) ??
        conversations.find((each) => each.archivedAt == null)
      if (target) {
        // core 更新或开发时重启会在 hello 之后又断开：打开会话失败时再试几次，
        // 否则界面会停在旧列表和旧回合状态上，看起来像卡死。
        for (let attempt = 0; attempt < 3; attempt++) {
          await get().select(target.id)
          if (get().selectError === null) break
          if (!get().rpc) break
          await new Promise((resolve) => setTimeout(resolve, 1_000))
        }
      }
      // 打开过程中连接被断开（core 又重启了一次）：不要把这个已死的连接标成已连接。
      if (get().rpc !== rpc) return
      set({ status: 'connected' })
      // 首屏选择收尾期间又有通知点击：补切到新目标，避免停在默认恢复的会话。
      const late = pendingSelectId
      if (late !== null) {
        pendingSelectId = null
        if (conversations.some((each) => each.id === late && each.archivedAt == null)) {
          await get().select(late)
        }
      }
    }

    let connectFailures = 0
    for (let attempt = 0; attempt < tries; attempt++) {
      const endpoint = await resolveEndpoint().catch(() => null)
      if (!endpoint) {
        if (attempt < tries - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          continue
        }
        // 桌面端等不到 core 写端点：core 没在运行，不能悄悄进演示模式。
        set(bridged
          ? { status: 'error', error: '没有找到 core 端点（core.json），请确认 core 已启动' }
          : { status: 'demo' })
        return
      }
      try {
        await open(endpoint)
        if (get().rpc) return
        // 打开途中连接又断了：继续下一轮，别把 connecting 状态留在界面上。
        if (attempt < tries - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          continue
        }
        set({ status: 'error', error: 'core 连接后立即断开，请重试' })
        return
      } catch (error) {
        connectFailures += 1
        const message = error instanceof Error ? error.message : String(error)
        // 端点存在却连不上，通常是 core 没在运行：试三次就进入错误态给出重试。
        // 端口无响应时每次都要等到连接超时，不能按重试次数一直占着骨架屏。
        if (connectFailures < 3 && attempt < tries - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          continue
        }
        set({ status: 'error', error: message })
        return
      }
    }
  },

  create: async (projectPaths, text, options, images) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const primary = projectPaths[0]
    if (!primary) throw new Error('缺少项目路径')
    const created = await rpc.call('conversations.create', {
      agent: options.agent,
      projectPaths,
      allowBypass: options.permissionMode === 'bypass',
      ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.effort ? { effort: options.effort } : {})
    })
    set((state) => ({
      conversations: [created, ...state.conversations.filter((each) => each.id !== created.id)],
      recentProjects: state.recentProjects.includes(primary) ? state.recentProjects : [primary, ...state.recentProjects]
    }))
    await get().select(created.id)
    await rpc.call('conversations.send', { id: created.id, text, ...(images?.length ? { images } : {}) })
    return created.id
  },

  createDeferred: async (projectPaths, options) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const primary = projectPaths[0]
    if (!primary) throw new Error('缺少项目路径')
    const created = await rpc.call('conversations.create', {
      agent: options.agent,
      projectPaths,
      allowBypass: options.permissionMode === 'bypass',
      deferStart: true,
      ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.effort ? { effort: options.effort } : {}),
      ...(options.modelProvider ? { modelProvider: options.modelProvider } : {})
    })
    set((state) => ({
      conversations: [created, ...state.conversations.filter((each) => each.id !== created.id)],
      recentProjects: state.recentProjects.includes(primary) ? state.recentProjects : [primary, ...state.recentProjects]
    }))
    await get().select(created.id)
    return created.id
  },

  createTask: async (projectPaths, text, options) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const primary = projectPaths[0]
    if (!primary) throw new Error('缺少项目路径')
    const title = (text.split(/\r?\n/)[0] ?? '').trim().slice(0, 80) || '新任务'
    const task = await rpc.call('tasks.create', {
      title,
      details: text,
      repos: [primary],
      agent: options.agent,
      launch: {
        ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.effort ? { effort: options.effort } : {})
      }
    })
    const started = await rpc.call('tasks.start', {
      id: task.id,
      allowBypass: options.permissionMode === 'bypass',
      ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.effort ? { effort: options.effort } : {})
    })
    const conversationId = started.conversationId
    if (!conversationId) throw new Error('任务没有创建会话')
    const conversation = await rpc.call('conversations.get', { id: conversationId })
    set((state) => ({
      conversations: [conversation, ...state.conversations.filter((each) => each.id !== conversation.id)],
      tasks: [started, ...state.tasks.filter((each) => each.id !== started.id)],
      recentProjects: state.recentProjects.includes(primary) ? state.recentProjects : [primary, ...state.recentProjects]
    }))
    await get().select(conversationId)
    return conversationId
  },

  moveTask: async (id, status) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const task = await rpc.call('tasks.move', { id, status })
    set((state) => ({ tasks: state.tasks.map((each) => (each.id === task.id ? task : each)) }))
  },

  // A folder just picked joins the recents the draft offers, without a round trip: no RPC keeps it.
  // 同时写入本机 addedProjects，未立即新建聊天时重连后仍在列表里。
  rememberProject: (path) => {
    const key = projectDisplayKey(path)
    if (!key) return
    set((state) => ({
      recentProjects: state.recentProjects.some((each) => projectDisplayKey(each) === key)
        ? state.recentProjects
        : [path, ...state.recentProjects]
    }))
    const stored = readAddedProjects()
    if (stored.some((each) => projectDisplayKey(each) === key)) return
    writeAddedProjects([path, ...stored])
  },

  // Removes the folder from recents; its conversations, if any, are deleted by the caller first.
  forgetProject: async (path) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    await rpc.call('projects.forget', { path })
    const key = projectDisplayKey(path)
    set((state) => ({ recentProjects: state.recentProjects.filter((each) => projectDisplayKey(each) !== key) }))
    writeAddedProjects(readAddedProjects().filter((each) => projectDisplayKey(each) !== key))
  },

  renameConversation: async (id, title) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const renamed = await rpc.call('conversations.rename', { id, title })
    set((state) => ({
      conversations: state.conversations.map((each) => (each.id === renamed.id ? renamed : each))
    }))
  },

  setPinned: async (id, pinned) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const next = await rpc.call('conversations.setPinned', { id, pinned })
    set((state) => ({
      conversations: state.conversations.map((each) => (each.id === next.id ? next : each))
    }))
  },

  setArchived: async (id, archived) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const next = await rpc.call('conversations.setArchived', { id, archived })
    const state = get()
    // 归档即不再需要提醒；恢复时不改未读，让已读状态保持打开前的样子。
    const unread = archived ? removeUnread(state.unread, id) : state.unread
    if (unread !== state.unread) writeUnread(unread)
    set((current) => ({
      conversations: current.conversations.some((each) => each.id === next.id)
        ? current.conversations.map((each) => (each.id === next.id ? next : each))
        : [next, ...current.conversations],
      unread,
      // 已归档的会话不能继续作为活动会话；由调用方决定接下来打开哪一个。
      ...(archived && current.activeId === id
        ? { activeId: null, selectingId: current.selectingId === id ? null : current.selectingId, selectError: null }
        : {})
    }))
  },

  restoreArchived: async (id) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    await get().setArchived(id, false)
  },

  // A task conversation is deleted through its task, which stops the agent and keeps worktrees;
  // core refuses conversations.delete for a task it still owns.
  deleteConversation: async (id) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const conversation = get().conversations.find((each) => each.id === id)
    if (!conversation) throw new Error('聊天不存在')
    if (conversation.taskId) await rpc.call('tasks.delete', { id: conversation.taskId })
    else await rpc.call('conversations.delete', { id })
    get().removeConversation(id)
  },

  removeConversation: (id) => {
    const timer = cacheSaveTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      cacheSaveTimers.delete(id)
    }
    forgetPrefetchedConversation(id)
    void deleteConversationCache(id)
    set((state) => {
      const itemsByConversation = { ...state.itemsByConversation }
      delete itemsByConversation[id]
      const pages = { ...state.pages }
      delete pages[id]
      const chatSequences = { ...state.chatSequences }
      delete chatSequences[id]
      const unread = removeUnread(state.unread, id)
      if (unread !== state.unread) writeUnread(unread)
      return {
        conversations: state.conversations.filter((each) => each.id !== id),
        itemsByConversation,
        pages,
        cacheOrder: state.cacheOrder.filter((each) => each !== id),
        chatSequences,
        unread,
        activeId: state.activeId === id ? null : state.activeId,
        selectingId: state.selectingId === id ? null : state.selectingId,
        selectError: state.activeId === id ? null : state.selectError
      }
    })
  },

  select: async (id) => {
    const { rpc, activeId } = get()
    if (!rpc) return
    // 切会话前先落盘当前流式增量，避免旧会话的末尾文字在切换后才补到缓存里。
    flushPendingChatDeltas()
    // 已归档的会话只能先恢复；否则重连或残留的最近会话会把它重新变成活动会话。
    const known = get().conversations.find((each) => each.id === id)
    if (known?.archivedAt != null) return
    const listedAtStart = known !== undefined
    const generation = ++selectGeneration
    const previousActiveId = activeId
    const cachedPage = get().pages[id]
    // 同一会话在错误后重试：页令牌可能正是失败的那个（例如游标指向的消息已被改写），
    // 重新从新的尾页开始，而不是继续保留它。
    const retrying = get().selectError !== null && activeId === id
    const supportsItemCursor = rpc.features.includes('chat-item-cursor')
    const supportsResume = rpc.features.includes('chat-resume') && rpc.instance !== undefined
    const afterSequence = supportsResume ? get().chatSequences[id] : undefined
    // 先切过去再取数据：侧栏高亮、标题和对话区立刻指向目标；有缓存时直接显示缓存。
    set({ activeId: id, selectingId: id, selectError: null })
    // 本地快照先画出来；core 的尾页到达后按 id 合并，快照只补空位，不覆盖网络结果。
    const applyCached = (cache: CachedConversation): void => {
      if (generation !== selectGeneration || get().activeId !== id) return
      flushPendingChatDeltas()
      set((state) => {
        if (state.itemsByConversation[id]?.length) return state
        // 网络已经成功（selectingId 清空且无错误）而结果为空：不要再把旧快照塞回去。
        if (state.selectingId !== id && state.selectError === null) return state
        return {
          itemsByConversation: { ...state.itemsByConversation, [id]: cache.items },
          pages: { ...state.pages, [id]: state.pages[id] ?? cache.page }
        }
      })
    }
    const prefetchedCache = takePrefetchedConversation(id)
    if (prefetchedCache) applyCached(prefetchedCache)
    else if (!get().itemsByConversation[id]?.length) {
      void loadConversationCache(id).then((cache) => { if (cache) applyCached(cache) })
    }
    // 旧会话的 watch 在后台解除即可，不能挡住新会话的首屏。
    if (previousActiveId && previousActiveId !== id) {
      void rpc.call('conversations.unwatchChat', { id: previousActiveId }).catch(() => {})
    }
    try {
      let page: { items: ChatItem[]; before: string | null; cursor?: string | null; truncated?: boolean; sequence?: number }
      if (supportsItemCursor) {
        page = await rpc.call('conversations.watchChat', {
          id,
          limit: CHAT_TAIL_LIMIT,
          cursorMode: true,
          ...(afterSequence !== undefined ? { afterSequence } : {})
        })
      } else {
        // 旧 core 只认识 stage 游标：沿用旧逻辑，并把首屏补到能看见用户消息。
        page = await rpc.call('conversations.watchChat', { id, limit: 1000 })
        while (page.before && !page.items.some((item) => item.kind === 'user')) {
          const older = await rpc.call('conversations.chatItems', { id, before: page.before, limit: 200 })
          if (!older.items.length) break
          page = {
            ...page,
            items: [...older.items, ...page.items],
            before: older.before,
            truncated: page.truncated === true || older.truncated === true
          }
          if (older.before === null) break
        }
      }
      // 另一次点击已经接管：旧响应不能把 activeId 改回去，也不能覆盖新会话的条目。
      if (generation !== selectGeneration) return
      // 加载期间会话被删除或归档时，旧响应也不能把它重新变成活动会话。
      const latestKnown = get().conversations.find((each) => each.id === id)
      if (latestKnown?.archivedAt != null) return
      if (listedAtStart && !latestKnown) return
      // 取首屏期间可能又收到流式增量：先应用再读快照，顺序与逐条处理一致。
      flushPendingChatDeltas()
      const state = get()
      // 切回时保留已经翻出来的旧页；新到的尾页只补齐最新的部分。缓存快照可能与尾页脱节，
      // 或旧页令牌已不适用于当前条目，由 resolveSelectedChatPage 决定合并结果和下一页游标。
      const currentItems = state.itemsByConversation[id]
      // 跳转留下的缺口块不是连续历史；重新选中会话时回到一个干净的尾页，而不是把缺口一直带着。
      const detached = currentItems?.some((item) => item.id.startsWith('gap:')) === true
      const pageToken: ChatPageToken = {
        before: page.before,
        ...(supportsItemCursor ? { cursor: page.cursor ?? null } : {})
      }
      const selected = resolveSelectedChatPage({
        currentItems,
        pageItems: page.items,
        pageToken,
        retainedToken: state.pages[id] ?? cachedPage,
        reset: retrying || detached
      })
      const merged = chatItemsAfterLatestContextClear(selected.items)
      const nextPage = merged.length < selected.items.length && selected.items.some((item) => item.kind === 'contextClear')
        ? { before: null, cursor: null }
        : selected.token
      const unread = removeUnread(state.unread, id)
      if (unread !== state.unread) writeUnread(unread)
      try {
        localStorage.setItem(LAST_CONVERSATION_KEY, id)
      } catch {
        // Restoring the last chat is a convenience, not a requirement.
      }
      const kept = keepCachedConversation(state, id)
      set({
        activeId: id,
        selectingId: null,
        selectError: null,
        unread,
        cacheOrder: kept.cacheOrder,
        chatSequences: page.sequence !== undefined
          ? { ...state.chatSequences, [id]: page.sequence }
          : state.chatSequences,
        itemsByConversation: { ...kept.itemsByConversation, [id]: merged },
        pages: { ...kept.pages, [id]: nextPage }
      })
      scheduleConversationCacheSave(id)
    } catch (error) {
      if (generation !== selectGeneration) return
      const message = error instanceof Error ? error.message : String(error)
      set({ selectingId: null, selectError: message })
      // 连接在取会话时已经断开：丢掉这条死连接并重连一次，
      // 否则“重试”会一直撞在同一个断开的 socket 上，界面停在旧会话。
      if (message === 'connection closed' && get().rpc) {
        set({ rpc: null })
        void get().connect(30)
      }
    }
  },

  // core 的 watchChat 除了返回尾页，还会把这条连接重新记进该会话的订阅集合。
  // 所以通知丢失或订阅意外丢失后，调用它既补回落掉的回合条目，也让后续流式输出继续到达；
  // 按已有的 afterSequence 让 core 连同中间漏掉的批次一起返回。
  resyncChat: async (id) => {
    const { rpc, selectingId } = get()
    if (!rpc || resyncing.has(id) || selectingId === id) return
    resyncing.add(id)
    try {
      let page: { items: ChatItem[]; sequence?: number }
      if (rpc.features.includes('chat-item-cursor')) {
        const supportsResume = rpc.features.includes('chat-resume') && rpc.instance !== undefined
        const afterSequence = supportsResume ? get().chatSequences[id] : undefined
        page = await rpc.call('conversations.watchChat', {
          id,
          limit: CHAT_TAIL_LIMIT,
          cursorMode: true,
          ...(afterSequence !== undefined ? { afterSequence } : {})
        })
      } else {
        page = await rpc.call('conversations.watchChat', { id, limit: 1000 })
      }
      flushPendingChatDeltas()
      set((state) => {
        // 没加载过的会话交给 select 建首屏；补齐只对已经在看的会话生效。
        const current = state.itemsByConversation[id]
        if (!current) return state
        const merged = chatItemsAfterLatestContextClear(mergeItems(current, page.items))
        return {
          itemsByConversation: { ...state.itemsByConversation, [id]: merged },
          ...(page.sequence !== undefined
            ? { chatSequences: { ...state.chatSequences, [id]: page.sequence } }
            : {})
        }
      })
    } catch {
      // 补拉是恢复路径：失败时安静结束，下一次回合状态变化或窗口回到前台会再试。
    } finally {
      resyncing.delete(id)
    }
  },

  loadEarlier: async () => {
    const { rpc, activeId, pages } = get()
    if (!rpc || !activeId) return false
    const pageToken = pages[activeId]
    if (!pageToken) return false
    const usesCursor = pageToken.cursor !== undefined
    if (usesCursor ? !pageToken.cursor : !pageToken.before) return false
    const running = loadingEarlier.get(activeId)
    if (running) return running
    const run = (async (): Promise<boolean> => {
      try {
        const page = usesCursor
          ? await rpc.call('conversations.chatItems', { id: activeId, cursor: pageToken.cursor!, limit: CHAT_OLDER_LIMIT })
          : await rpc.call('conversations.chatItems', { id: activeId, before: pageToken.before!, limit: CHAT_OLDER_LIMIT })
        // 翻页期间用户可能已经切走；旧页不能写进新会话。
        if (get().activeId !== activeId) return false
        flushPendingChatDeltas()
        set((state) => {
          const kept = keepCachedConversation(state, activeId)
          return {
            selectError: null,
            cacheOrder: kept.cacheOrder,
            chatSequences: page.sequence !== undefined
              ? { ...state.chatSequences, [activeId]: page.sequence }
              : state.chatSequences,
            itemsByConversation: {
              ...kept.itemsByConversation,
              [activeId]: mergeItems(page.items, kept.itemsByConversation[activeId] ?? [])
            },
            pages: {
              ...kept.pages,
              [activeId]: {
                before: page.before,
                ...(page.cursor !== undefined ? { cursor: page.cursor ?? null } : usesCursor ? { cursor: null } : {})
              }
            }
          }
        })
        scheduleConversationCacheSave(activeId)
        return true
      } catch (error) {
        if (get().activeId === activeId) {
          set({ selectError: error instanceof Error ? error.message : String(error) })
        }
        return false
      } finally {
        loadingEarlier.delete(activeId)
      }
    })()
    loadingEarlier.set(activeId, run)
    return run
  },

  loadAround: async (itemId) => {
    const { rpc, activeId } = get()
    if (!rpc || !activeId || !rpc.features.includes('chat-search')) return false
    if ((get().itemsByConversation[activeId] ?? []).some((item) => item.id === itemId)) return true
    if (loadingAround.has(activeId)) return false
    loadingAround.add(activeId)
    try {
      const page = await rpc.call('conversations.chatItemsAround', { id: activeId, itemId, limit: CHAT_AROUND_LIMIT })
      if (get().activeId !== activeId) return false
      const target = page.items.find((item) => item.id === itemId)
      if (!target) return false
      // 目标之前的历史还没读；用一条提示接上已经加载的较新内容，避免假装是连续的。
      const gap: ChatItem = {
        kind: 'notice',
        level: 'info',
        text: '已跳到较早的消息；中间未加载的历史已省略。',
        id: `gap:${itemId}`,
        stageId: target.stageId,
        revision: 1,
        at: target.at
      }
      flushPendingChatDeltas()
      set((state) => {
        const items = state.itemsByConversation[activeId] ?? []
        if (items.some((item) => item.id === itemId)) return state
        return {
          chatSequences: page.sequence !== undefined
            ? { ...state.chatSequences, [activeId]: page.sequence }
            : state.chatSequences,
          itemsByConversation: {
            ...state.itemsByConversation,
            [activeId]: mergeItems([...page.items, gap], items)
          },
          pages: {
            ...state.pages,
            [activeId]: {
              before: page.before,
              ...(page.cursor !== undefined ? { cursor: page.cursor ?? null } : {})
            }
          }
        }
      })
      return true
    } catch (error) {
      if (get().activeId === activeId) {
        set({ selectError: error instanceof Error ? error.message : String(error) })
      }
      return false
    } finally {
      loadingAround.delete(activeId)
    }
  },

  requestReveal: (conversationId, itemId) => set({ revealRequest: { conversationId, itemId } }),
  clearRevealRequest: () => set({ revealRequest: null }),

  send: async (text) => {
    const { rpc, activeId } = get()
    if (!rpc || !activeId || !text.trim()) return
    await rpc.call('conversations.send', { id: activeId, text })
  },

  // 强制结束只能由用户单独选择，交给 core 再次核对目标进程和回合。
  stop: async (force = false) => {
    const { rpc, activeId, conversations } = get()
    if (!activeId) return
    if (!rpc) throw new Error('core 未连接，请先重连再停止')
    const conversation = conversations.find((each) => each.id === activeId)
    const target = conversation?.sessionId && conversation.chat?.interruptTurnKey
      ? { id: activeId, sessionId: conversation.sessionId, interruptTurnKey: conversation.chat.interruptTurnKey }
      : null
    if (force) {
      if (!target || !rpc.features.includes('chat-interrupt-recovery') || conversation?.starting ||
          conversation?.chat?.betweenTurns || conversation?.chat?.turn === 'idle') {
        throw new Error('无法安全地强制停止，请刷新回合状态')
      }
      await withinTimeLimit(
        rpc.call('conversations.stopInterruptedTurn', target),
        STOP_KILL_BUDGET_MS,
        '尚未确认进程退出，请检查当前回合'
      )
      return
    }
    await withinTimeLimit(
      rpc.call('conversations.interrupt', target ?? { id: activeId }),
      STOP_TURN_BUDGET_MS,
      '停止请求超时，请再试一次'
    )
  },

  setOption: async (option, value) => {
    const { rpc, activeId } = get()
    if (!rpc || !activeId) return
    await rpc.call('conversations.setOption', { id: activeId, option, value })
    const updated = await rpc.call('conversations.get', { id: activeId })
    set((state) => ({
      conversations: state.conversations.map((each) => (each.id === updated.id ? updated : each))
    }))
  },

  handoffToAgent: async (id, agent, note) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const next = await rpc.call('conversations.handoff', {
      id,
      agent,
      note,
      stopRunning: true,
      allowBypass: false
    })
    set((state) => ({
      conversations: state.conversations.map((each) => (each.id === next.id ? next : each))
    }))
  },

  retryTurn: async (id, stageId, itemId) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    await rpc.call('conversations.retryTurn', { id, stageId, itemId })
  },

  forkConversation: async (id, stageId, itemId) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const next = await rpc.call('conversations.fork', { id, stageId, itemId })
    set((state) => ({ conversations: [next, ...state.conversations.filter((each) => each.id !== next.id)] }))
    await get().select(next.id)
    return next.id
  },

  respond: async (requestId, decision, extra) => {
    const { rpc, activeId } = get()
    if (!rpc || !activeId) return
    await rpc.call('conversations.respond', { id: activeId, requestId, decision, ...extra })
  }
}))

// 窗口外入口（如系统通知点击）打开会话：已连接就直接切；core 还在连接或重连时
// 先记下目标，由 connect 完成首屏列表后打开，避免被启动时的默认恢复压过去。
export function selectWhenReady(id: string): void {
  const state = useCore.getState()
  if (state.rpc && state.status === 'connected') {
    pendingSelectId = null
    void state.select(id)
    return
  }
  pendingSelectId = id
}

// Where an automatically started conversation came from: kept on the task at creation (not
// inferred from the title), so the badge survives renames, restarts and archive/restore.
export type SourceAutoInfo = {
  provider: string
  name: string
  key: string
  url: string
  mode: 'direct' | 'investigate'
  at: number
}

export function sourceAutoFromTask(task: Pick<Task, 'source' | 'sourceAutomation'>): SourceAutoInfo | null {
  if (!task.source || !task.sourceAutomation) return null
  return {
    provider: task.source.provider,
    name: task.source.name,
    key: task.source.key,
    url: task.source.url,
    mode: task.sourceAutomation.mode,
    at: task.sourceAutomation.at
  }
}

export function sourceAutoInfo(
  conversation: Pick<Conversation, 'source' | 'autoInvestigationId' | 'createdAt'>,
  task?: Pick<Task, 'source' | 'sourceAutomation'> | null
): SourceAutoInfo | null {
  if (task) {
    const fromTask = sourceAutoFromTask(task)
    if (fromTask) return fromTask
  }
  if (!conversation.autoInvestigationId || !conversation.source) return null
  return {
    provider: conversation.source.provider,
    name: conversation.source.name,
    key: conversation.source.key,
    url: conversation.source.url,
    mode: 'investigate',
    at: conversation.createdAt
  }
}

export type ProjectGroup = { id: string; name: string; color: string; chats: RealChat[] }
export type RealChat = {
  id: string
  title: string
  projectId: string
  agent: string
  agentKind?: AgentKind
  branch?: string
  state: 'ok' | 'run' | 'wait' | 'idle'
  meta: string
  // Pinned chats stay first in their project; the rest follow most recently updated.
  pinned?: boolean
  updatedAt?: number
  autoSource?: SourceAutoInfo
}

const colors = ['var(--accent)', 'var(--project-blue, #2878d4)', 'var(--project-green, #208654)']

const taskStatus: Record<string, string> = {
  pending: '待开始',
  running: '进行中',
  review: '待验收',
  done: '已完成',
  abandoned: '已放弃'
}

// One label for every place that shows what a conversation is doing. A running or waiting turn
// outranks the previous turn's outcome, which would otherwise read as completed while it works.
export function conversationRunState(
  conversation: Pick<Conversation, 'starting' | 'chat' | 'lastTurn'>
): {
  state: 'run' | 'wait' | 'ok' | 'idle'
  label: string
} {
  if (conversation.starting && conversation.chat?.turn !== 'running') return { state: 'run', label: '启动中' }
  if (conversation.starting || conversation.chat?.turn === 'running') return { state: 'run', label: '执行中' }
  if (conversation.chat?.turn === 'awaiting') return { state: 'wait', label: '等你回答' }
  if (conversation.lastTurn?.state === 'failed') return { state: 'wait', label: '本轮失败' }
  if (conversation.lastTurn?.state === 'interrupted') return { state: 'wait', label: '已停止' }
  if (conversation.lastTurn?.state === 'completed') return { state: 'ok', label: '已完成' }
  return { state: 'idle', label: '空闲' }
}

export function groupConversations(conversations: Conversation[], tasks: Task[] = []): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>()
  for (const conversation of conversations) {
    // 归档会话仍留在 core 的列表里以便恢复，但不再出现在活动项目分组中。
    if (conversation.archivedAt != null) continue
    const path = conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath
    const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? '草稿'
    const group = groups.get(path) ?? {
      id: path,
      name,
      color: colors[groups.size % colors.length] ?? 'var(--accent)',
      chats: []
    }
    const task = conversation.taskId ? tasks.find((each) => each.id === conversation.taskId) : undefined
    const run = conversationRunState(conversation)
    const autoSource = sourceAutoInfo(conversation, task)
    group.chats.push({
      id: conversation.id,
      title: conversation.title,
      projectId: path,
      agent: agentDescriptor(conversation.agent).label,
      agentKind: conversation.agent,
      state:
        task?.status === 'review'
          ? 'wait'
          : task?.status === 'running' || run.state === 'run'
            ? 'run'
            : run.state,
      meta: task ? `任务 · ${taskStatus[task.status] ?? task.status}` : run.label,
      pinned: conversation.pinnedAt != null,
      updatedAt: conversation.updatedAt,
      ...(autoSource ? { autoSource } : {})
    })
    groups.set(path, group)
  }
  for (const group of groups.values()) {
    group.chats.sort(
      (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    )
  }
  return [...groups.values()]
}
