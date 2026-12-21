import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  AGENT_KINDS,
  agentDescriptor,
  backendChoice,
  type AgentKind,
  type ChatModel,
  type ChatPermissionMode,
  type ChatReference,
  looksLikeMultipleQuestions,
  MAX_ATTACHMENT_BYTES,
  type ChatSettings,
  type ProjectFileMatch,
  type SplitPlan,
  type Task
} from '@antumi/protocol'
import { thread } from './demo'
import { useShell } from './store'
import { Icon } from '../ui/Icon'
import { confirmAction } from '../ui/confirm'
import { promptAction } from '../ui/prompt'
import { AgentMark } from '../ui/AgentMark'
import { AgentPicker } from '../ui/AgentPicker'
import { PermissionPicker } from '../ui/PermissionPicker'
import { COMPOSER_PERMISSION_OPTIONS, isComposerPermission } from '../ui/permission-modes'
import { agentPickerErrorText, agentStatusDetail, resolveChatModel, statusByAgent } from '../ui/agent-picker'
import { useAgentCliStatus } from '../ui/use-agent-picker'
import { Sidebar } from '../sidebar/Sidebar'
import { dockResizerRight, dockDragColumns, DOCK_RESIZER_INSET, fitDockWidth, sidebarWidthFor } from './dock-width'
import { Thread } from '../conversation/Thread'
import { RealThread } from '../conversation/RealThread'
import { RealDock } from '../dock/RealDock'
import { conversationRunState, useCore, pickProjectFolder } from '../core/core'
import {
  projectDisplayKey,
  projectDisplayName,
  projectFolderName,
  useProjectDisplay
} from '../core/project-display'
import { Dock } from '../dock/Dock'
import { openBrowserTab } from '../dock/browser-focus'
import { Welcome } from './Welcome'
import { OnboardingDialog } from './OnboardingChecklist'
import { OPEN_ONBOARDING_EVENT } from './onboarding'
import { StatusBar } from './StatusBar'
import { ConnectionNotice } from './ConnectionNotice'
import { AppSkeleton } from './AppSkeleton'
import { RoutinesPanel } from './RoutinesPanel'
import { WorkflowPanel } from './WorkflowPanel'
import { readNewChatDraft, writeNewChatDraft } from './new-chat-draft'
import { reusableDraftChat, startNewChat } from './start-new-chat'
import { TaskLaunchDialog } from './TaskLaunchDialog'
import { openProjectDialog, projectDialogNote } from './project-dialog'
import { referenceExtrasOf, taskImageRefsOf, taskReferencesOf, taskReposOf, taskTitleOf } from './task-draft'
import './task-setup.css'
import { isEditableEventTarget } from './keybindings'
import { matchesKeybindingAction, useKeybindingLabel } from './keybindings-store'
import { readChatDefaults, rememberChatDefaults, resolveCatalogDefaults } from './chat-defaults'
import { readDefaultProviders, servingProvidersOf } from './default-providers'
import { useModelProviders } from './use-model-providers'
import { resolveLaunchPermission, readyAgentKinds } from './launch-defaults'
import { ComposerImages, useComposerImages } from '../conversation/ComposerImages'
import { ComposerFiles, filesFromDrop, uploadFileToConversation } from '../conversation/composer-file-uploads'
import { clearDraft, readDraft, subscribeDraft, writeDraftCaret, writeDraftContent } from '../conversation/composer-draft'
import { SplitPreview } from '../conversation/SplitPreview'
import { draftSplitSource, splitPlanProblem } from '../conversation/split-actions'
import { upsertSplitBatch } from '../conversation/split-cache'
import {
  fileTarget,
  matchConversations,
  matchProjects,
  mentionLabel,
  mentionQuery,
  pathTarget,
  placeMention,
  placeTargets,
  shiftMentions,
  writeMentionedText,
  type MentionTarget
} from '../conversation/composer-content'
import { PASTE_AS_FILE_CHARS, holdPaste, keepHeldPastes, lostPastes } from '../conversation/composer-files'
import './provider-picker.css'
import '../ui/chrome.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'
import { useUpdateFeed } from './update-state'

// App 自身的菜单、抽屉、主题等本地状态变化很频繁；这些重组件各自订阅需要的 store，
// 用 memo 包一层，避免父组件重渲染时连带重画整棵会话树、侧栏和右栏。
const MemoSidebar = memo(Sidebar)
const MemoWelcome = memo(Welcome)
const MemoRealThread = memo(RealThread)
const MemoThread = memo(Thread)
const MemoRealDock = memo(RealDock)
const MemoDock = memo(Dock)
const MemoStatusBar = memo(StatusBar)

const chapters = [
  { label: '定位', target: 'turn-1' },
  { label: '修复', target: 'turn-2' },
  { label: '检查', target: 'turn-3' },
  { label: '复审', target: 'turn-4' },
  { label: '验收', target: 'accept' }
]

function ChapterBar() {
  const setView = useShell((state) => state.setView)
  return (
    <div className="chapter-bar" aria-label="章节">
      {chapters.map((chapter, index) => {
        const live = chapter.target === 'turn-4'
        const todo = chapter.target === 'accept'
        return (
          <span key={chapter.target} className="chapter-item">
            <button
              type="button"
              className={`chapter-link${todo ? ' todo' : live ? ' live' : ' done'}`}
              onClick={() => {
                if (chapter.target === 'accept') setView('accept')
                else document.getElementById(chapter.target)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }}
            >
              {chapter.label}
            </button>
            {index < chapters.length - 1 ? <span className="chapter-sep">›</span> : null}
          </span>
        )
      })}
      <span className="chapter-progress" aria-hidden="true">
        <i />
      </span>
    </div>
  )
}

const NEW_CHAT_DRAFT_ID = '__new-chat__'

type DraftMentionOption = {
  key: string
  label: string
  detail: string
  group: string
  target: MentionTarget
}

function Draft() {
  const openChat = useShell((state) => state.openChat)
  const notify = useShell((state) => state.notify)
  const coreStatus = useCore((state) => state.status)
  const recentProjects = useCore((state) => state.recentProjects)
  const conversations = useCore((state) => state.conversations)
  const createDeferred = useCore((state) => state.createDeferred)
  const tasks = useCore((state) => state.tasks)
  const rememberProject = useCore((state) => state.rememberProject)
  const rpc = useCore((state) => state.rpc)
  const projectNames = useProjectDisplay((state) => state.names)
  const live = coreStatus === 'connected'
  const projectNameOf = (path: string) =>
    projectNames[projectDisplayKey(path)] ?? projectFolderName(path)
  const choices = live
    ? recentProjects.map((path) => ({ id: path, name: projectNameOf(path), sub: path }))
    : [
        { id: '报表服务', name: '报表服务', sub: '横店东磁' },
        { id: 'Assay', name: 'Assay', sub: '本机' },
        { id: '无项目', name: '无项目', sub: '草稿' }
      ]
  const project = useShell((state) => state.draftProject)
  const setProject = useShell((state) => state.setDraftProject)
  // The draft screen unmounts while a chat is open; these values come back with it.
  const draftMode = useShell((state) => state.draftMode)
  const [saved] = useState(readNewChatDraft)
  const [persistedDraft] = useState(() => readDraft(NEW_CHAT_DRAFT_ID))
  const [text, setTextState] = useState(persistedDraft.text || saved.text || '')
  const [references, setReferences] = useState<ChatReference[]>(persistedDraft.references)
  const textRef = useRef(text)
  const referencesRef = useRef(references)
  useEffect(() => {
    textRef.current = text
  }, [text])
  useEffect(() => {
    referencesRef.current = references
  }, [references])
  const setText = useCallback(
    (
      next: string | ((current: string) => string),
      options?: { caret?: number | null; references?: readonly ChatReference[] }
    ) => {
      const current = textRef.current
      const value = typeof next === 'function' ? next(current) : next
      const nextReferences = options?.references
        ? [...options.references]
        : shiftMentions(referencesRef.current, current, value, options?.caret ?? null)
      textRef.current = value
      referencesRef.current = nextReferences
      setTextState(value)
      setReferences(nextReferences)
      writeDraftContent(NEW_CHAT_DRAFT_ID, { text: value, references: nextReferences })
    },
    []
  )
  // 另一个窗口改了同一份新会话草稿：本地为空时载入，避免两边各自丢一半。
  useEffect(
    () =>
      subscribeDraft(NEW_CHAT_DRAFT_ID, (draft) => {
        if (textRef.current !== '' || referencesRef.current.length) return
        textRef.current = draft.text
        referencesRef.current = draft.references
        setTextState(draft.text)
        setReferences(draft.references)
        requestAnimationFrame(() => {
          const element = textareaRef.current
          if (!element) return
          const caret = Math.min(draft.caret ?? draft.text.length, draft.text.length)
          element.setSelectionRange(caret, caret)
        })
        notify('已载入另一个窗口的草稿')
      }),
    [notify]
  )
  const [mode, setMode] = useState<'chat' | 'task'>(draftMode)
  // 任务模式的结构化字段；聊天模式忽略，切回任务时保留，避免误切换丢失。
  const [taskTitle, setTaskTitle] = useState('')
  const [taskExtras, setTaskExtras] = useState<string[]>([])
  const [taskExtraModes, setTaskExtraModes] = useState<Record<string, 'edit' | 'reference'>>({})
  const [taskDependsOn, setTaskDependsOn] = useState<string[]>([])
  const [taskCreateMore, setTaskCreateMore] = useState(false)
  const [taskAutoRun, setTaskAutoRun] = useState(false)
  const [launchTaskId, setLaunchTaskId] = useState<string | null>(null)
  const initialAgent = AGENT_KINDS.find((kind) => kind === saved.agent) ?? 'claude'
  const [agent, setAgent] = useState<AgentKind>(initialAgent)
  // 草稿自己的 Provider 优先（空字符串表示明确选本机账号）；从未选过才沿用旧壳默认值。
  const [provider, setProvider] = useState<string | null>(() => {
    const remembered =
      saved.provider !== undefined ? saved.provider : readDefaultProviders()[initialAgent]
    return typeof remembered === 'string' && remembered ? remembered : null
  })
  const { providers, loaded: providersLoaded, error: providersError } = useModelProviders()
  const [model, setModel] = useState(saved.model ?? '')
  const [effort, setEffort] = useState(saved.effort ?? '')
  const [models, setModels] = useState<ChatModel[]>([])
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [chatSettings, setChatSettings] = useState<ChatSettings | null>(null)
  // 草稿里刚选的权限：等 core 回写 chatSettings 前先本地生效。
  const [permissionDraft, setPermissionDraft] = useState<ChatPermissionMode | null>(null)
  const [permissionSaving, setPermissionSaving] = useState(false)
  const [creating, setCreating] = useState(false)
  // 批量问题拆分预览：分析中 plan 为 null；用户确认前不创建会话、不清草稿。
  const [splitPreview, setSplitPreview] = useState<{
    plan: SplitPlan | null
    loading: boolean
    busy: boolean
    error: string | null
    text: string
    providerId: string | null
  } | null>(null)
  // 正在等待 splitPlan 的请求编号（0 表示没有），取消后立即释放，不让旧请求卡住下一次发送。
  const splitRequestId = useRef(0)
  const splitPendingId = useRef(0)
  const [picking, setPicking] = useState(false)
  const readiness = useAgentCliStatus()
  // 目录请求回来时用它判断“当前选择”，避免闭包里读到上一轮的 model/effort。
  const selection = useRef({ model, effort })
  const {
    images,
    addFiles,
    remove: removeImage,
    retry: retryImage,
    clear: clearImages,
    waitForImages,
    failed: imagesFailed
  } = useComposerImages(rpc, notify, { draftId: NEW_CHAT_DRAFT_ID })
  // 新会话还没有 conversationId，普通文件先留在本地；建好会话后再上传成附件路径。
  const [draftFiles, setDraftFiles] = useState<{ key: string; file: File }[]>([])
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const applySelection = useCallback((next: { model: string; effort: string }) => {
    selection.current = next
    setModel(next.model)
    setEffort(next.effort)
  }, [])
  const openSettings = () => window.dispatchEvent(new Event('assay:open-settings'))
  const readyAgents = readyAgentKinds(readiness.statuses)
  const agentReady = readyAgents.includes(agent)
  const agentStatus = statusByAgent(readiness.statuses).get(agent)
  const agentLabel = agentDescriptor(agent).label
  // Offer only modes this agent and the chosen model can actually run: auto exists only where the
  // model catalog says the model takes it, and bypass only where the agent supports it.
  const launchPermission = resolveLaunchPermission({
    agent,
    globalDefault: chatSettings?.defaultPermissionMode,
    model: resolveChatModel(models, model),
    backend: backendChoice(chatSettings, agent),
    onProvider: provider !== null,
    catalogLoading
  })
  // 新会话按最近一次选择（全局默认）解析；草稿本地选择在等待 core 回写期间先覆盖显示。
  const permissionMode =
    permissionDraft && launchPermission.offered.includes(permissionDraft)
      ? permissionDraft
      : launchPermission.mode
  const permissionLabel =
    COMPOSER_PERMISSION_OPTIONS.find((option) => option.value === permissionMode)?.label ??
    agentDescriptor(agent).modes[permissionMode]?.label ??
    permissionMode
  const permissionChoices = COMPOSER_PERMISSION_OPTIONS.map((option) => {
    const available = launchPermission.offered.includes(option.value)
    return available
      ? { ...option }
      : { ...option, disabled: true, reason: `当前 ${agentLabel} 不支持「${option.label}」` }
  })
  // 其他入口或在设置里改了默认权限后，清掉草稿的临时选择，跟着最新默认显示。
  useEffect(() => {
    setPermissionDraft(null)
  }, [chatSettings?.defaultPermissionMode])
  const fallbackPermissionLabel = launchPermission.fallbackFrom
    ? (agentDescriptor(agent).modes[launchPermission.fallbackFrom]?.label ?? launchPermission.fallbackFrom)
    : null
  const changeDraftPermission = async (next: string) => {
    if (!rpc || creating || !isComposerPermission(next)) return
    setPermissionSaving(true)
    setPermissionDraft(next)
    try {
      const updated = await rpc.call('system.setChatSettings', { defaultPermissionMode: next })
      setChatSettings(updated)
    } catch (error) {
      setPermissionDraft(null)
      notify(`保存默认权限失败：${error instanceof Error ? error.message : String(error)}`, { tone: 'error' })
    } finally {
      setPermissionSaving(false)
    }
  }
  // @ 提及：新会话还没有 conversation，文件用 projects.searchFiles，Agent/小队用草稿版 mentionTargets。
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // 新会话草稿也恢复光标；没有记录时浏览器把光标放在末尾。
  useEffect(() => {
    const caret = persistedDraft.caret
    if (caret === undefined) return
    const frame = requestAnimationFrame(() => {
      const element = textareaRef.current
      if (!element) return
      const at = Math.min(caret, persistedDraft.text.length)
      element.setSelectionRange(at, at)
    })
    return () => cancelAnimationFrame(frame)
  }, [persistedDraft.caret, persistedDraft.text.length])
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null)
  const [mentionFiles, setMentionFiles] = useState<ProjectFileMatch[]>([])
  const [mentionLoading, setMentionLoading] = useState(false)
  const [mentionTargets, setMentionTargets] = useState<{ agents: DraftMentionOption[]; squads: DraftMentionOption[] }>({ agents: [], squads: [] })
  const [mentionIndex, setMentionIndex] = useState(0)

  useEffect(() => {
    if (!mention || !rpc || !project) {
      setMentionFiles([])
      setMentionLoading(false)
      return
    }
    let cancelled = false
    setMentionLoading(true)
    const timer = window.setTimeout(() => {
      void rpc
        .call('projects.searchFiles', { roots: [project], query: mention.query.trim() })
        .then((found) => {
          if (!cancelled) setMentionFiles(found.slice(0, 20))
        })
        .catch(() => {
          if (!cancelled) setMentionFiles([])
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false)
        })
    }, 160)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [mention?.query, mention !== null, rpc, project])

  useEffect(() => {
    if (!mention || !rpc || !rpc.features.includes('draft-mention-targets')) return
    let cancelled = false
    void rpc
      .call('conversations.mentionTargets', {
        permissionMode,
        allowBypass: permissionMode === 'bypass'
      })
      .then((result) => {
        if (cancelled) return
        setMentionTargets({
          agents: result.agents.flatMap((entry) =>
            entry.profileId
              ? [{
                  key: `agent:${entry.profileId}`,
                  label: entry.name,
                  detail: entry.description || agentDescriptor(entry.agent).label,
                  group: 'Agent',
                  target: { kind: 'agent' as const, id: entry.profileId, name: entry.name }
                }]
              : []
          ),
          squads: result.squads.flatMap((entry) =>
            entry.reason === null
              ? [{
                  key: `squad:${entry.squad.id}`,
                  label: entry.squad.name,
                  detail: entry.squad.description ?? '小队',
                  group: '小队',
                  target: { kind: 'squad' as const, id: entry.squad.id, name: entry.squad.name }
                }]
              : []
          )
        })
      })
      .catch(() => {
        if (!cancelled) setMentionTargets({ agents: [], squads: [] })
      })
    return () => {
      cancelled = true
    }
  }, [mention !== null, rpc, permissionMode])

  const mentionOptions = useMemo(() => {
    if (!mention) return []
    const needle = mention.query.trim().toLowerCase()
    const options: DraftMentionOption[] = []
    for (const file of mentionFiles) {
      const target = fileTarget(file, project)
      options.push({
        key: `file:${file.path}`,
        label: mentionLabel(target),
        detail: file.relative,
        group: file.kind === 'directory' ? '文件夹' : '文件',
        target
      })
    }
    for (const path of matchProjects(recentProjects, needle)) {
      options.push({
        key: `project:${path}`,
        label: projectNameOf(path),
        detail: path,
        group: '项目',
        target: { kind: 'project', path, relative: null }
      })
    }
    for (const entry of matchConversations(conversations, needle)) {
      options.push({
        key: `conversation:${entry.id}`,
        label: entry.title || entry.id.slice(0, 8),
        detail: agentDescriptor(entry.agent).label,
        group: '会话',
        target: { kind: 'conversation', id: entry.id, title: entry.title }
      })
    }
    for (const option of [...mentionTargets.agents, ...mentionTargets.squads]) {
      if (needle && !option.label.toLowerCase().includes(needle)) continue
      options.push(option)
    }
    return options.slice(0, 40)
  }, [mention, mentionFiles, project, recentProjects, conversations, mentionTargets, projectNames])

  useEffect(() => {
    setMentionIndex(0)
  }, [mention?.start, mention?.query])

  useEffect(() => {
    setMentionIndex((index) => (index >= mentionOptions.length ? Math.max(0, mentionOptions.length - 1) : index))
  }, [mentionOptions.length])

  const chooseDraftMention = (option: DraftMentionOption) => {
    const range = mention ?? { start: text.length, end: text.length, query: '' }
    const placed = placeMention({ text, mentions: referencesRef.current }, range, option.target)
    setText(placed.value.text, { references: placed.value.mentions, caret: placed.caret })
    setMention(null)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(placed.caret, placed.caret)
    })
  }

  const insertDraftTargets = (targets: readonly MentionTarget[]) => {
    if (!targets.length) return
    const element = textareaRef.current
    const caret = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? caret
    const placed = placeTargets({ text, mentions: referencesRef.current }, caret, end, targets)
    setText(placed.value.text, { references: placed.value.mentions, caret: placed.caret })
    requestAnimationFrame(() => {
      element?.focus()
      element?.setSelectionRange(placed.caret, placed.caret)
    })
  }

  // 新会话页也接受文件：图片加入即上传；聊天会话的普通文件先留着，建好会话后再上传成附件路径。
  const addDraftFiles = (files: readonly File[]) => {
    const pictures = files.filter((file) => file.type.startsWith('image/'))
    const others = files.filter((file) => !file.type.startsWith('image/'))
    if (pictures.length) addFiles(pictures)
    if (!others.length) return
    // 任务的首条消息只保存文字；保留旧的本地路径引用行为。
    if (mode === 'task') {
      const targets: MentionTarget[] = []
      for (const file of others) {
        const source = window.antumi?.pathForFile?.(file)
        if (source) targets.push(pathTarget(source, 'file', project || null))
        else notify(`任务暂不支持没有本地路径的文件：${file.name}`)
      }
      insertDraftTargets(targets)
      return
    }
    const room = 20 - draftFiles.length
    const accepted: { key: string; file: File }[] = []
    for (const file of others) {
      if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
        notify(`文件大小需在 ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB 以内：${file.name}`)
        continue
      }
      if (accepted.length >= room) {
        notify('一次最多添加 20 个文件')
        break
      }
      const duplicate = [...draftFiles, ...accepted].some(
        (entry) => entry.file.name === file.name && entry.file.size === file.size &&
          entry.file.lastModified === file.lastModified
      )
      if (duplicate) {
        notify(`同一个文件已在待发送列表中：${file.name}`)
        continue
      }
      accepted.push({
        key: globalThis.crypto?.randomUUID?.() ?? `${file.name}-${file.size}-${file.lastModified}-${Date.now()}`,
        file
      })
    }
    if (accepted.length) setDraftFiles([...draftFiles, ...accepted])
  }

  // 长粘贴：已有项目时先记成待上传文本，建会话后再落到会话文件；任务模式直接保留原文。
  const saveDraftPastedText = (value: string) => {
    if (mode === 'task' || !project) {
      const element = textareaRef.current
      const caret = element?.selectionStart ?? text.length
      const end = element?.selectionEnd ?? caret
      const next = `${text.slice(0, caret)}${value}${text.slice(end)}`
      setText(next, { caret: caret + value.length })
      return
    }
    insertDraftTargets([holdPaste(value)])
  }

  useEffect(() => {
    if (lostPastes({ text: persistedDraft.text, mentions: persistedDraft.references })) {
      notify('草稿里有一段长粘贴需要重新粘贴一次')
    }
  }, [notify, persistedDraft])

  useEffect(() => {
    if (live && saved.project) setProject(saved.project)
  }, [live, saved.project, setProject])

  useEffect(() => {
    writeNewChatDraft({
      text,
      project,
      mode,
      agent,
      model,
      effort,
      permissionMode,
      provider: provider ?? ''
    })
  }, [text, project, mode, agent, model, effort, permissionMode, provider])

  // core 的默认权限随时可能在设置里改；这里跟随推送，而不是只在打开草稿时读一次。
  useEffect(() => {
    if (!rpc) {
      setChatSettings(null)
      return
    }
    let disposed = false
    void rpc.call('system.chatSettings', {}).then(
      (settings) => {
        if (!disposed) setChatSettings(settings)
      },
      () => {
        // 旧 core 没有这个设置时，仍按 Agent 自己的默认规则启动。
      }
    )
    const stop = rpc.on('system.chatSettingsChanged', ({ settings }) => {
      if (!disposed) setChatSettings(settings)
    })
    return () => {
      disposed = true
      stop()
    }
  }, [rpc])

  useEffect(() => {
    if (!rpc) {
      setModels([])
      setCatalogLoading(false)
      setCatalogError(null)
      return
    }
    let disposed = false
    // 换 Agent/Provider 时先清空列表，避免旧目录在新请求回来前继续可选。
    setModels([])
    setCatalogLoading(true)
    setCatalogError(null)
    void rpc
      .call('conversations.chatCatalog', { agent, ...(provider ? { modelProvider: provider } : {}) })
      .then((catalog) => {
        if (disposed) return
        const next = catalog?.models ?? []
        setModels(next)
        // 目录是唯一依据：记不住的模型回到默认，模型不再支持的强度一并清空。
        applySelection(resolveCatalogDefaults(selection.current, next))
        setCatalogLoading(false)
      })
      .catch((reason: unknown) => {
        if (disposed) return
        // 读取失败就退回 Agent 默认模型；继续带着旧模型会把不存在的名字交给 CLI。
        setModels([])
        applySelection({ model: '', effort: '' })
        setCatalogError(agentPickerErrorText(reason))
        setCatalogLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [rpc, agent, provider, catalogRevision, applySelection])

  // Provider 被删除、失去密钥或不再服务当前 Agent 时，回落到本机账号。
  useEffect(() => {
    if (!providersLoaded || !provider) return
    if (!servingProvidersOf(providers, agent).some((each) => each.id === provider)) {
      setProvider(null)
      const remembered = readChatDefaults(agent, null)
      applySelection({ model: remembered.model ?? '', effort: remembered.effort ?? '' })
    }
  }, [providersLoaded, providers, agent, provider, applySelection])

  // A real project can disappear from recent (or the shell can connect after the draft opened):
  // keep the selection on one that exists.
  useEffect(() => {
    if (!live) return
    if (!recentProjects.includes(project)) setProject(recentProjects[0] ?? '')
  }, [live, recentProjects, project, setProject])

  // A folder picked here joins recents and becomes the draft's project at once.
  const addProject = async () => {
    if (picking) return
    setPicking(true)
    try {
      const path = await pickProjectFolder()
      if (!path) return
      const result = await openProjectDialog({ path })
      if (!result) return
      rememberProject(result.path)
      // 已存在项目的路径大小写/斜杠可能不同，选回最近项目列表里原来那条，效果区才不会跳走。
      const key = projectDisplayKey(result.path)
      const known = useCore.getState().recentProjects.find((each) => projectDisplayKey(each) === key)
      setProject(known ?? result.path)
      notify(`已添加项目：${projectDisplayName(result.path)}${projectDialogNote(result)}`)
    } catch (error) {
      notify(`选择项目失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPicking(false)
    }
  }

  // 附加项目默认只读参考，也可以标为参与开发；主项目仍由上面的项目选择决定。
  const addTaskExtra = async () => {
    if (picking) return
    setPicking(true)
    try {
      const path = await pickProjectFolder()
      if (!path || path === project) return
      rememberProject(path)
      setTaskExtras((current) => (current.includes(path) ? current : [...current, path]))
      setTaskExtraModes((current) => (current[path] ? current : { ...current, [path]: 'reference' }))
    } catch (error) {
      notify(`选择项目失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPicking(false)
    }
  }

  const toggleTaskExtra = (path: string) => {
    setTaskExtras((current) =>
      current.includes(path) ? current.filter((each) => each !== path) : [...current, path]
    )
    setTaskExtraModes((current) => {
      if (!taskExtras.includes(path)) return current[path] ? current : { ...current, [path]: 'reference' }
      const next = { ...current }
      delete next[path]
      return next
    })
  }

  const setTaskExtraMode = (path: string, mode: 'edit' | 'reference') => {
    setTaskExtraModes((current) => ({ ...current, [path]: mode }))
  }

  const toggleTaskDependency = (id: string) => {
    setTaskDependsOn((current) =>
      current.includes(id) ? current.filter((each) => each !== id) : [...current, id]
    )
  }

  useEffect(() => {
    setTaskExtras((current) => current.filter((path) => path !== project))
    setTaskExtraModes((current) => {
      if (!current[project]) return current
      const next = { ...current }
      delete next[project]
      return next
    })
  }, [project])

  // 只创建任务，启动交给确认对话框；创建成功后不再抛错，避免重试时留下第二个任务。
  const createTaskFromDraft = async (
    providerId: string | null,
    body: string,
    imageRefs: readonly { id: string; name: string }[]
  ): Promise<Task> => {
    if (!rpc) throw new Error('core 未连接')
    const title = taskTitleOf(taskTitle, body)
    const repos = taskReposOf(project, taskExtras)
    const references = taskReferencesOf(
      project,
      referenceExtrasOf(taskExtras, taskExtraModes)
    )
    let task = await rpc.call('tasks.create', {
      title,
      ...(body ? { details: body } : {}),
      repos,
      dependsOn: taskDependsOn,
      agent,
      ...(imageRefs.length ? { images: imageRefs.map((image) => ({ id: image.id, name: image.name })) } : {}),
      launch: {
        permissionMode,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(providerId ? { modelProvider: providerId } : {})
      }
    })
    if (references.length && rpc.features.includes('task-references')) {
      task = await rpc
        .call('tasks.update', { id: task.id, references })
        .catch(() => {
          notify('任务已创建，但附加项目没有标成只读；请稍后在看板里调整')
          return task
        })
    } else if (references.length) {
      notify('当前 core 不支持只读参考项目，附加项目会作为普通项目加入')
    }
    if (taskAutoRun && rpc.features.includes('task-auto-run')) {
      task = await rpc
        .call('tasks.update', { id: task.id, autoRun: true })
        .catch(() => {
          notify('任务已创建，但自动运行没有启用；请稍后在看板里设置')
          return task
        })
    }
    useCore.setState((state) => ({
      tasks: [task, ...state.tasks.filter((each) => each.id !== task.id)],
      recentProjects: state.recentProjects.includes(project)
        ? state.recentProjects
        : [project, ...state.recentProjects]
    }))
    return task
  }

  // 清空草稿正文、附件与任务设置；拆分确认和普通发送成功都走这里。
  const resetDraft = (keepTaskSetup: boolean) => {
    clearDraft(NEW_CHAT_DRAFT_ID)
    // 清掉旧版 new-chat-draft 里的正文，避免下次新聊天又从旧快照恢复出已发送的内容。
    writeNewChatDraft({
      text: '',
      project,
      mode,
      agent,
      model,
      effort,
      permissionMode,
      provider: provider ?? ''
    })
    textRef.current = ''
    referencesRef.current = []
    setTextState('')
    setReferences([])
    clearImages()
    setDraftFiles([])
    setTaskTitle('')
    setTaskDependsOn([])
    setTaskAutoRun(false)
    if (!keepTaskSetup) {
      setTaskExtras([])
      setTaskExtraModes({})
      setTaskCreateMore(false)
    }
  }

  const confirmDraftSplit = async () => {
    if (!rpc || !project || !live || !splitPreview?.plan || splitPreview.busy) return
    const preview = splitPreview
    const plan = preview.plan
    if (!plan) return
    const problem = splitPlanProblem(plan)
    if (problem) {
      setSplitPreview((current) => (current ? { ...current, error: problem } : current))
      return
    }
    const source = draftSplitSource({
      agent,
      projectPaths: [project],
      modelProvider: preview.providerId,
      permissionMode,
      model: model || null,
      effort: effort || null,
      allowBypass: permissionMode === 'bypass'
    })
    setSplitPreview((current) => (current ? { ...current, busy: true, error: null } : current))
    try {
      const batch = await rpc.call('conversations.splitApply', {
        ref: crypto.randomUUID(),
        source,
        plan
      })
      upsertSplitBatch(batch)
      rememberChatDefaults(agent, { model, effort }, preview.providerId)
      // 主会话由 core 新建；先同步进列表再打开，避免短暂停在空白页等广播。
      const parent = await rpc.call('conversations.get', { id: batch.parentConversationId }).catch(() => null)
      if (parent) {
        useCore.setState((state) => ({
          conversations: [parent, ...state.conversations.filter((each) => each.id !== parent.id)],
          recentProjects: state.recentProjects.includes(project)
            ? state.recentProjects
            : [project, ...state.recentProjects]
        }))
      }
      resetDraft(false)
      setSplitPreview(null)
      openChat(batch.parentConversationId)
      await useCore.getState().select(batch.parentConversationId).catch(() => {})
      // 会话创建与首条消息发送在 core 后台执行，进度和失败可在主会话上方拆分面板查看。
      notify(
        batch.children.length > 0
          ? `已拆分为 ${batch.children.length} 个会话，正在后台准备`
          : '正在发送到主会话'
      )
    } catch (error) {
      setSplitPreview((current) =>
        current
          ? { ...current, busy: false, error: `拆分失败：${error instanceof Error ? error.message : String(error)}` }
          : current
      )
    }
  }

  const cancelDraftSplit = () => {
    splitRequestId.current += 1
    splitPendingId.current = 0
    setSplitPreview(null)
  }

  const sendDraftWithoutSplit = () => {
    if (splitPendingId.current !== 0) return
    splitRequestId.current += 1
    setSplitPreview(null)
    void send({ skipSplit: true })
  }

  // 请求草稿的拆分计划；返回 preview（需要确认）、send（不拆分/失败回退）或 cancelled（已过期）。
  const runDraftSplitPlan = async (
    textValue: string,
    providerId: string | null
  ): Promise<'preview' | 'send' | 'cancelled'> => {
    if (!rpc) return 'send'
    const requestId = ++splitRequestId.current
    splitPendingId.current = requestId
    setSplitPreview({ plan: null, loading: true, busy: false, error: null, text: textValue, providerId })
    try {
      const source = draftSplitSource({
        agent,
        projectPaths: [project],
        modelProvider: providerId,
        permissionMode,
        model: model || null,
        effort: effort || null,
        allowBypass: permissionMode === 'bypass'
      })
      const plan = await rpc.call('conversations.splitPlan', { source, text: textValue })
      if (splitRequestId.current !== requestId) return 'cancelled'
      if (plan.needsSplit) {
        setSplitPreview({ plan, loading: false, busy: false, error: null, text: textValue, providerId })
        return 'preview'
      }
      setSplitPreview(null)
      return 'send'
    } catch {
      if (splitRequestId.current !== requestId) return 'cancelled'
      // 分类失败或当前 Agent 不支持快速请求：回退常规发送，不阻塞用户。
      setSplitPreview(null)
      return 'send'
    } finally {
      if (splitPendingId.current === requestId) splitPendingId.current = 0
    }
  }

  const refreshDraftSplit = () => {
    if (!splitPreview || splitPreview.loading || splitPreview.busy) return
    void runDraftSplitPlan(splitPreview.text, splitPreview.providerId)
  }

  const send = async (options?: { skipSplit?: boolean }) => {
    if (splitPendingId.current !== 0) return
    // 拆分预览打开时忽略再次发送；“不拆分，直接发送”会带 skipSplit 绕开。
    if (splitPreview && !options?.skipSplit) return
    const body = text.trim()
    // 只有图片也能发送；聊天和已有会话的规则一致。
    if (!body && !images.length && !(mode === 'task' && taskTitle.trim())) {
      notify('先写点什么再发送')
      return
    }
    // 长粘贴的原文只在本次窗口里；重启后不能把占位路径发给 Agent。
    if (lostPastes({ text, mentions: referencesRef.current })) {
      notify('草稿里的长粘贴已失效，请重新粘贴一次')
      return
    }
    if (!live) {
      notify(`已创建聊天（示例）：${project}`)
      setText('')
      clearImages()
      openChat('export')
      return
    }
    if (!project) {
      notify('先选择一个项目；还没有最近项目时，请先在旧界面打开一次')
      return
    }
    if (!rpc) return
    // 没有可启动的 Agent 时不创建会话：草稿页的启动器会说明原因并提供安装入口。
    if (!agentReady) {
      notify(
        readiness.loading
          ? '正在检查 Agent 安装状态，请稍候'
          : `当前 Agent 未就绪：${agentStatusDetail(agentStatus, false)}`
      )
      return
    }
    // 目录还在加载时模型/强度尚未校验，先不把可能失效的组合交给 core。
    if (catalogLoading) {
      notify('正在读取模型列表，请稍候')
      return
    }
    if (imagesFailed) {
      notify('有图片上传失败，请重试或移除后再发送')
      return
    }
    // 只接受当前 Agent 真正可用的 Provider，避免把失效的默认值传给 core。
    const providerId =
      provider && servingProvidersOf(providers, agent).some((each) => each.id === provider) ? provider : null
    // 新会话草稿里的多问题纯文本：先让 core 分类，需要拆分时弹出预览，确认后才创建会话。
    if (
      mode === 'chat' &&
      !options?.skipSplit &&
      rpc.features.includes('conversation-split') &&
      !images.length &&
      draftFiles.length === 0 &&
      referencesRef.current.length === 0 &&
      looksLikeMultipleQuestions(text)
    ) {
      const outcome = await runDraftSplitPlan(text, providerId)
      if (outcome !== 'send') return
    }
    setCreating(true)
    try {
      const imageIds = images.length
        ? await waitForImages(images.map((image) => image.key))
        : []
      const content = { text, mentions: referencesRef.current }
      if (mode === 'task') {
        // 任务只创建，不在这里启动；确认分支/模式后再交给 TaskLaunchDialog。
        const expanded = writeMentionedText(content, agent).text
        const imageRefs = taskImageRefsOf(
          imageIds,
          images.map((image) => ({ attachmentId: image.attachmentId, name: image.file.name }))
        )
        const task = await createTaskFromDraft(providerId, expanded, imageRefs)
        const autoArmed = Boolean(task.autoRun)
        rememberChatDefaults(agent, { model, effort }, providerId)
        resetDraft(taskCreateMore)
        if (autoArmed) {
          notify(`已创建任务：${task.title}，依赖完成后会自动启动`)
          if (taskCreateMore) requestAnimationFrame(() => textareaRef.current?.focus())
        } else if (taskCreateMore) {
          notify(`已创建任务：${task.title}，可以继续写下一条`)
          requestAnimationFrame(() => textareaRef.current?.focus())
        } else {
          setLaunchTaskId(task.id)
        }
        return
      }
      // 先建一个延迟启动的会话，长粘贴才有地方落成文件；再用带引用的正文发送。
      // 上次发送失败留下、配置仍一致的空白新会话直接复用，避免侧栏堆积多个「新会话」。
      const reusable = reusableDraftChat(useCore.getState().conversations, {
        project,
        agent,
        model: model || null,
        effort: effort || null,
        permissionMode,
        provider: providerId
      })
      let id: string
      if (reusable) {
        id = reusable.id
        if (useCore.getState().activeId !== id) await useCore.getState().select(id)
      } else {
        id = await createDeferred([project], {
          agent,
          model: model || undefined,
          effort: effort || undefined,
          permissionMode,
          ...(providerId ? { modelProvider: providerId } : {})
        })
      }
      const kept = await keepHeldPastes(rpc, id, content)
      // 普通文件需要会话 id 才能复制到附件目录；建好延迟会话后加上它们的引用再发送。
      const fileTargets = draftFiles.length
        ? await Promise.all(
            draftFiles.map(({ file }) => uploadFileToConversation(rpc, id, file))
          )
        : []
      const withFiles = fileTargets.length
        ? placeTargets(
            kept.value,
            kept.value.text.length,
            kept.value.text.length,
            fileTargets
          )
        : null
      const expanded = writeMentionedText(withFiles ? withFiles.value : kept.value, agent)
      await rpc.call('conversations.send', {
        id,
        text: expanded.text,
        ...(expanded.references.length ? { references: expanded.references } : {}),
        ...(imageIds.length ? { images: imageIds } : {})
      })
      if (kept.failed) notify('部分长粘贴未能保存为文件，已按原文发送')
      rememberChatDefaults(agent, { model, effort }, providerId)
      resetDraft(false)
      openChat(id)
    } catch (error) {
      notify(`创建失败：${error instanceof Error ? error.message : String(error)}；草稿已保留，可点「新聊天」重试`)
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="draft">
      <div className="draft-inner">
        <section className="draft-intro">
          <div className="draft-kicker">新聊天 / 新任务</div>
          <h2 className="draft-title">今天要做什么？</h2>
          <p className="draft-sub">选一个项目，描述你要完成的工作。Agent 会在真实项目里读代码、跑命令，并在内置浏览器里验证。</p>
          <div className="draft-project-block">
            <div className="section-label">项目</div>
            <div className="draft-projects" role="group" aria-label="选择项目">
              {choices.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  className="project-choice"
                  aria-pressed={project === choice.id}
                  onClick={() => setProject(choice.id)}
                  title={choice.sub}
                >
                  <span>{choice.name}</span>
                  <small>{choice.sub}</small>
                </button>
              ))}
              <button type="button" className="project-choice add" onClick={() => void addProject()} disabled={picking}>
                + 项目
              </button>
            </div>
            {live && choices.length === 0 ? (
              <div className="draft-no-project">
                <p>还没有项目。先选择一个本地文件夹，再开始聊天或任务。</p>
                <button type="button" className="btn primary" onClick={() => void addProject()} disabled={picking}>
                  {picking ? '正在选择…' : '选择项目文件夹'}
                </button>
              </div>
            ) : null}
          </div>
          <div className="draft-facts">
            <div>
              <Icon name="folder" size={13} />
              <span><b>聊天</b> 直接在当前项目继续</span>
            </div>
            <div>
              <Icon name="branch" size={13} />
              <span><b>任务</b> 独立分支，跑完在右栏验收</span>
            </div>
          </div>
        </section>
        <section className="draft-compose">
          <div className="draft-compose-head">
            <div className="section-label">开始</div>
            <div className="draft-mode" role="group" aria-label="聊天还是任务">
              <button type="button" aria-pressed={mode === 'chat'} onClick={() => setMode('chat')}>
                聊天
              </button>
              <button type="button" aria-pressed={mode === 'task'} onClick={() => setMode('task')}>
                任务 · 隔离分支
              </button>
            </div>
          </div>
          <div
            className={`draft-composer${dragging ? ' dragging' : ''}`}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files') || !live || creating) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
              setDragging(true)
            }}
            onDragLeave={(event) => {
              const next = event.relatedTarget
              if (next instanceof Node && event.currentTarget.contains(next)) return
              setDragging(false)
            }}
            onDrop={(event) => {
              setDragging(false)
              const data = event.dataTransfer
              if (!data) return
              const items = [...data.items] as Array<
                DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }
              >
              const hasDirectory = items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)
              if (!hasDirectory && !data.files.length) return
              event.preventDefault()
              if (!live || creating) return
              if (hasDirectory) void filesFromDrop(data).then(addDraftFiles)
              else addDraftFiles([...data.files])
            }}
          >
            <ComposerFiles
              files={draftFiles.map(({ key, file }) => ({
                key,
                file,
                name: file.name,
                status: 'waiting' as const,
                progress: 0,
                error: null,
                attempts: 0,
                fingerprint: null
              }))}
              disabled={creating}
              onRemove={(key) =>
                setDraftFiles((current) => current.filter((entry) => entry.key !== key))
              }
              onRetry={() => {}}
            />
            <ComposerImages
              images={images}
              disabled={creating}
              onRemove={removeImage}
              onRetry={retryImage}
            />
            {mode === 'task' ? (
              <input
                className="draft-task-title"
                value={taskTitle}
                onChange={(event) => setTaskTitle(event.target.value)}
                placeholder="任务标题（可选，默认取正文第一行）"
                aria-label="任务标题"
                maxLength={120}
                disabled={creating}
              />
            ) : null}
            <div className="draft-input-wrap">
              {mention ? (
                <div className="composer-menu draft-mention-menu" role="listbox" aria-label="提及文件、会话或 Agent">
                  <div className="composer-menu-head">
                    <span>提及文件、会话或 Agent</span>
                    <span className="composer-menu-count">
                      {mentionLoading ? '搜索中…' : `${mentionOptions.length} 项`}
                    </span>
                  </div>
                  <div className="composer-menu-list">
                    {mentionOptions.length ? (
                      mentionOptions.map((option, index) => (
                        <button
                          key={option.key}
                          type="button"
                          role="option"
                          aria-selected={index === mentionIndex}
                          className={`composer-menu-item${index === mentionIndex ? ' is-active' : ''}`}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setMentionIndex(index)}
                          onClick={() => chooseDraftMention(option)}
                          title={option.detail}
                        >
                          <Icon name={option.group === '文件夹' || option.group === '项目' ? 'folder' : 'file'} size={12} />
                          <span className="composer-menu-main">
                            <span className="composer-menu-name">
                              <span className="composer-menu-label">{option.label}</span>
                              <span className="composer-menu-arg">{option.group}</span>
                            </span>
                            {option.detail ? <span className="composer-menu-desc">{option.detail}</span> : null}
                          </span>
                        </button>
                      ))
                    ) : (
                      <div className="composer-menu-state">
                        没有匹配的提及{mention.query.trim() ? `：${mention.query.trim()}` : ''}
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
              <AutoGrowTextarea
                ref={textareaRef}
                maxHeight={420}
                value={text}
                onChange={(event) => {
                  const value = event.target.value
                  const caret = event.target.selectionStart
                  setText(value, { caret })
                  setMention(mentionQuery(value, caret, referencesRef.current))
                }}
                onSelect={(event) =>
                  writeDraftCaret(NEW_CHAT_DRAFT_ID, event.currentTarget.selectionStart)
                }
                onKeyDown={(event) => {
                  // An IME uses Enter to pick a candidate; sending here would cut a Chinese word in half.
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  if (mention) {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      setMention(null)
                      return
                    }
                    if (event.key === 'ArrowDown' && mentionOptions.length) {
                      event.preventDefault()
                      setMentionIndex((index) => (index + 1) % mentionOptions.length)
                      return
                    }
                    if (event.key === 'ArrowUp' && mentionOptions.length) {
                      event.preventDefault()
                      setMentionIndex((index) => (index - 1 + mentionOptions.length) % mentionOptions.length)
                      return
                    }
                    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                      event.preventDefault()
                      const option = mentionOptions[mentionIndex]
                      if (option) chooseDraftMention(option)
                      else setMention(null)
                      return
                    }
                  }
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    if (!creating) void send()
                  }
                }}
                onPaste={(event) => {
                  if (!live || creating) return
                  const all = [...(event.clipboardData.files ?? [])]
                  if (all.length) {
                    event.preventDefault()
                    addDraftFiles(all)
                    return
                  }
                  const pasted = event.clipboardData.getData('text/plain')
                  if (pasted.length > PASTE_AS_FILE_CHARS) {
                    event.preventDefault()
                    saveDraftPastedText(pasted)
                  }
                }}
                aria-label="新聊天内容"
                placeholder="描述任务：要改什么，怎么验证；@ 文件、会话或 Agent"
              />
            </div>
            <div className="composer-bar">
              <button
                type="button"
                className="tool-btn"
                title={live ? '添加图片或文件' : '连接 core 后可添加附件'}
                onClick={() => fileInput.current?.click()}
                disabled={!live || creating}
              >
                <Icon name="plus" size={11} />
                图片/文件
              </button>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])]
                  event.target.value = ''
                  if (files.length) addDraftFiles(files)
                }}
              />
              <PermissionPicker
                value={permissionMode}
                label={permissionLabel}
                options={permissionChoices}
                busy={permissionSaving}
                disabled={!live || creating || !rpc}
                onChange={(value) => void changeDraftPermission(value)}
                ariaLabel="新会话默认权限"
                title="新会话默认权限；之后所有项目新开会话都用它"
              />
              <span className="composer-hint">Enter 发送 · Shift+Enter 换行</span>
              <span className="grow" />
              <div className="composer-actions">
                <label className="select-chip agent-select project-select" title="选择项目">
                  <Icon name="folder" size={10} />
                  <select
                    value={project}
                    onChange={(event) => setProject(event.target.value)}
                    aria-label="选择项目"
                    disabled={creating}
                  >
                    {!project ? <option value="">选择项目</option> : null}
                    {choices.map((choice) => (
                      <option key={choice.id} value={choice.id}>
                        {choice.name}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevron" size={10} />
                </label>
                <AgentPicker
                  value={{ agent, model, effort }}
                  rpc={rpc}
                  modelProvider={provider}
                  readiness={readiness}
                  catalog={{
                    models,
                    loading: catalogLoading,
                    error: catalogError,
                    refresh: () => setCatalogRevision((current) => current + 1)
                  }}
                  onSetup={openSettings}
                  disabled={creating}
                  onChange={(next) => {
                    if (next.agent !== agent) {
                      // 换 Agent 时同时换它的默认 Provider，并取该组合上次用过的模型/强度。
                      const stored = readDefaultProviders()[next.agent]
                      const nextProvider = typeof stored === 'string' && stored ? stored : null
                      setAgent(next.agent)
                      setProvider(nextProvider)
                                      const remembered = readChatDefaults(next.agent, nextProvider)
                      applySelection({
                        model: remembered.model ?? '',
                        effort: remembered.effort ?? ''
                      })
                      return
                    }
                    applySelection({ model: next.model, effort: next.effort })
                  }}
                />
                {live && rpc?.features.includes('model-providers') && agentDescriptor(agent).capabilities.modelProviders.length > 0 ? (
                  <label className="select-chip agent-select provider-select" title="Provider 随会话保存在 core">
                    <select
                      value={provider ?? ''}
                      onChange={(event) => {
                        // 不同 Provider 的模型列表不同，换 Provider 后回到该组合自己的默认模型。
                        const nextProvider = event.target.value || null
                        setProvider(nextProvider)
                                          const remembered = readChatDefaults(agent, nextProvider)
                        applySelection({
                          model: remembered.model ?? '',
                          effort: remembered.effort ?? ''
                        })
                      }}
                      aria-label="选择模型 Provider"
                      disabled={!providersLoaded || creating}
                    >
                      <option value="">本机账号</option>
                      {servingProvidersOf(providers, agent).map((each) => (
                        <option key={each.id} value={each.id}>
                          {each.name} · {each.defaultModel}
                        </option>
                      ))}
                    </select>
                    <Icon name="chevron" size={10} />
                  </label>
                ) : null}
                <button
                  type="button"
                  className="send"
                  aria-label="发送"
                  onClick={() => void send()}
                  disabled={creating || (live && (!agentReady || catalogLoading))}
                >
                  <Icon name="send" size={14} />
                </button>
              </div>
            </div>
          </div>
          {mode === 'task' ? (
            <details className="draft-task-setup">
              <summary>
                任务设置
                <span>
                  {taskExtras.length ? ` · ${taskExtras.length} 个附加项目` : ''}
                  {taskDependsOn.length ? ` · ${taskDependsOn.length} 个依赖` : ''}
                </span>
              </summary>
              <div className="draft-task-setup-row">
                <span className="draft-task-setup-label">附加项目</span>
                <div className="draft-task-chips">
                  {recentProjects
                    .filter((path) => path !== project)
                    .map((path) => (
                      <button
                        key={path}
                        type="button"
                        className="draft-task-chip"
                        aria-pressed={taskExtras.includes(path)}
                        title={path}
                        onClick={() => toggleTaskExtra(path)}
                      >
                        {projectNameOf(path)}
                      </button>
                    ))}
                  <button type="button" className="draft-task-chip add" onClick={() => void addTaskExtra()} disabled={picking}>
                    + 文件夹
                  </button>
                </div>
              </div>
              {taskExtras.length ? (
                <div className="draft-task-extra-modes">
                  {taskExtras.map((path) => (
                    <label key={path} className="draft-task-extra-mode">
                      <span title={path}>{projectNameOf(path)}</span>
                      <select
                        value={taskExtraModes[path] ?? 'reference'}
                        onChange={(event) =>
                          setTaskExtraMode(path, event.target.value === 'edit' ? 'edit' : 'reference')
                        }
                        aria-label={`${projectNameOf(path)} 的参与方式`}
                      >
                        <option value="reference">只读参考</option>
                        <option value="edit">参与开发</option>
                      </select>
                    </label>
                  ))}
                </div>
              ) : null}
              <div className="draft-task-setup-row">
                <span className="draft-task-setup-label">依赖任务</span>
                <div className="draft-task-chips">
                  {tasks
                    .filter((task) => task.status !== 'done' && task.status !== 'abandoned')
                    .map((task) => (
                      <button
                        key={task.id}
                        type="button"
                        className="draft-task-chip"
                        aria-pressed={taskDependsOn.includes(task.id)}
                        title={task.title}
                        onClick={() => toggleTaskDependency(task.id)}
                      >
                        {task.title}
                      </button>
                    ))}
                  {!tasks.some((task) => task.status !== 'done' && task.status !== 'abandoned') ? (
                    <span className="draft-task-empty">还没有可依赖的任务</span>
                  ) : null}
                </div>
              </div>
              <label className="draft-task-create-more">
                <input
                  type="checkbox"
                  checked={taskCreateMore}
                  onChange={(event) => setTaskCreateMore(event.target.checked)}
                />
                创建后继续建下一个（保留项目、附加项目和 Agent）
              </label>
              {rpc?.features.includes('task-auto-run') ? (
                <label className="draft-task-create-more">
                  <input
                    type="checkbox"
                    checked={taskAutoRun}
                    onChange={(event) => setTaskAutoRun(event.target.checked)}
                  />
                  依赖完成后自动启动；没有依赖时创建后立即开始
                </label>
              ) : null}
            </details>
          ) : null}
          {live && !agentReady ? (
            <p className="draft-launch-note" data-tone="warn">
              {readiness.loading
                ? '正在检查 Agent 安装状态…'
                : `当前 Agent 未就绪：${agentStatusDetail(agentStatus, false)}`}
              <button type="button" onClick={openSettings}>
                打开设置
              </button>
            </p>
          ) : null}
          {live && catalogError ? (
            <p className="draft-launch-note" data-tone="warn">
              无法读取模型列表：{catalogError}，将使用 Agent 默认模型。
              <button type="button" onClick={() => setCatalogRevision((current) => current + 1)}>
                重试
              </button>
            </p>
          ) : null}
          {live && providersError && agentDescriptor(agent).capabilities.modelProviders.length > 0 ? (
            <p className="draft-launch-note" data-tone="warn">
              无法读取模型 Provider：{providersError}，将使用本机账号。
            </p>
          ) : null}
          {live && fallbackPermissionLabel ? (
            <p className="draft-launch-note" data-tone="warn">
              默认权限「{fallbackPermissionLabel}」不受 {agentLabel} 支持，已改用「{permissionLabel}」。
            </p>
          ) : null}
          <p className="draft-hint">
            {mode === 'task'
              ? '发送后创建隔离分支；Agent 停下时，本轮改动和检查会出现在右栏验收。'
              : '发送后创建聊天；项目未运行时，可在输入框上方启动项目并打开内置浏览器。'}
          </p>
        </section>
      </div>
      {launchTaskId ? (
        <TaskLaunchDialog
          taskId={launchTaskId}
          onClose={() => setLaunchTaskId(null)}
          onStarted={() => useShell.getState().setBoardOpen(false)}
        />
      ) : null}
      {splitPreview ? (
        <SplitPreview
          plan={splitPreview.plan}
          loading={splitPreview.loading}
          busy={splitPreview.busy}
          error={splitPreview.error}
          onChange={(plan) => setSplitPreview((current) => (current ? { ...current, plan, error: null } : current))}
          onConfirm={() => void confirmDraftSplit()}
          onSendWithout={sendDraftWithoutSplit}
          onCancel={cancelDraftSplit}
          onRefresh={refreshDraftSplit}
          onSaveProjectBrief={async (briefText, expectedVersion) => {
            if (!rpc) throw new Error('core 未连接')
            const projectPath =
              splitPreview.plan?.projectBrief?.projectPath ??
              splitPreview.plan?.projects[0]?.path ??
              project
            if (!projectPath) throw new Error('没有项目，无法保存项目背景')
            return rpc.call('conversations.splitProjectBriefSave', {
              projectPath,
              text: briefText,
              expectedVersion,
              source: 'split-preview'
            })
          }}
        />
      ) : null}
    </div>
  )
}

export function App() {
  // 应用更新状态由主进程推送；整个壳只订阅一次，右下角卡片、状态栏和设置页共用。
  useUpdateFeed()
  const view = useShell((state) => state.view)
  const draft = useShell((state) => state.draft)
  const theme = useShell((state) => state.theme)
  const palette = useShell((state) => state.palette)
  const sidebarCollapsed = useShell((state) => state.sidebarCollapsed)
  const notify = useShell((state) => state.notify)
  const focusShortcut = useKeybindingLabel('toggle-focus')
  const dockWidth = useShell((state) => state.dockWidth)
  const setDockWidth = useShell((state) => state.setDockWidth)
  const [dockHidden, setDockHidden] = useState(false)
  // 900px 以下右栏不占网格，改为可打开的抽屉；宽窗仍沿用原有的隐藏/拖宽行为。
  const [narrowShell, setNarrowShell] = useState(() => window.innerWidth <= 900)
  const [drawerOpen, setDrawerOpen] = useState(false)
  // 820px 以下侧栏也让出网格，改用与右栏一致的抽屉和触发按钮。
  const [narrowSidebar, setNarrowSidebar] = useState(() => window.innerWidth <= 820)
  const [sidebarDrawerOpen, setSidebarDrawerOpen] = useState(false)
  // 专注模式只隐藏侧栏和右栏，不改会话状态；由快捷键或页头按钮切换。
  const [focusMode, setFocusMode] = useState(false)
  const sidebarTrigger = useRef<HTMLButtonElement>(null)
  const sidebarPreviousFocus = useRef<HTMLElement | null>(null)
  // 开发期自检开关：派发 assay:simulate-render-error 事件可验证错误边界。
  const [simulatedError, setSimulatedError] = useState(false)
  const [headMenu, setHeadMenu] = useState(false)
  const [routinesOpen, setRoutinesOpen] = useState(false)
  const [workflowsOpen, setWorkflowsOpen] = useState(false)
  const [importingDeepseek, setImportingDeepseek] = useState(false)
  const deepseekInputRef = useRef<HTMLInputElement>(null)
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const coreStatus = useCore((state) => state.status)
  const rpc = useCore((state) => state.rpc)
  const coreConversations = useCore((state) => state.conversations)
  const coreActiveId = useCore((state) => state.activeId)
  const handoff = useCore((state) => state.handoff)
  const selectCore = useCore((state) => state.select)
  // A plugin page (or another core-side reveal) asks the shell to bring its tab forward.
  useEffect(() => {
    if (!rpc) return
    return rpc.on('browser.showTab', ({ tabId }) => openBrowserTab(tabId))
  }, [rpc])
  const active = coreStatus === 'connected' ? coreConversations.find((each) => each.id === coreActiveId) : undefined
  const live = Boolean(active)
  const empty = coreStatus === 'connected' && !active && !draft
  const routinesSupported = coreStatus === 'connected' && rpc?.features.includes('routines') === true
  const workflowsSupported = coreStatus === 'connected' && rpc?.features.includes('workflows') === true
  const exportSupported = coreStatus === 'connected' && rpc?.features.includes('session-export') === true
  const deepseekImportSupported = coreStatus === 'connected' && rpc?.features.includes('deepseek-import') === true
  const title = active?.title ?? thread.title
  const agent = active ? agentDescriptor(active.agent).label : thread.agent
  const runState = active ? conversationRunState(active) : null
  const stateText = runState?.label ?? thread.status
  // 运行与等待由 runState 区分；“本轮失败”不能与“等你回答”共用等待色，所以单独取失败色。
  const statusTone = !active
    ? 'ok'
    : runState?.state === 'wait' && active.lastTurn?.state === 'failed'
      ? 'fail'
      : (runState?.state ?? 'idle')
  const projectNames = useProjectDisplay((state) => state.names)
  const projectPath = active ? (active.projectGroupPath ?? active.projectPaths[0] ?? active.workspacePath) : ''
  const projectName = active
    ? (projectNames[projectDisplayKey(projectPath)] ?? (projectFolderName(projectPath) || '项目'))
    : '报表服务'
  const agentKind = active?.agent ?? 'claude'

  // 窄窗侧栏抽屉：打开前记住触发位置，关闭时把焦点还回去，键盘和读屏用户不会迷路。
  const closeSidebarDrawer = (restoreFocus = true) => {
    setSidebarDrawerOpen(false)
    const target = sidebarPreviousFocus.current ?? sidebarTrigger.current
    sidebarPreviousFocus.current = null
    if (!restoreFocus) return
    requestAnimationFrame(() => {
      const fallback = sidebarTrigger.current
      if (target?.isConnected) target.focus()
      else if (fallback?.isConnected) fallback.focus()
    })
  }

  const openSidebarDrawer = () => {
    const focused = document.activeElement
    sidebarPreviousFocus.current = focused instanceof HTMLElement ? focused : null
    // 两个抽屉同一时间只开一个，避免遮罩叠在一起。
    setDrawerOpen(false)
    setSidebarDrawerOpen(true)
  }

  const toggleSidebarDrawer = () => {
    if (sidebarDrawerOpen) closeSidebarDrawer()
    else openSidebarDrawer()
  }

  useEffect(() => {
    // 有上限地等 core 写端点；等不到就进入错误态给出重试，而不是一直占着骨架屏。
    void useCore.getState().connect(30)
  }, [])

  // 窄窗布局随窗口实时切换，不能只在挂载时取一次宽度：拖窄后右栏和侧栏都要立刻让出网格。
  useEffect(() => {
    const apply = () => {
      const shell = window.innerWidth <= 900
      const sidebar = window.innerWidth <= 820
      setNarrowShell(shell)
      setNarrowSidebar(sidebar)
      // 回到宽窗时侧栏重新进入网格，抽屉状态必须一并收起。
      if (!sidebar) setSidebarDrawerOpen(false)
    }
    apply()
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [])

  // 抽屉打开时把焦点移入侧栏，Tab 在侧栏内循环；Escape 关闭并交还触发按钮。
  useEffect(() => {
    if (!sidebarDrawerOpen) return
    const aside = document.getElementById('app-sidebar')
    const focusables = () =>
      [...(aside?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      ) ?? [])].filter(
        (element) => element.getClientRects().length > 0 && element.closest('[inert]') === null
      )
    focusables()[0]?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeSidebarDrawer()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [sidebarDrawerOpen])

  // 在窄窗侧栏里打开另一个会话或进入草稿后，抽屉应当让位给内容。
  // 不把 sidebarDrawerOpen 放进依赖，否则一打开抽屉就会被这里立刻收起。
  useEffect(() => {
    if (sidebarDrawerOpen) closeSidebarDrawer()
  }, [coreActiveId, draft, empty])

  // core 被更新、重启或开发时由 tsx watch 重载，WebSocket 会短暂断开；先自动重连一会儿，
  // 避免每次重启都弹「core 连接失败」。连不上再把壳层切到错误态，让状态栏和连接提示提供重试。
  useEffect(() => {
    if (!rpc) return
    let disposed = false
    void rpc.closed.then(() => {
      if (disposed) return
      useCore.setState({ rpc: null, error: null })
      // core 更新或开发时重启通常几秒内回来；等不到就交给连接提示重试，不再无限重连。
      void useCore.getState().connect(20)
    })
    return () => {
      disposed = true
    }
  }, [rpc])

  // 已连接却没有连接对象：这是重连途中又被 core 重启打断后留下的死状态，
  // 没有 closed 事件再触发，必须在这里补一次重连，否则界面会一直停在旧会话上。
  useEffect(() => {
    if (rpc || coreStatus !== 'connected') return
    void useCore.getState().connect(30)
  }, [rpc, coreStatus])

  useEffect(() => {
    const query = window.matchMedia('(max-width: 900px)')
    const apply = () => {
      setNarrowShell(query.matches)
      // 回到宽窗时收起抽屉，右栏重新交给 dockHidden 控制。
      if (!query.matches) setDrawerOpen(false)
    }
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [])

  useEffect(() => {
    if (!import.meta.env.DEV) return
    const crash = () => setSimulatedError(true)
    window.addEventListener('assay:simulate-render-error', crash)
    return () => window.removeEventListener('assay:simulate-render-error', crash)
  }, [])

  // 草稿和欢迎页没有右栏，避免切回来后抽屉莫名其妙地还开着。
  useEffect(() => {
    if (draft || empty) setDrawerOpen(false)
  }, [draft, empty])

  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawerOpen])

  const toggleDock = () => {
    if (window.innerWidth <= 900) {
      setSidebarDrawerOpen(false)
      setDrawerOpen((open) => !open)
    } else setDockHidden((hidden) => !hidden)
  }

  useEffect(() => {
    const saved = Number(localStorage.getItem('assay.dockWidth'))
    if (Number.isFinite(saved) && saved >= 360) {
      setDockWidth(fitDockWidth(saved, window.innerWidth, sidebarWidthFor(window.innerWidth, useShell.getState().sidebarCollapsed)))
    }
  }, [])

  useEffect(() => {
    // 首次挂载时，上一个 effect 可能刚恢复了保存值，不能再用旧的默认宽度覆盖它。
    if (dockWidth !== useShell.getState().dockWidth) return
    const width = fitDockWidth(dockWidth, window.innerWidth, sidebarWidthFor(window.innerWidth, sidebarCollapsed))
    if (width !== dockWidth) {
      setDockWidth(width)
      return
    }
    document.documentElement.style.setProperty('--dock-width', width + 'px')
    // 拖动窗口边缘时列宽会连续变化；持久化延后到停下来，避免每帧同步写 localStorage。
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem('assay.dockWidth', String(width))
      } catch {
        // 私有窗口或存储被禁用时只影响下次启动的默认宽度。
      }
    }, 160)
    return () => window.clearTimeout(timer)
  }, [dockWidth, sidebarCollapsed])

  useEffect(() => {
    let frame = 0
    const apply = () => {
      frame = 0
      const current = useShell.getState().dockWidth
      const next = fitDockWidth(current, window.innerWidth, sidebarWidthFor(window.innerWidth, useShell.getState().sidebarCollapsed))
      if (next !== current) setDockWidth(next)
    }
    const onResize = () => {
      if (!frame) frame = window.requestAnimationFrame(apply)
    }
    window.addEventListener('resize', onResize)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', onResize)
    }
  }, [setDockWidth])

  const finishResize = useRef<(() => void) | null>(null)
  useEffect(() => () => {
    finishResize.current?.()
  }, [narrowShell, dockHidden, draft, empty, coreStatus])

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || finishResize.current) return
    event.preventDefault()
    const pointerId = event.pointerId
    const startX = event.clientX
    // 网格可能已经为正文压缩了右栏，从分隔条实际位置起拖，避免先走一段空行程。
    const rect = event.currentTarget.getBoundingClientRect()
    const startWidth = window.innerWidth - (rect.left + rect.width / 2) - DOCK_RESIZER_INSET
    // 拖动期间直接改网格列宽和分隔条位置：改 --dock-width 会让整棵树重算样式，每帧几十毫秒。
    const frameElement = event.currentTarget.closest<HTMLElement>('.frame')
    const resizer = event.currentTarget
    let width = dockWidth
    let painted = width
    let frame = 0
    const { cursor, userSelect } = document.body.style
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    // 每帧只预览最后一个位置，避免拖动期间全局更新和同步写入本地存储。
    const paint = () => {
      frame = 0
      if (painted === width) return
      painted = width
      if (frameElement) {
        const sidebarWidth = sidebarWidthFor(window.innerWidth, useShell.getState().sidebarCollapsed)
        frameElement.style.gridTemplateColumns = dockDragColumns(width, window.innerWidth, sidebarWidth)
      }
      resizer.style.right = dockResizerRight(width)
    }
    const update = (clientX: number) => {
      width = fitDockWidth(
        clientX === startX ? dockWidth : startWidth + startX - clientX,
        window.innerWidth,
        sidebarWidthFor(window.innerWidth, useShell.getState().sidebarCollapsed)
      )
    }
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return
      update(next.clientX)
      if (!frame && width !== painted) frame = window.requestAnimationFrame(paint)
    }
    // 失焦、取消或切到窄窗时保留最后位置，松手早于下一帧时也要提交。
    const stop = () => {
      if (frame) window.cancelAnimationFrame(frame)
      width = fitDockWidth(width, window.innerWidth, sidebarWidthFor(window.innerWidth, useShell.getState().sidebarCollapsed))
      paint()
      // 松手后撤销内联覆盖，只在这里同步提交一次 CSS 变量，避免闪回旧宽度。
      const committed = width + 'px'
      if (frameElement) frameElement.style.removeProperty('grid-template-columns')
      resizer.style.removeProperty('right')
      if (document.documentElement.style.getPropertyValue('--dock-width') !== committed) {
        document.documentElement.style.setProperty('--dock-width', committed)
      }
      finishResize.current = null
      document.body.style.cursor = cursor
      document.body.style.userSelect = userSelect
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', stop)
      window.removeEventListener('resize', stop)
      if (width !== useShell.getState().dockWidth) setDockWidth(width)
    }
    const end = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return
      if (next.type === 'pointerup') update(next.clientX)
      stop()
    }
    finishResize.current = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', stop)
    window.addEventListener('resize', stop)
  }

  const copyActiveMarkdown = async () => {
    if (!active) return
    setHeadMenu(false)
    const connection = useCore.getState().rpc
    if (!connection) return
    try {
      const result = await connection.call('conversations.exportMarkdown', { id: active.id })
      await navigator.clipboard.writeText(result.markdown)
      notify(`已复制会话为 Markdown（${result.filename}）`)
    } catch (error) {
      notify(`复制失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const exportActiveLog = async () => {
    if (!active) return
    setHeadMenu(false)
    const connection = useCore.getState().rpc
    if (!connection) return
    try {
      const result = await connection.call('conversations.exportZip', { id: active.id })
      await window.antumi?.revealFile?.([result.path])
      notify(`已导出会话日志：${result.path}`)
    } catch (error) {
      notify(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const importDeepSeekFile = async (file: File) => {
    setHeadMenu(false)
    const path = window.antumi?.pathForFile?.(file)
    if (!path) {
      notify('读不到所选文件的路径；请在桌面应用里选择 DeepSeek 导出的 ZIP 文件')
      return
    }
    const connection = useCore.getState().rpc
    if (!connection) return
    const workspacePath = active && !active.managedWorkspace ? active.projectPaths[0] ?? active.workspacePath : undefined
    setImportingDeepseek(true)
    try {
      const result = await connection.call('deepseekImport.import', { path, ...(workspacePath ? { workspacePath } : {}) })
      const skipped = result.skipped.length > 0
        ? `，跳过 ${result.skipped.length} 个（${result.skipped.slice(0, 2).map((item) => item.reason).join('；')}${result.skipped.length > 2 ? '…' : ''}）`
        : ''
      notify(`已导入 ${result.imported.length} 个 DeepSeek 会话（导出共 ${result.total} 个${result.omitted ? `，较旧的 ${result.omitted} 个超出上限未导入` : ''}${skipped}）`)
      const first = result.imported[0]
      if (first) {
        useShell.getState().openChat(first.id)
        await useCore.getState().select(first.id)
      }
    } catch (error) {
      notify(`导入 DeepSeek 会话失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setImportingDeepseek(false)
    }
  }

  const renameActive = async () => {
    if (!active) return
    setHeadMenu(false)
    const answer = await promptAction({
      title: '重命名聊天',
      label: '聊天名称',
      initial: active.title,
      maxLength: 200,
      confirmLabel: '保存'
    })
    if (answer === null) return
    const title = answer.trim()
    if (!title || title === active.title) return
    if (title.length > 200) {
      notify('标题不能超过 200 个字符')
      return
    }
    try {
      await useCore.getState().renameConversation(active.id, title)
    } catch (error) {
      notify(`重命名失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const deleteActive = async () => {
    if (!active) return
    setHeadMenu(false)
    const confirmed = await confirmAction({
      title: `删除会话「${active.title}」？`,
      description: '聊天记录会从本机删除，正在运行的 Agent 会被停止；删除后无法恢复。',
      confirmLabel: '删除会话',
      danger: true
    })
    if (!confirmed) return
    try {
      await useCore.getState().deleteConversation(active.id)
      const next = useCore.getState().conversations.find((each) => each.archivedAt == null)
      if (next) {
        useShell.getState().openChat(next.id)
        await useCore.getState().select(next.id)
      } else {
        useShell.getState().openDraft()
      }
    } catch (error) {
      notify(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  useEffect(() => {
    const root = document.documentElement
    if (theme) root.dataset.theme = theme
    else delete root.dataset.theme
    root.dataset.palette = palette
  }, [theme, palette])

  // A command that opens a dock tab must also bring a hidden dock back into view.
  useEffect(() => {
    const onOpenTab = () => {
      setSidebarDrawerOpen(false)
      if (window.innerWidth <= 900) setDrawerOpen(true)
      else setDockHidden(false)
    }
    const onToggleDock = () => {
      setSidebarDrawerOpen(false)
      if (window.innerWidth <= 900) setDrawerOpen((open) => !open)
      else setDockHidden((hidden) => !hidden)
    }
    // 右栏开关来自注册表，命令面板的事件入口和键盘入口共用同一套状态切换。
    const onKey = (event: KeyboardEvent) => {
      if (draft || empty) return
      if (isEditableEventTarget(event.target)) return
      if (!matchesKeybindingAction('toggle-dock', event)) return
      event.preventDefault()
      onToggleDock()
    }
    window.addEventListener('assay:open-dock-tab', onOpenTab)
    window.addEventListener('assay:toggle-dock', onToggleDock)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('assay:open-dock-tab', onOpenTab)
      window.removeEventListener('assay:toggle-dock', onToggleDock)
      window.removeEventListener('keydown', onKey)
    }
  }, [draft, empty])

  // 专注模式：在输入框里也允许切换，因为它是全局视图开关，不占用文字输入。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!matchesKeybindingAction('toggle-focus', event)) return
      event.preventDefault()
      setFocusMode((value) => !value)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 新建聊天从统一注册表读取键位；输入框里的同名组合仍留给编辑行为。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!matchesKeybindingAction('new-chat', event)) return
      if (isEditableEventTarget(event.target)) return
      event.preventDefault()
      void startNewChat().catch((error: unknown) => {
        notify(`新建会话失败：${error instanceof Error ? error.message : String(error)}`)
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 工作流运行绑定当前会话；切换聊天或回到草稿时关闭面板，避免在错误的父会话上启动。
  useEffect(() => {
    setWorkflowsOpen(false)
  }, [active?.id, draft])

  useEffect(() => {
    if (!workflowsOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setWorkflowsOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [workflowsOpen])

  // 设置页的“重新打开首次使用引导”只负责派发事件；对话框由 App 统一挂载，正常使用不被阻塞。
  useEffect(() => {
    const open = () => setOnboardingOpen(true)
    window.addEventListener(OPEN_ONBOARDING_EVENT, open)
    return () => window.removeEventListener(OPEN_ONBOARDING_EVENT, open)
  }, [])

  // 放在所有 hooks 之后：开发期自检抛错由外层 AppErrorBoundary 接住。
  if (simulatedError) throw new Error('开发期自检：模拟的渲染错误')
  // 首次连接和断开后的重连都走同一套骨架，避免窗口先闪一下演示内容。
  if (coreStatus === 'connecting') return <AppSkeleton />

  const className = [
    'frame',
    live ? 'live-core' : '',
    draft ? 'drafting' : '',
    empty ? 'empty-home' : '',
    dockHidden ? 'dock-hidden' : '',
    narrowShell ? 'narrow-shell' : '',
    narrowShell && drawerOpen ? 'narrow-dock-open' : '',
    narrowSidebar ? 'narrow-sidebar' : '',
    narrowSidebar && sidebarDrawerOpen ? 'narrow-sidebar-open' : '',
    sidebarCollapsed ? 'sidebar-collapsed' : '',
    focusMode ? 'focus-mode' : ''
  ]
    .filter(Boolean)
    .join(' ')

  // 右栏在宽窗沿用 dockHidden；窄窗只有抽屉打开时才挂载，关闭时完全让出网格。
  const dockVisible = !draft && !empty && (narrowShell ? drawerOpen : !dockHidden)

  return (
    <div className={className} data-view={empty ? 'thread' : live ? 'dock' : view}>
      <MemoSidebar />
      <main className="main" aria-label="聊天">
        {empty ? (
          <MemoWelcome />
        ) : !draft ? (
          <>
            <header className="thread-head">
              <div className="thread-head-title">
                <span className="thread-head-project" title={projectPath || projectName}>
                  {projectName}
                  {live ? null : <span className="thread-head-branch"> · {thread.branch}</span>}
                </span>
                <h1 title={title}>{title}</h1>
              </div>
              <span className="thread-head-agent" data-agent={agentKind}>
                <span
                  className={`agent-avatar tiny${runState?.state === 'run' ? ' is-run' : runState?.state === 'wait' ? ' is-wait' : ''}`}
                  data-agent={agentKind}
                  aria-hidden="true"
                >
                  <AgentMark agent={agentKind} size={11} />
                </span>
                <span className="thread-head-agent-name">{agent}</span>
              </span>
              <div className="head-right">
                {narrowSidebar ? (
                  <button
                    ref={sidebarTrigger}
                    type="button"
                    className="icon-btn sidebar-toggle"
                    title={sidebarDrawerOpen ? '关闭侧栏' : '打开侧栏'}
                    aria-label={sidebarDrawerOpen ? '关闭侧栏' : '打开侧栏'}
                    aria-expanded={sidebarDrawerOpen}
                    aria-controls="app-sidebar"
                    onClick={toggleSidebarDrawer}
                  >
                    <Icon name="list" size={15} />
                  </button>
                ) : null}
                <span className={`status-pill tone-${statusTone}`} role="status" aria-live="polite" title={stateText}>
                  <span className="status-pill-dot" aria-hidden="true" />
                  {stateText}
                </span>
                {active ? (
                  <button
                    type="button"
                    className="icon-btn"
                    title="消息导航"
                    aria-label="消息导航"
                    onClick={() => window.dispatchEvent(new Event('assay:message-nav'))}
                  >
                    <Icon name="list" size={15} />
                  </button>
                ) : null}
                {active ? (
                  <div className="head-menu-wrap">
                    <button
                      type="button"
                      className="icon-btn"
                      title="聊天操作"
                      aria-label="聊天操作"
                      aria-haspopup="menu"
                      aria-expanded={headMenu}
                      onClick={() => setHeadMenu((open) => !open)}
                    >
                      <Icon name="dots" size={15} />
                    </button>
                    {headMenu ? (
                      <div className="chat-menu head-menu" role="menu">
                        {routinesSupported ? (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setHeadMenu(false)
                              setRoutinesOpen(true)
                            }}
                          >
                            例程
                          </button>
                        ) : null}
                        {workflowsSupported ? (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setHeadMenu(false)
                              setWorkflowsOpen(true)
                            }}
                          >
                            工作流
                          </button>
                        ) : null}
                        {exportSupported ? (
                          <>
                            <button type="button" role="menuitem" onClick={() => void copyActiveMarkdown()}>
                              复制为 Markdown
                            </button>
                            <button type="button" role="menuitem" onClick={() => void exportActiveLog()}>
                              导出会话日志（ZIP）
                            </button>
                          </>
                        ) : null}
                        {deepseekImportSupported ? (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={importingDeepseek}
                            onClick={() => {
                              setHeadMenu(false)
                              deepseekInputRef.current?.click()
                            }}
                          >
                            {importingDeepseek ? '正在导入 DeepSeek 会话…' : '导入 DeepSeek 会话（ZIP）'}
                          </button>
                        ) : null}
                        <button type="button" role="menuitem" onClick={() => void renameActive()}>
                          重命名
                        </button>
                        <button type="button" role="menuitem" className="danger" onClick={() => void deleteActive()}>
                          删除
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <input
                  ref={deepseekInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  style={{ display: 'none' }}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (file) void importDeepSeekFile(file)
                  }}
                />
                <button
                  type="button"
                  className={`icon-btn${focusMode ? ' is-active' : ''}`}
                  title={`专注模式（${focusShortcut}）`}
                  aria-label="专注模式"
                  aria-pressed={focusMode}
                  onClick={() => setFocusMode((value) => !value)}
                >
                  <Icon name="focus" size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title={narrowShell ? (drawerOpen ? '关闭右栏' : '打开右栏') : '切换右栏'}
                  aria-label={narrowShell ? (drawerOpen ? '关闭右栏' : '打开右栏') : '切换右栏'}
                  aria-expanded={narrowShell ? drawerOpen : undefined}
                  onClick={toggleDock}
                >
                  <Icon name="layout" size={15} />
                </button>
              </div>
            </header>
            {live ? null : <ChapterBar />}
            {live ? <MemoRealThread /> : <MemoThread />}
          </>
        ) : (
          <Draft />
        )}
      </main>
      {narrowSidebar && sidebarDrawerOpen ? (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="关闭侧栏"
          onClick={() => closeSidebarDrawer()}
        />
      ) : null}
      {narrowShell && drawerOpen && !draft && !empty ? (
        <button
          type="button"
          className="dock-backdrop"
          aria-label="关闭右栏"
          onClick={() => setDrawerOpen(false)}
        />
      ) : null}
      {dockVisible ? live ? <MemoRealDock /> : <MemoDock /> : null}
      {!draft && !empty && !narrowShell && !dockHidden ? (
        <div className="dock-resizer" role="separator" aria-orientation="vertical" aria-label="调整右栏宽度" onPointerDown={startResize} />
      ) : null}
      <MemoStatusBar />
      {/* core 断开或暂时连不上时给出显式状态和重试入口，不能让旧会话看起来仍在执行。 */}
      <ConnectionNotice />
      {narrowSidebar && (draft || empty) ? (
        <button
          ref={sidebarTrigger}
          type="button"
          className="sidebar-fab"
          title={sidebarDrawerOpen ? '关闭侧栏' : '打开侧栏'}
          aria-label={sidebarDrawerOpen ? '关闭侧栏' : '打开侧栏'}
          aria-expanded={sidebarDrawerOpen}
          aria-controls="app-sidebar"
          onClick={toggleSidebarDrawer}
        >
          <Icon name="list" size={14} />
          项目
        </button>
      ) : null}
      {coreStatus === 'error' ? (
        <button type="button" className="status-reconnect" onClick={() => void useCore.getState().connect()}>
          <Icon name="refresh" size={11} />
          重连
        </button>
      ) : null}
      {routinesSupported && (draft || empty) ? (
        <button
          type="button"
          className="routines-launcher"
          aria-haspopup="dialog"
          aria-expanded={routinesOpen}
          onClick={() => setRoutinesOpen(true)}
        >
          <Icon name="refresh" size={13} />
          例程
        </button>
      ) : null}
      {routinesOpen && rpc ? <RoutinesPanel rpc={rpc} onClose={() => setRoutinesOpen(false)} /> : null}
      {workflowsOpen && rpc && active ? (
        <div className="workflow-overlay" role="dialog" aria-modal="true" aria-label="工作流">
          <div className="workflow-card">
            <WorkflowPanel conversationId={active.id} onClose={() => setWorkflowsOpen(false)} />
          </div>
        </div>
      ) : null}
      {handoff && handoff.handoff.state !== 'done' ? (
        <div className="handoff-callout" role="status">
          <strong>需要你填写</strong>
          <span>{handoff.handoff.message ?? handoff.handoff.target?.description ?? '请在浏览器里完成这一步'}</span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              if (handoff.conversationId) {
                // Leave the draft before opening a conversation the handoff belongs to.
                useShell.getState().openChat(handoff.conversationId)
                void selectCore(handoff.conversationId)
              }
              openBrowserTab(handoff.tab.id)
            }}
          >
            打开
          </button>
        </div>
      ) : null}
      {onboardingOpen ? <OnboardingDialog onClose={() => setOnboardingOpen(false)} /> : null}
    </div>
  )
}
