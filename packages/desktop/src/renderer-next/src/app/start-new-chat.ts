import {
  backendChoice,
  CHAT_PERMISSION_MODES,
  isAgentKind,
  latestStartedAgent,
  type AgentCliStatus,
  type AgentKind,
  type ChatModel,
  type ChatSettings,
  type ModelProvider,
  type RpcConnection
} from '@antumi/protocol'
import { pickProjectFolder, useCore } from '../core/core'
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

// Opens an ordinary empty conversation. Creating it before the first message keeps the composer,
// project and agent choices on the same page as every later turn; select() is what actually moves
// the shell, so a slow create can never leave the previous conversation on screen.
export async function startNewChat(path?: string): Promise<void> {
  const core = useCore.getState()
  const shell = useShell.getState()
  const active = core.activeId ? core.conversations.find((each) => each.id === core.activeId) : undefined
  const activeItems = core.activeId ? (core.itemsByConversation[core.activeId] ?? []) : []
  if (
    !path &&
    active &&
    active.title === '新会话' &&
    !active.lastTurn &&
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

  const { agent, statuses, error: readinessError } = await launchAgent(rpc, core)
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
    core.rememberProject(picked)
    target = picked
  }

  // One empty chat per project: switching away and pressing New chat again opens that draft
  // instead of leaving another 新会话 behind. A warmed state item is still an empty chat.
  const reusable = core.conversations.find((each) => {
    const project = each.projectGroupPath ?? each.projectPaths[0] ?? null
    return (
      project === target &&
      each.id !== active?.id &&
      each.title === '新会话' &&
      !each.lastTurn &&
      each.chat?.turn !== 'running'
    )
  })
  if (reusable) {
    if (core.rpc && !reusable.sessionId && !reusable.starting) {
      warmAgent(core.rpc, reusable.id, reusable.chatOptions?.permissionMode === 'bypass')
    }
    shell.openChat(reusable.id)
    await core.select(reusable.id)
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
    return
  }

  const [providerResult, settings] = await Promise.all([readProviders(rpc), readChatSettings(rpc)])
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
  const permissionMode =
    draftedMode && permission.offered.includes(draftedMode) ? draftedMode : permission.mode

  const created = await rpc.call('conversations.create', {
    agent,
    projectPaths: [target],
    allowBypass: permissionMode === 'bypass',
    permissionMode,
    deferStart: true,
    // Open the empty chat now; the model check and worktree/Git preparation run on the first
    // continue. Resolving the project's Git state here made New chat wait a second or more.
    deferWorkspace: true,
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
