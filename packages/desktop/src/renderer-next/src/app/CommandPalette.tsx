import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnimationEvent as ReactAnimationEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import {
  shortTaskId,
  type ConversationMessageHit,
  type ProjectContentMatch,
  type ProjectFileMatch
} from '@antumi/protocol'
import { useCore } from '../core/core'
import { displayNameOf, useProjectDisplay } from '../core/project-display'
import { useShell } from './store'
import { startNewChat } from './start-new-chat'
import { matchesKeybindingAction } from './keybindings-store'
import { Icon, type IconName } from '../ui/Icon'
import {
  buildPaletteSections,
  paletteRowEffects,
  PALETTE_SETTINGS,
  type ActionCandidate,
  type ConversationCandidate,
  type MessageCandidate,
  type PaletteCommand,
  type PaletteEffect,
  type PaletteRow,
  type TaskCandidate
} from './command-palette-search'
import './command-palette.css'

// 焦点只能落在输入框和结果按钮上；与确认框使用同一套陷阱规则。
const FOCUSABLE = 'input:not([disabled]), button:not([disabled]), [tabindex="0"]'

// 关闭动画的时长与 CSS 保持一致；减少动态效果时直接结束，不等待事件。
const EXIT_FALLBACK_MS = 200

// 文件、内容和消息是远程搜索；延迟让连续输入只发最后一次请求。
const FILE_SEARCH_DELAY_MS = 120
const CONTENT_SEARCH_DELAY_MS = 180
const MESSAGE_SEARCH_DELAY_MS = 220
const MAX_QUERY_LENGTH = 200

type RemoteErrors = { files?: string; content?: string; messages?: string }
type RemoteLoading = { files: boolean; content: boolean; messages: boolean }
type RemoteResult<T> = { key: string; value: T }

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

// 侧栏和结果里显示项目显示名；完整路径留在会话数据里。
function projectLabel(path: string | undefined, names: Readonly<Record<string, string>>): string | null {
  if (!path) return null
  return displayNameOf(names, path)
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()))
}

// Ctrl/Cmd+K: 一个入口跳到会话、任务、文件、消息、设置和常用操作。
// Ctrl/Cmd+J 是 Orca 的 Cmd-J 别名，两条快捷键都打开同一个面板。
export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // 远程结果到达时保持当前高亮；真正换查询时清空，回到第一个可用结果。
  const activeRowIdRef = useRef<string | null>(null)
  // 打开前的焦点：Esc、遮罩或再次按快捷键关闭时还给它。
  const returnFocus = useRef<HTMLElement | null>(null)
  const closingRef = useRef(false)
  const finalizedRef = useRef(false)
  const restoreFocusRef = useRef(true)

  const conversations = useCore((state) => state.conversations)
  const tasks = useCore((state) => state.tasks)
  const projectNames = useProjectDisplay((state) => state.names)
  const activeId = useCore((state) => state.activeId)
  const rpc = useCore((state) => state.rpc)
  const select = useCore((state) => state.select)

  // 结果带着查询与活动会话的 key，慢回复不会把旧结果贴到新查询上。
  const needle = query.trim()
  const remoteKey = `${activeId ?? ''}\u0000${needle}`
  const [fileResults, setFileResults] = useState<RemoteResult<ProjectFileMatch[]>>({ key: '', value: [] })
  const [contentResults, setContentResults] = useState<
    RemoteResult<{ matches: ProjectContentMatch[]; truncated: boolean }>
  >({
    key: '',
    value: { matches: [], truncated: false }
  })
  const [messageResults, setMessageResults] = useState<RemoteResult<ConversationMessageHit[]>>({ key: '', value: [] })
  const [remoteErrors, setRemoteErrors] = useState<RemoteErrors>({})
  const [remoteLoading, setRemoteLoading] = useState<RemoteLoading>({
    files: false,
    content: false,
    messages: false
  })

  // 只清空指定的错误；值本来就空时返回原对象，避免多余渲染。
  const clearRemoteError = (key: keyof RemoteErrors) => {
    setRemoteErrors((state) => (state[key] === undefined ? state : { ...state, [key]: undefined }))
  }

  const finishClose = () => {
    if (finalizedRef.current) return
    finalizedRef.current = true
    closingRef.current = false
    const trigger = returnFocus.current
    returnFocus.current = null
    setOpen(false)
    setClosing(false)
    setQuery('')
    setActive(0)
    setNotice(null)
    if (!restoreFocusRef.current) return
    window.requestAnimationFrame(() => {
      if (trigger && trigger.isConnected && trigger !== document.body) trigger.focus()
    })
  }

  // 选择结果时由 action 自己决定焦点去处，不再把焦点抢回触发点。
  const close = (restoreFocus = true) => {
    if (closingRef.current || finalizedRef.current) return
    restoreFocusRef.current = restoreFocus
    if (prefersReducedMotion()) {
      finishClose()
      return
    }
    closingRef.current = true
    setClosing(true)
  }

  const openPalette = () => {
    finalizedRef.current = false
    closingRef.current = false
    restoreFocusRef.current = true
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setOpen(true)
    setQuery('')
    setActive(0)
    setNotice(null)
    activeRowIdRef.current = null
  }

  // 面板关闭时清空远程结果，避免下次打开闪出上一次的内容。
  useEffect(() => {
    if (open) return
    setFileResults({ key: '', value: [] })
    setContentResults({ key: '', value: { matches: [], truncated: false } })
    setMessageResults({ key: '', value: [] })
    setRemoteErrors({})
    setRemoteLoading({ files: false, content: false, messages: false })
  }, [open])

  // 文件名：只查当前会话自己的项目；没有会话或 core 不支持时在底部说明。
  useEffect(() => {
    if (!open || !needle || !rpc || !activeId) {
      setRemoteLoading((state) => (state.files ? { ...state, files: false } : state))
      clearRemoteError('files')
      return
    }
    if (!rpc.features.includes('file-mentions')) {
      setRemoteLoading((state) => (state.files ? { ...state, files: false } : state))
      clearRemoteError('files')
      return
    }
    let live = true
    clearRemoteError('files')
    setRemoteLoading((state) => ({ ...state, files: true }))
    const timer = window.setTimeout(() => {
      void rpc
        .call('conversations.searchFiles', { id: activeId, query: needle.slice(0, MAX_QUERY_LENGTH) })
        .then((items) => {
          if (live) setFileResults({ key: remoteKey, value: items })
        })
        .catch((reason: unknown) => {
          if (live) setRemoteErrors((state) => ({ ...state, files: errorText(reason) }))
        })
        .finally(() => {
          if (live) setRemoteLoading((state) => ({ ...state, files: false }))
        })
    }, FILE_SEARCH_DELAY_MS)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [open, needle, activeId, rpc, remoteKey])

  // 文件内容：较新的 core 才提供 conversations.searchContent。
  useEffect(() => {
    if (!open || !needle || !rpc || !activeId) {
      setRemoteLoading((state) => (state.content ? { ...state, content: false } : state))
      clearRemoteError('content')
      return
    }
    if (!rpc.features.includes('file-content-search')) {
      setRemoteLoading((state) => (state.content ? { ...state, content: false } : state))
      clearRemoteError('content')
      return
    }
    let live = true
    clearRemoteError('content')
    setRemoteLoading((state) => ({ ...state, content: true }))
    const timer = window.setTimeout(() => {
      void rpc
        .call('conversations.searchContent', { id: activeId, query: needle.slice(0, MAX_QUERY_LENGTH) })
        .then((result) => {
          if (live) setContentResults({ key: remoteKey, value: result })
        })
        .catch((reason: unknown) => {
          if (live) setRemoteErrors((state) => ({ ...state, content: errorText(reason) }))
        })
        .finally(() => {
          if (live) setRemoteLoading((state) => ({ ...state, content: false }))
        })
    }, CONTENT_SEARCH_DELAY_MS)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [open, needle, activeId, rpc, remoteKey])

  // 消息内容：includeTasks 只在 core 能列出任务会话时要求，旧 core 仍能查普通会话。
  useEffect(() => {
    if (!open || !needle || !rpc) {
      setRemoteLoading((state) => (state.messages ? { ...state, messages: false } : state))
      clearRemoteError('messages')
      return
    }
    let live = true
    clearRemoteError('messages')
    setRemoteLoading((state) => ({ ...state, messages: true }))
    const timer = window.setTimeout(() => {
      const query = needle.slice(0, MAX_QUERY_LENGTH)
      const includeTasks = rpc.features.includes('task-conversation-rows') ? { includeTasks: true } : {}
      const run: Promise<ConversationMessageHit[]> = rpc.features.includes('history-search')
        ? rpc.call('conversations.searchHistory', { query, ...includeTasks }).then((result) => result.hits)
        : rpc.call('conversations.search', { query, ...includeTasks }).then((hits) =>
            hits.map((hit): ConversationMessageHit => ({
              conversationId: hit.conversationId,
              stageId: hit.message?.stageId ?? '',
              messageId: hit.message?.ref ?? hit.conversationId,
              itemId: hit.message ? `u:${hit.message.ref}` : null,
              role: hit.message?.role ?? 'user',
              snippet: hit.snippet,
              at: 0
            }))
          )
      void run
        .then((hits) => {
          if (live) setMessageResults({ key: remoteKey, value: hits })
        })
        .catch((reason: unknown) => {
          if (live) setRemoteErrors((state) => ({ ...state, messages: errorText(reason) }))
        })
        .finally(() => {
          if (live) setRemoteLoading((state) => ({ ...state, messages: false }))
        })
    }, MESSAGE_SEARCH_DELAY_MS)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [open, needle, rpc, remoteKey])

  const activeConversation = conversations.find((each) => each.id === activeId)

  // 保留旧面板的全部操作；右侧页签只在当前会话确实有交付页时出现。
  const actions = useMemo<ActionCandidate[]>(() => {
    const list: ActionCandidate[] = [
      {
        id: 'new-chat',
        title: '新建聊天',
        detail: '从空会话开始',
        hint: 'Ctrl N',
        keywords: ['new', 'chat', '新建', '聊天', '会话'],
        command: { type: 'new-chat' }
      },
      {
        id: 'new-task',
        title: '新建任务',
        keywords: ['new', 'task', 'board', '新建', '任务', '看板'],
        command: { type: 'new-task' }
      },
      ...(activeId
        ? [
            {
              id: 'review-guide',
              title: '生成评审导览',
              detail: '按顺序看改动',
              keywords: ['review', 'guide', 'diff', '评审', '导览', '改动'],
              command: { type: 'review-guide' as const, conversationId: activeId }
            }
          ]
        : []),
      {
        id: 'settings',
        title: '打开设置',
        hint: 'Ctrl ,',
        keywords: ['settings', 'preferences', '设置', '偏好', '配置'],
        command: { type: 'open-settings' }
      },
      {
        id: 'theme',
        title: '切换主题',
        detail: '浅色 / 深色',
        keywords: ['theme', 'dark', 'light', '主题', '深色', '浅色'],
        command: { type: 'toggle-theme' }
      },
      {
        id: 'toggle-dock',
        title: '显示 / 隐藏右栏',
        keywords: ['dock', 'panel', '右栏', '显示', '隐藏'],
        command: { type: 'toggle-dock' }
      },
      {
        id: 'task-board',
        title: '打开任务看板',
        keywords: ['board', 'tasks', '看板', '任务'],
        command: { type: 'open-task-board' }
      },
      {
        id: 'dock-turn',
        title: '打开右栏 · 本轮',
        keywords: ['dock', 'turn', '右栏', '本轮'],
        command: { type: 'open-dock-tab', tab: 'turn' }
      },
      {
        id: 'dock-files',
        title: '打开右栏 · 文件',
        keywords: ['dock', 'files', '右栏', '文件'],
        command: { type: 'open-dock-tab', tab: 'files' }
      },
      {
        id: 'dock-git',
        title: '打开右栏 · Git',
        keywords: ['dock', 'git', '右栏'],
        command: { type: 'open-dock-tab', tab: 'git' }
      },
      {
        id: 'dock-terminal',
        title: '打开右栏 · 终端',
        keywords: ['dock', 'terminal', '右栏', '终端'],
        command: { type: 'open-dock-tab', tab: 'terminal' }
      },
      {
        id: 'dock-browser',
        title: '打开右栏 · 浏览器',
        keywords: ['dock', 'browser', '右栏', '浏览器'],
        command: { type: 'open-dock-tab', tab: 'browser' }
      },
      ...(activeConversation?.taskId
        ? [
            {
              id: 'dock-accept',
              title: '打开右栏 · 交付',
              keywords: ['dock', 'accept', 'delivery', '右栏', '交付', '验收'],
              command: { type: 'open-dock-tab' as const, tab: 'accept' as const }
            }
          ]
        : [])
    ]
    return list
  }, [activeId, activeConversation?.taskId])

  const conversationCandidates = useMemo<ConversationCandidate[]>(
    () =>
      conversations
        // 任务会话、群聊成员、例程与委派都有各自的入口，不重复列在会话分组。
        .filter(
          (conversation) =>
            !conversation.taskId &&
            !conversation.discussionId &&
            !conversation.squadRunId &&
            !conversation.routineId &&
            !conversation.parentConversationId &&
            !conversation.channel &&
            !conversation.helperOf
        )
        .map((conversation) => ({
          id: conversation.id,
          title: conversation.title,
          project: projectLabel(
            conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath,
            projectNames
          ),
          updatedAt: conversation.updatedAt,
          archived: conversation.archivedAt != null,
          active: conversation.id === activeId
        })),
    [conversations, activeId, projectNames]
  )

  const taskCandidates = useMemo<TaskCandidate[]>(
    () =>
      tasks.map((task) => ({
        id: task.id,
        title: task.title,
        details: task.details,
        project: projectLabel(task.repos[0]?.path, projectNames),
        status: task.status,
        updatedAt: task.updatedAt,
        conversationId: task.conversationId ?? null,
        shortId: shortTaskId(task.id)
      })),
    [tasks, projectNames]
  )

  // 消息命中带会话标题；任务会话显示任务标题，便于区分同名聊天。
  const messageCandidates = useMemo<MessageCandidate[]>(() => {
    if (messageResults.key !== remoteKey) return []
    const conversationById = new Map(conversations.map((conversation) => [conversation.id, conversation]))
    const taskByConversation = new Map(
      tasks.flatMap((task) => (task.conversationId ? [[task.conversationId, task] as const] : []))
    )
    return messageResults.value.map((hit) => {
      const conversation = conversationById.get(hit.conversationId)
      const task = taskByConversation.get(hit.conversationId)
      return {
        conversationId: hit.conversationId,
        messageId: hit.messageId,
        itemId: hit.itemId,
        title: task?.title ?? conversation?.title ?? '消息',
        snippet: hit.snippet,
        query: needle,
        updatedAt: conversation?.updatedAt ?? 0,
        archived: conversation?.archivedAt != null
      }
    })
  }, [messageResults, remoteKey, conversations, tasks, needle])

  const sections = useMemo(
    () =>
      buildPaletteSections({
        query,
        actions,
        conversations: conversationCandidates,
        tasks: taskCandidates,
        files: fileResults.key === remoteKey ? fileResults.value : [],
        content: contentResults.key === remoteKey ? contentResults.value.matches : [],
        messages: messageCandidates,
        settings: PALETTE_SETTINGS
      }),
    [
      query,
      actions,
      conversationCandidates,
      taskCandidates,
      fileResults,
      contentResults,
      messageCandidates,
      remoteKey
    ]
  )

  const rows = useMemo(() => sections.flatMap((section) => section.items), [sections])
  const rowIndexById = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows])

  const loading =
    Boolean(needle) &&
    (remoteLoading.files || remoteLoading.content || remoteLoading.messages)
  const errors = [remoteErrors.files, remoteErrors.content, remoteErrors.messages].filter(
    (message): message is string => Boolean(message)
  )

  const notes = useMemo(() => {
    if (!needle) return []
    if (!rpc) return ['core 未连接：文件与消息搜索暂不可用']
    const list: string[] = []
    if (!activeId) list.push('打开一个会话后可搜索项目文件')
    else if (!rpc.features.includes('file-mentions')) list.push('当前 core 不支持按文件名搜索')
    if (activeId && !rpc.features.includes('file-content-search')) list.push('当前 core 不支持文件内容搜索')
    if (contentResults.key === remoteKey && contentResults.value.truncated) {
      list.push('内容结果较多，仅显示前一部分')
    }
    return list
  }, [needle, rpc, activeId, contentResults, remoteKey])

  useEffect(() => {
    if (!open) return
    // 结果变化时优先保留当前行；它消失了才回到第一个可用结果。
    const kept = activeRowIdRef.current
      ? rows.findIndex((row) => row.id === activeRowIdRef.current)
      : -1
    const first = rows.findIndex((row) => !row.unavailableReason)
    setActive(kept >= 0 ? kept : first >= 0 ? first : 0)
  }, [rows, open])

  useEffect(() => {
    activeRowIdRef.current = rows[active]?.id ?? null
  }, [active, rows])

  useEffect(() => {
    if (!open) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-command-index="${active}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const runCommand = async (command: PaletteCommand): Promise<void> => {
    const shell = useShell.getState()
    switch (command.type) {
      case 'new-chat':
        try {
          await startNewChat()
        } catch (reason) {
          shell.notify(`新建会话失败：${errorText(reason)}`, { tone: 'error' })
        }
        return
      case 'new-task': {
        const core = useCore.getState()
        const current = core.conversations.find((each) => each.id === core.activeId)
        const project =
          current?.projectGroupPath ??
          current?.projectPaths[0] ??
          (core.recentProjects.includes(shell.draftProject) ? shell.draftProject : undefined) ??
          core.recentProjects[0]
        if (project) shell.setDraftProject(project)
        shell.openDraft('task')
        return
      }
      case 'review-guide': {
        const current = useCore.getState()
        if (!current.rpc) {
          shell.notify('core 未连接，无法生成评审导览', { tone: 'error' })
          return
        }
        try {
          await current.rpc.call('conversations.send', {
            id: command.conversationId,
            queue: true,
            text: '请为当前改动生成一份评审导览：先看哪些文件、每个文件的关键位置（文件:行号）、为什么这样改、风险和需要重点验证的行为。按阅读顺序排列，不要重复 diff 全文。'
          })
        } catch (reason) {
          shell.notify(`生成失败：${errorText(reason)}`, { tone: 'error' })
        }
        return
      }
      case 'open-settings':
        window.dispatchEvent(
          new CustomEvent('assay:open-settings', {
            detail: command.section ? { section: command.section } : {}
          })
        )
        return
      case 'toggle-theme':
        shell.toggleTheme()
        return
      case 'toggle-dock':
        window.dispatchEvent(new Event('assay:toggle-dock'))
        return
      case 'open-dock-tab':
        window.dispatchEvent(
          new CustomEvent('assay:open-dock-tab', { detail: { tab: command.tab } })
        )
        return
      case 'open-task-board':
        shell.setBoardOpen(true)
        return
    }
  }

  const executeEffects = async (effects: readonly PaletteEffect[]): Promise<void> => {
    const shell = useShell.getState()
    for (const effect of effects) {
      switch (effect.type) {
        case 'run-command':
          await runCommand(effect.command)
          break
        case 'open-conversation': {
          const core = useCore.getState()
          shell.openChat(effect.conversationId)
          try {
            await core.select(effect.conversationId)
          } catch (reason) {
            shell.notify(`打开会话失败：${errorText(reason)}`, { tone: 'error' })
          }
          break
        }
        case 'open-task-board':
          shell.setBoardOpen(true)
          break
        case 'open-settings':
          window.dispatchEvent(
            new CustomEvent('assay:open-settings', {
              detail: effect.section ? { section: effect.section } : {}
            })
          )
          break
        case 'open-dock-tab':
          // 刚打开的会话要先渲染一帧，右栏才知道交付页签是否可用。
          await nextFrame()
          window.dispatchEvent(
            new CustomEvent('assay:open-dock-tab', { detail: { tab: effect.tab } })
          )
          break
        case 'find-in-chat':
          // 会话切换完成后再让对话页接收查找请求。
          await nextFrame()
          window.dispatchEvent(
            new CustomEvent('assay:find-in-chat', {
              detail: {
                conversationId: effect.conversationId,
                query: effect.query,
                ...(effect.message ? { message: effect.message } : {})
              }
            })
          )
          break
        case 'reveal-message':
          // 新 core 已经知道命中的条目；切完会话直接定位，不再依赖当前已加载内容。
          await nextFrame()
          useCore.getState().requestReveal(effect.conversationId, effect.itemId)
          break
        case 'open-file':
          window.dispatchEvent(
            new CustomEvent('assay:open-dock-tab', { detail: { tab: 'files' } })
          )
          // 文件面板可能刚被显示，等两帧确保它已挂载并收到打开事件。
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              window.dispatchEvent(
                new CustomEvent('assay:open-file', {
                  detail: {
                    path: effect.path,
                    ...(effect.line !== undefined ? { line: effect.line } : {})
                  }
                })
              )
            })
          })
          break
      }
    }
  }

  const chooseRow = (row: PaletteRow | undefined) => {
    if (!row) return
    // 不可用的结果留在列表里并说明原因，而不是一个点了没反应的按钮。
    if (row.unavailableReason) {
      setNotice(row.unavailableReason)
      return
    }
    const effects = paletteRowEffects(row, query)
    if (effects.length === 0) return
    setNotice(null)
    close(false)
    void executeEffects(effects)
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 打开 / 收起命令面板也走统一注册表，默认保留 Ctrl/Cmd+K 与 Ctrl/Cmd+J 两个别名。
      if (matchesKeybindingAction('command-palette', event)) {
        event.preventDefault()
        if (open) close()
        else openPalette()
        return
      }
      if (!open || closing) return
      if (event.isComposing) return
      if (event.key === 'Escape') {
        // 焦点在别的弹层上时不关闭自己；焦点落到 body（例如点了不可聚焦区域）仍可关闭。
        const activeElement = document.activeElement
        if (activeElement instanceof HTMLElement && activeElement !== document.body) {
          const owner = activeElement.closest('[role="dialog"]')
          if (owner && owner !== panelRef.current) return
        }
        event.preventDefault()
        close()
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive((value) => (rows.length ? (value + 1) % rows.length : 0))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((value) => (rows.length ? (value - 1 + rows.length) % rows.length : 0))
      } else if (event.key === 'Enter') {
        const row = rows[active]
        if (!row) return
        event.preventDefault()
        chooseRow(row)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, closing, rows, active])

  useEffect(() => {
    if (open && !closing) input.current?.focus()
  }, [open, closing])

  useEffect(() => {
    if (!closing) return
    // 动画事件在个别环境可能被吞掉，兜底保证面板一定关闭。
    const timer = window.setTimeout(finishClose, EXIT_FALLBACK_MS)
    return () => window.clearTimeout(timer)
  }, [closing])

  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return
    const panel = panelRef.current
    if (!panel) return
    const focusables = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (!first || !last) {
      event.preventDefault()
      return
    }
    const activeElement = document.activeElement
    if (event.shiftKey) {
      if (activeElement === first || !panel.contains(activeElement)) {
        event.preventDefault()
        last.focus()
      }
    } else if (activeElement === last || !panel.contains(activeElement)) {
      event.preventDefault()
      first.focus()
    }
  }

  const onPanelAnimationEnd = (event: ReactAnimationEvent<HTMLDivElement>) => {
    if (!closing || event.target !== event.currentTarget) return
    if (event.animationName !== 'popup-surface-out') return
    finishClose()
  }

  const rowIcon = (row: PaletteRow): IconName => {
    switch (row.kind) {
      case 'action':
        switch (row.command.type) {
          case 'new-chat':
          case 'new-task':
            return 'plus'
          case 'review-guide':
            return 'spark'
          case 'open-settings':
            return 'gear'
          case 'toggle-theme':
            return 'image'
          case 'toggle-dock':
          case 'open-dock-tab':
            return 'layout'
          case 'open-task-board':
            return 'list'
        }
      case 'conversation':
        return 'users'
      case 'task':
        return 'list'
      case 'file':
      case 'content':
        return 'file'
      case 'message':
        return 'search'
      case 'settings':
        return 'gear'
    }
  }

  if (!open) return null

  const statusText = loading
    ? '正在搜索…'
    : errors.length > 0
      ? `搜索失败：${errors.join('；')}`
      : notes.join('；')

  return (
    <div
      className={`command-backdrop popup-overlay${closing ? ' is-closing' : ''}`}
      role="presentation"
      onMouseDown={(event) => {
        // 只在遮罩本身按下时关闭；面板内拖动选中文字不会误关。
        if (event.target === event.currentTarget) close()
      }}
    >
      <div
        ref={panelRef}
        className={`command-panel popup-surface${closing ? ' is-closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        onKeyDown={trapFocus}
        onAnimationEnd={onPanelAnimationEnd}
      >
        <div className="command-input-row">
          <Icon name="search" size={15} />
          <input
            ref={input}
            value={query}
            onChange={(event) => {
              activeRowIdRef.current = null
              setQuery(event.target.value)
              setActive(0)
              setNotice(null)
            }}
            placeholder="搜索会话、任务、文件、消息、设置或操作…"
            aria-label="搜索会话、任务、文件、消息、设置或操作"
            autoComplete="off"
            spellCheck={false}
          />
          <kbd>Esc</kbd>
        </div>
        {notice ? (
          <div className="command-notice" role="alert">
            {notice}
          </div>
        ) : null}
        {statusText ? (
          <div className={`command-status${errors.length > 0 ? ' is-error' : ''}`} aria-live="polite">
            {statusText}
          </div>
        ) : null}
        <div ref={listRef} className="command-list" role="listbox" aria-label="跳转结果">
          {sections.length === 0 ? (
            <div className="command-empty">
              {loading ? '正在搜索…' : needle ? '没有匹配的结果' : '没有可用的操作'}
            </div>
          ) : (
            sections.map((section) => (
              <section key={section.kind} className="command-section" role="group" aria-label={section.label}>
                <div className="command-section-head">
                  <span>{section.label}</span>
                  <span className="command-count">{section.total}</span>
                </div>
                {section.items.map((row) => {
                  const rowIndex = rowIndexById.get(row.id) ?? 0
                  return (
                    <button
                      key={row.id}
                      type="button"
                      role="option"
                      aria-selected={rowIndex === active}
                      aria-disabled={row.unavailableReason ? true : undefined}
                      data-command-index={rowIndex}
                      className={`command-item${row.unavailableReason ? ' is-unavailable' : ''}`}
                      onMouseEnter={() => setActive(rowIndex)}
                      onClick={() => chooseRow(row)}
                    >
                      <span className="command-icon">
                        <Icon name={rowIcon(row)} size={14} />
                      </span>
                      <span className="command-body">
                        <span className="command-label">{row.title}</span>
                        {row.detail ? <span className="command-detail">{row.detail}</span> : null}
                        {row.unavailableReason ? (
                          <span className="command-unavailable">{row.unavailableReason}</span>
                        ) : null}
                      </span>
                      {row.kind === 'action' && row.hint ? <kbd>{row.hint}</kbd> : null}
                    </button>
                  )
                })}
              </section>
            ))
          )}
        </div>
        <div className="command-foot">
          <span>
            <kbd>↑↓</kbd> 移动
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          <span>
            <kbd>Esc</kbd> 关闭
          </span>
        </div>
      </div>
    </div>
  )
}
