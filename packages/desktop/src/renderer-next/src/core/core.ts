import { agentDescriptor, connectRpc, coreUrl, CoreEndpoint, PROTOCOL_VERSION, type AgentKind, type ChatItem, type ChatOption, type ChatPermissionMode, type Conversation, type RpcConnection, type Task, type BrowserHandoff, type BrowserTab } from '@antumi/protocol'
import { create } from 'zustand'

export type CoreStatus = 'demo' | 'connecting' | 'connected' | 'error'

export type NewChatOptions = {
  agent: AgentKind
  model?: string
  permissionMode?: ChatPermissionMode
}

type CoreState = {
  status: CoreStatus
  error: string | null
  rpc: RpcConnection | null
  conversations: Conversation[]
  tasks: Task[]
  recentProjects: string[]
  itemsByConversation: Record<string, ChatItem[]>
  // Each chat page's token for the items before it, and whether the page was truncated.
  pages: Record<string, { before: string | null; truncated: boolean }>
  activeId: string | null
  handoff: { conversationId: string | null; tab: BrowserTab; handoff: BrowserHandoff } | null
  connect: () => Promise<void>
  create: (projectPaths: string[], text: string, options: NewChatOptions) => Promise<string>
  createTask: (projectPaths: string[], text: string, options: NewChatOptions) => Promise<string>
  rememberProject: (path: string) => void
  renameConversation: (id: string, title: string) => Promise<void>
  deleteConversation: (id: string) => Promise<void>
  removeConversation: (id: string) => void
  select: (id: string) => Promise<void>
  loadEarlier: () => Promise<void>
  send: (text: string) => Promise<void>
  stop: () => Promise<void>
  setOption: (option: ChatOption, value: string) => Promise<void>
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
    const parsed = CoreEndpoint.nullable().safeParse(await bridge.getCoreEndpoint())
    return parsed.success ? parsed.data : null
  }
  const query = new URLSearchParams(window.location.search)
  const port = Number(query.get('port'))
  const token = query.get('token')
  return port && token ? { port, token, pid: 0, protocolVersion: PROTOCOL_VERSION } : null
}

// Opens the preload folder picker. Resolves the chosen path, or null when the user cancels; a
// missing bridge is an error the caller shows, not a silent no-op.
export async function pickProjectFolder(): Promise<string | null> {
  const pick = window.antumi?.pickFolder
  if (!pick) throw new Error('当前环境无法打开文件夹选择器')
  const picked = await pick(undefined, '选择项目文件夹')
  return typeof picked === 'string' && picked.trim() ? picked : null
}

function mergeItems(current: ChatItem[], incoming: ChatItem[]): ChatItem[] {
  const byId = new Map(current.map((item) => [item.id, item]))
  for (const item of incoming) byId.set(item.id, item)
  return [...byId.values()]
}

export const useCore = create<CoreState>((set, get) => ({
  status: 'demo',
  error: null,
  rpc: null,
  conversations: [],
  tasks: [],
  recentProjects: [],
  itemsByConversation: {},
  pages: {},
  activeId: null,
  handoff: null,

  connect: async () => {
    if (get().rpc || get().status === 'connecting') return
    set({ status: 'connecting', error: null })

    // Electron can open the window before core has written its endpoint. Retry while the bridge is
    // present; in a plain browser a missing ?port=&token= is final.
    const bridged = Boolean(window.antumi?.getCoreEndpoint)
    const attempts = bridged ? 60 : 1

    const open = async (endpoint: CoreEndpoint) => {
      const rpc = await connectRpc(coreUrl(endpoint))

      rpc.on('conversations.changed', ({ conversation }) => {
        set((state) => {
          const index = state.conversations.findIndex((each) => each.id === conversation.id)
          const conversations = [...state.conversations]
          if (index === -1) conversations.unshift(conversation)
          else conversations[index] = conversation
          return { conversations }
        })
      })
      rpc.on('tasks.changed', ({ task }) => {
        set((state) => ({ tasks: [task, ...state.tasks.filter((each) => each.id !== task.id)] }))
      })
      rpc.on('tasks.deleted', ({ id }) => {
        set((state) => ({ tasks: state.tasks.filter((each) => each.id !== id) }))
      })
      rpc.on('conversations.deleted', ({ id }) => {
        set((state) => ({ conversations: state.conversations.filter((each) => each.id !== id) }))
      })
      rpc.on('conversations.chatItems', ({ conversationId, items, replaceStage }) => {
        set((state) => {
          const current = state.itemsByConversation[conversationId] ?? []
          const kept = replaceStage ? current.filter((item) => item.stageId !== replaceStage) : current
          return { itemsByConversation: { ...state.itemsByConversation, [conversationId]: mergeItems(kept, items) } }
        })
      })
      rpc.on('browser.handoffChanged', (payload) => {
        set({ handoff: payload })
      })
      rpc.on('conversations.chatDelta', ({ conversationId, itemId, append }) => {
        set((state) => {
          const items = state.itemsByConversation[conversationId]
          if (!items) return state
          return {
            itemsByConversation: {
              ...state.itemsByConversation,
              [conversationId]: items.map((item) =>
                item.id === itemId && (item.kind === 'assistant' || item.kind === 'reasoning')
                  ? { ...item, text: item.text + append }
                  : item
              )
            }
          }
        })
      })

      const [conversations, tasks, recentProjects] = await Promise.all([
        rpc.call('conversations.list', { includeTasks: true, includeDelegates: false }),
        rpc.call('tasks.list', {}).catch(() => []),
        rpc.call('projects.recent', {}).catch(() => [])
      ])
      set({ status: 'connected', rpc, conversations, tasks, recentProjects, activeId: null })
      const first = conversations[0]
      if (first) await get().select(first.id)
    }

    for (let attempt = 0; attempt < attempts; attempt++) {
      const endpoint = await resolveEndpoint().catch(() => null)
      if (!endpoint) {
        if (attempt < attempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          continue
        }
        set({ status: 'demo' })
        return
      }
      try {
        await open(endpoint)
        return
      } catch (error) {
        if (attempt < attempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          continue
        }
        set({ status: 'error', error: error instanceof Error ? error.message : String(error) })
      }
    }
  },

  create: async (projectPaths, text, options) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const primary = projectPaths[0]
    if (!primary) throw new Error('缺少项目路径')
    const created = await rpc.call('conversations.create', {
      agent: options.agent,
      projectPaths,
      allowBypass: options.permissionMode === 'bypass',
      ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      ...(options.model ? { model: options.model } : {})
    })
    set((state) => ({
      conversations: [created, ...state.conversations.filter((each) => each.id !== created.id)],
      recentProjects: state.recentProjects.includes(primary) ? state.recentProjects : [primary, ...state.recentProjects]
    }))
    await get().select(created.id)
    await rpc.call('conversations.send', { id: created.id, text })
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
        ...(options.model ? { model: options.model } : {})
      }
    })
    const started = await rpc.call('tasks.start', {
      id: task.id,
      allowBypass: options.permissionMode === 'bypass',
      ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      ...(options.model ? { model: options.model } : {})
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

  // A folder just picked joins the recents the draft offers, without a round trip: no RPC keeps it.
  rememberProject: (path) => set((state) => ({
    recentProjects: state.recentProjects.includes(path) ? state.recentProjects : [path, ...state.recentProjects]
  })),

  renameConversation: async (id, title) => {
    const { rpc } = get()
    if (!rpc) throw new Error('core 未连接')
    const renamed = await rpc.call('conversations.rename', { id, title })
    set((state) => ({
      conversations: state.conversations.map((each) => (each.id === renamed.id ? renamed : each))
    }))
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

  removeConversation: (id) => set((state) => {
    const itemsByConversation = { ...state.itemsByConversation }
    delete itemsByConversation[id]
    const pages = { ...state.pages }
    delete pages[id]
    return {
      conversations: state.conversations.filter((each) => each.id !== id),
      itemsByConversation,
      pages,
      activeId: state.activeId === id ? null : state.activeId
    }
  }),

  select: async (id) => {
    const { rpc, activeId } = get()
    if (!rpc) return
    if (activeId && activeId !== id) await rpc.call('conversations.unwatchChat', { id: activeId }).catch(() => {})
    const page = await rpc.call('conversations.watchChat', { id, limit: 200 })
    set((state) => ({
      activeId: id,
      itemsByConversation: { ...state.itemsByConversation, [id]: page.items },
      pages: { ...state.pages, [id]: { before: page.before, truncated: page.truncated ?? Boolean(page.before) } }
    }))
  },

  loadEarlier: async () => {
    const { rpc, activeId, pages } = get()
    if (!rpc || !activeId) return
    const pageToken = pages[activeId]
    if (!pageToken?.before) return
    const page = await rpc.call('conversations.chatItems', { id: activeId, before: pageToken.before, limit: 200 })
    set((state) => ({
      itemsByConversation: {
        ...state.itemsByConversation,
        [activeId]: mergeItems(page.items, state.itemsByConversation[activeId] ?? [])
      },
      pages: {
        ...state.pages,
        [activeId]: { before: page.before, truncated: page.truncated ?? Boolean(page.before) }
      }
    }))
  },

  send: async (text) => {
    const { rpc, activeId } = get()
    if (!rpc || !activeId || !text.trim()) return
    await rpc.call('conversations.send', { id: activeId, text })
  },

  stop: async () => {
    const { rpc, activeId } = get()
    if (!rpc || !activeId) return
    await rpc.call('conversations.stop', { id: activeId })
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

  respond: async (requestId, decision, extra) => {
    const { rpc, activeId } = get()
    if (!rpc || !activeId) return
    await rpc.call('conversations.respond', { id: activeId, requestId, decision, ...extra })
  }
}))

export type ProjectGroup = { id: string; name: string; color: string; chats: RealChat[] }
export type RealChat = {
  id: string
  title: string
  projectId: string
  agent: string
  branch?: string
  state: 'ok' | 'run' | 'wait' | 'idle'
  meta: string
}

const colors = ['var(--accent)', 'var(--project-blue, #2878d4)', 'var(--project-green, #208654)']

const taskStatus: Record<string, string> = {
  pending: '待开始',
  running: '进行中',
  review: '待验收',
  done: '已完成',
  abandoned: '已放弃'
}

export function groupConversations(conversations: Conversation[], tasks: Task[] = []): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>()
  for (const conversation of conversations) {
    const path = conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath
    const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? '草稿'
    const group = groups.get(path) ?? {
      id: path,
      name,
      color: colors[groups.size % colors.length] ?? 'var(--accent)',
      chats: []
    }
    const task = conversation.taskId ? tasks.find((each) => each.id === conversation.taskId) : undefined
    group.chats.push({
      id: conversation.id,
      title: conversation.title,
      projectId: path,
      agent: agentDescriptor(conversation.agent).label,
      state: task?.status === 'review' ? 'wait' : task?.status === 'running' || conversation.starting ? 'run' : conversation.lastTurn?.state === 'completed' ? 'ok' : conversation.lastTurn ? 'wait' : 'idle',
      meta: task ? `任务 · ${taskStatus[task.status] ?? task.status}` : '聊天'
    })
    groups.set(path, group)
  }
  return [...groups.values()]
}
