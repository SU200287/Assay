import {
  backendChoice,
  CHAT_PERMISSION_MODES,
  isAgentKind,
  latestStartedAgent,
  type AgentCliStatus,
  type AgentKind,
  type ChatModel,
  type ChatSettings,
  type Conversation,
  type ModelProvider,
  type RpcConnection
} from '@antumi/protocol'
import { pickProjectFolder, useCore } from '../core/core'
import { openProjectDialog } from './project-dialog'
import { useShell } from './store'
import { mergeStartDefaults, readChatDefaults, rememberChatDefaults, resolveCatalogDefaults } from './chat-defaults'
import { readNewChatDraft } from './new-chat-draft'
import { readDefaultProviders, servingProvidersOf } from './default-providers'
import { chooseLaunchAgent, readyAgentKinds, resolveLaunchPermission } from './launch-defaults'
import { agentPickerErrorText } from '../ui/agent-picker'
import { readAgentCliSnapshot } from '../ui/use-agent-picker'

function draftAgent(value: string | undefined): AgentKind | null {
  return value && isAgentKind(value) ? value : null
}

// Starting the agent behind the empty chat is what makes the first message go out at once. It is
// deliberately not awaited: the page opens first, and a failure is left for the send to report.
const warming = new Set<string>()
function warmAgent(rpc: RpcConnection, id: string, allowBypass: boolean): void {
  if (warming.has(id)) return
  warming.add(id)
  void rpc
    .call('conversations.continue', { id, allowBypass })
    .catch(() => {})
    .finally(() => warming.delete(id))
}

// The agent a new launch takes: the one picked on the draft page, else the one the user started
// last, else the only installed agent. Readiness decides once it is on screen; before that the
// remembered agent opens the page, and the composer shows if it cannot run.
async function launchAgent(
  rpc: RpcConnection,
  core: ReturnType<typeof useCore.getState>
): Promise<{ agent: AgentKind | null; statuses: AgentCliStatus[]; error: string | null }> {
  let statuses: AgentCliStatus[] = []
  let error: string | null = null
  const draft = readNewChatDraft()
  const wanted = draftAgent(draft.agent)
  const latest = latestStartedAgent(core.tasks, core.conversations)
  // The shell already shows core's readiness; reading that answer is what keeps New chat instant.
  // Asking core again can probe every CLI (its check expires), which used to take seconds.
  const known = readAgentCliSnapshot(rpc)
  if (known) {
    statuses = known.statuses
    error = known.error
  } else if (wanted ?? latest) {
    // Readiness has not arrived yet, but the draft or the last chat names an agent. Open on that
    // one now; the composer still shows if it is not ready, and a send would say why.
    return { agent: wanted ?? latest, statuses, error }
  } else {
    try {
      statuses = await rpc.call('system.agentCliStatus', {})
    } catch (reason) {
      error = agentPickerErrorText(reason)
    }
  }
  const agent = chooseLaunchAgent(statuses, wanted) ?? chooseLaunchAgent(statuses, latest)
  return { agent, statuses, error }
}

async function readProviders(
  rpc: RpcConnection
): Promise<{ providers: ModelProvider[]; error: string | null }> {
  if (!rpc.features.includes('model-providers')) return { providers: [], error: null }
  try {
    return { providers: await rpc.call('modelProviders.list', {}), error: null }
  } catch (reason) {
    return { providers: [], error: agentPickerErrorText(reason) }
  }
}

async function readChatSettings(rpc: RpcConnection): Promise<ChatSettings | null> {
  try {
    return await rpc.call('system.chatSettings', {})
  } catch {
    // An older core keeps its own default rule; the agent's descriptor still resolves a safe mode.
    return null
  }
}

export type ReusableChat = Pick<
  Conversation,
  'projectGroupPath' | 'projectPaths' | 'title' | 'lastTurn' | 'archivedAt' | 'chat'
> & {
  chatOptions?: { permissionMode?: string | null; model?: string | null; effort?: string | null } | null
}

// The empty chat a New chat should open instead of leaving another 新会话 in the sidebar: nothing
// has been sent in it, its agent is not working, it was not archived, and it belongs to the project
// asked for. A warmed agent publishing a state item does not count as a first message, so such a
// chat is still empty.
export function reusableEmptyChat<T extends ReusableChat>(
  conversations: readonly T[],
  target: string | null
): T | undefined {
  return conversations.find((each) => {
    const project = each.projectGroupPath ?? each.projectPaths[0] ?? null
    return (
      project === target &&
      each.title === '新会话' &&
      !each.lastTurn &&
      each.archivedAt == null &&
      each.chat?.turn !== 'running'
    )
  })
}

export type ReusableDraftChat = ReusableChat & {
  agent?: string
  modelProvider?: string | null
  chatOptions?: { permissionMode?: string | null; model?: string | null; effort?: string | null } | null
  starting?: boolean
}

/**
 * 复用的空会话（可能是其他项目早先留下的）需要同步到当前记住的模型和推理强度，
 * 否则选择过的强度只会在当前项目的新会话里出现。
 * Agent 或 Provider 不同时模型名不可通用，交给调用方按原值打开，避免写入无效组合。
 */
export function reusedChatOptionChanges(
  reusable: ReusableDraftChat,
  agent: AgentKind,
  provider: string | null,
  desired: { model: string; effort: string }
): { model?: string; effort?: string } {
  if (reusable.agent && reusable.agent !== agent) return {}
  if ((reusable.modelProvider ?? null) !== provider) return {}
  const changes: { model?: string; effort?: string } = {}
  if (desired.model && desired.model !== (reusable.chatOptions?.model ?? '')) changes.model = desired.model
  if (desired.effort && desired.effort !== (reusable.chatOptions?.effort ?? '')) changes.effort = desired.effort
  return changes
}

// 正在启动的 Agent 会暂时拒绝 setOption，短暂等待后重试；其他错误不阻塞打开会话。
async function applyEmptyChatOption(
  rpc: RpcConnection,
  id: string,
  option: 'model' | 'effort' | 'permissionMode',
  value: string
): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      await rpc.call('conversations.setOption', { id, option, value })
      return
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (attempt < 11 && /starting/i.test(message)) {
        await new Promise((resolve) => setTimeout(resolve, 200))
        continue
      }
      useShell.getState().notify(
        `无法切换空会话的${option === 'model' ? '模型' : option === 'effort' ? '推理强度' : '权限'}：${message}`,
        { tone: 'error' }
      )
      return
    }
  }
}

/**
 * 新聊天草稿页发送失败后再次提交时，复用上次创建但未发出消息的空会话；
 * 必须 Agent、服务商、模型、强度和权限模式全部一致，避免把旧配置带进新发送。
 */
export function reusableDraftChat<T extends ReusableDraftChat>(
  conversations: readonly T[],
  target: {
    project: string
    agent: AgentKind
    model: string | null
    effort: string | null
    permissionMode: string | null
    provider: string | null
  }
): T | undefined {
  return conversations.find((each) => {
    const project = each.projectGroupPath ?? each.projectPaths[0] ?? null
    return (
      project === target.project &&
      each.title === '新会话' &&
      !each.lastTurn &&
      each.archivedAt == null &&
      each.chat?.turn !== 'running' &&
      !each.starting &&
      each.agent === target.agent &&
      (each.modelProvider ?? null) === target.provider &&
      (each.chatOptions?.permissionMode ?? null) === target.permissionMode &&
      (each.chatOptions?.model ?? null) === target.model &&
      (each.chatOptions?.effort ?? null) === target.effort
    )
  })
}

// Creating a chat takes several calls (agent status, catalog), and New chat stays pressable while
// they run. A second press would read the same list and leave another 新会话 behind, so calls wait
// for the one before and then see the chat it opened.
let lastStart: Promise<void> = Promise.resolve()

export function startNewChat(path?: string, options?: { branch?: string | null }): Promise<void> {
  const branch = options?.branch ?? null
  const started = lastStart.then(() => startNewChatOnce(path, branch))
  lastStart = started.catch(() => undefined)
  return started
}

// Opens an ordinary empty conversation. Creating it before the first message keeps the composer,
// project and agent choices on the same page as every later turn; select() is what actually moves
// the shell, so a slow create can never leave the previous conversation on screen.
async function startNewChatOnce(path?: string, branch?: string | null): Promise<void> {
  const core = useCore.getState()
  const shell = useShell.getState()
  let chosenBranch = branch ?? null
  const active = core.activeId ? core.conversations.find((each) => each.id === core.activeId) : undefined
  const activeItems = core.activeId ? (core.itemsByConversation[core.activeId] ?? []) : []
  if (
    !path &&
    active &&
    active.title === '新会话' &&
    !active.lastTurn &&
    active.archivedAt == null &&
    active.chat?.turn !== 'running' &&
    // A warmed agent publishes a state item before anything is sent; it is still an empty chat,
    // so New chat focuses it instead of leaving another 新会话 in the sidebar.
    !activeItems.some((item) => item.kind !== 'state')
  ) {
    if (core.rpc && !active.sessionId && !active.starting) {
      warmAgent(core.rpc, active.id, active.chatOptions?.permissionMode === 'bypass')
    }
    shell.openChat(active.id)
    await core.select(active.id)
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
    return
  }

  const rpc = core.rpc
  if (!rpc) {
    if (path) shell.setDraftProject(path)
    shell.openDraft('chat')
    shell.notify('core 未连接，先在草稿页选择 Agent 和项目。', { tone: 'error' })
    return
  }

  // 这几项互不依赖：并行读取，避免连续往返把打开新会话的时间累加起来。
  const [launch, providerResult, settings] = await Promise.all([
    launchAgent(rpc, core),
    readProviders(rpc),
    readChatSettings(rpc)
  ])
  const { agent, statuses, error: readinessError } = launch
  if (!agent) {
    // No usable agent: hand the choice to the launch surface rather than opening a chat whose
    // first message could never start. The picker shows each agent's disabled reason and setup.
    if (path) shell.setDraftProject(path)
    shell.openDraft('chat')
    const ready = readyAgentKinds(statuses).length
    const reason = readinessError
      ? `无法读取 Agent 状态：${readinessError}`
      : ready === 0
        ? '没有可启动的 Agent。请先在设置中安装并登录一个 Agent。'
        : '有多个 Agent 可用，请先选择本次要用的 Agent。'
    shell.notify(reason, {
      tone: 'error',
      action: {
        label: '打开设置',
        run: () => window.dispatchEvent(new Event('assay:open-settings'))
      }
    })
    return
  }

  // Opening a new chat from a conversation stays in that conversation's project; only from the
  // home page does the draft's project (or the most recent one) decide.
  const activeProject = active?.projectGroupPath ?? active?.projectPaths[0] ?? null
  let target = path ?? activeProject
  if (!target) {
    const preferred = shell.draftProject
    target = core.recentProjects.includes(preferred) ? preferred : core.recentProjects[0] ?? null
  }
  if (!target) {
    const picked = await pickProjectFolder()
    if (!picked) return
    const result = await openProjectDialog({ path: picked, allowBranchSelection: true })
    if (!result) return
    core.rememberProject(result.path)
    target = result.path
    chosenBranch = result.branch
  }
  // 只有新 core 支持在新会话创建时带上起始分支。
  const requestedBranch =
    chosenBranch && rpc.features.includes('conversation-start-branch') ? chosenBranch : null

  if (providerResult.error) {
    shell.notify(`无法读取模型 Provider：${providerResult.error}，将使用本机账号。`, { tone: 'error' })
  }
  const draft = readNewChatDraft()
  const sameDraftAgent = draftAgent(draft.agent) === agent
  // The draft's own provider belongs to the draft's agent; otherwise the saved default is used.
  const pickedProvider = sameDraftAgent && draft.provider ? draft.provider : null
  const preferredProvider = pickedProvider ?? readDefaultProviders()[agent] ?? null
  const provider =
    preferredProvider &&
    servingProvidersOf(providerResult.providers, agent).some((each) => each.id === preferredProvider)
      ? preferredProvider
      : null

  let models: ChatModel[] = []
  try {
    const catalog = await rpc.call('conversations.chatCatalog', {
      agent,
      ...(provider ? { modelProvider: provider } : {})
    })
    models = catalog?.models ?? []
  } catch (reason) {
    shell.notify(`无法读取模型列表：${agentPickerErrorText(reason)}，将使用 Agent 默认模型。`, {
      tone: 'error'
    })
  }

  // The last chat the user actually used wins over the standalone draft page, whose saved choice
  // can be much older and whose empty effort means "never chosen".
  const routeDefaults = readChatDefaults(agent, provider)
  const wanted = mergeStartDefaults(routeDefaults, draft, sameDraftAgent)
  const defaults = resolveCatalogDefaults(wanted, models)
  const model = models.find((each) => each.id === defaults.model)
  const permission = resolveLaunchPermission({
    agent,
    globalDefault: settings?.defaultPermissionMode,
    model,
    backend: backendChoice(settings, agent),
    onProvider: provider !== null
  })
  const draftedMode = sameDraftAgent
    ? CHAT_PERMISSION_MODES.find((mode) => mode === draft.permissionMode)
    : undefined
  // 用户最近一次在输入框里选的权限写入全局默认后优先于旧草稿里残留的权限值；
  // 全局未设置时仍沿用草稿保存的可用模式。
  const permissionMode =
    !settings?.defaultPermissionMode && draftedMode && permission.offered.includes(draftedMode)
      ? draftedMode
      : permission.mode

  // One empty chat per project: switching away and pressing New chat again opens that draft
  // instead of leaving another 新会话 behind. The chat already on screen counts too: pressing a
  // project's own New chat button must focus it rather than add a second empty one.
  // 明确选了另一个分支时不复用旧空会话，让新会话从所选分支开始。
  const reusable = requestedBranch ? undefined : reusableEmptyChat(core.conversations, target)
  if (reusable) {
    // 空会话可能是早先项目留下的旧选择，先同步到刚解析出的模型和推理强度再打开。
    const changes = reusedChatOptionChanges(reusable, agent, provider, defaults)
    if (changes.model) await applyEmptyChatOption(rpc, reusable.id, 'model', changes.model)
    if (changes.effort) await applyEmptyChatOption(rpc, reusable.id, 'effort', changes.effort)
    if (changes.model || changes.effort) rememberChatDefaults(agent, defaults, provider)
    const permissionChanged =
      (reusable.chatOptions?.permissionMode ?? null) !== permissionMode && permission.offered.includes(permissionMode)
    if (permissionChanged) await applyEmptyChatOption(rpc, reusable.id, 'permissionMode', permissionMode)
    if (core.rpc && !reusable.sessionId && !reusable.starting) {
      warmAgent(core.rpc, reusable.id, permissionMode === 'bypass')
    }
    shell.openChat(reusable.id)
    await core.select(reusable.id)
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
    return
  }

  const created = await rpc.call('conversations.create', {
    agent,
    projectPaths: [target],
    allowBypass: permissionMode === 'bypass',
    permissionMode,
    deferStart: true,
    // Open the empty chat now; the model check and worktree/Git preparation run on the first
    // continue. Resolving the project's Git state here made New chat wait a second or more.
    deferWorkspace: true,
    ...(requestedBranch ? { branch: requestedBranch } : {}),
    ...(defaults.model ? { model: defaults.model } : {}),
    ...(defaults.effort ? { effort: defaults.effort } : {}),
    ...(provider ? { modelProvider: provider } : {})
  })
  rememberChatDefaults(agent, defaults, provider)
  useCore.setState((state) => ({
    conversations: [created, ...state.conversations.filter((each) => each.id !== created.id)],
    recentProjects: state.recentProjects.includes(target)
      ? state.recentProjects
      : [target, ...state.recentProjects]
  }))
  // The empty page is already what the user sees; this only gets its agent ready underneath.
  warmAgent(rpc, created.id, permissionMode === 'bypass')
  shell.openChat(created.id)
  await useCore.getState().select(created.id)
  requestAnimationFrame(() => {
    document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
  })
}
