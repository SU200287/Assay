import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  START_HEAD,
  agentDescriptor,
  backendChoice,
  type AgentKind,
  type ChatPermissionMode,
  type ChatSettings,
  type RepoStartOptions,
  type Task
} from '@antumi/protocol'
import { useCore } from '../core/core'
import { AgentPicker } from '../ui/AgentPicker'
import { effectiveEffort, resolveChatModel } from '../ui/agent-picker'
import { readAgentCliSnapshot, useAgentCliStatus, useAgentModels } from '../ui/use-agent-picker'
import { servingProvidersOf } from './default-providers'
import { readyAgentKinds, resolveLaunchPermission } from './launch-defaults'
import { startModeFor, startRefUpdates } from './task-launch-options'
import { useShell } from './store'
import { useModelProviders } from './use-model-providers'
import './task-launch.css'

/**
 * 启动一个待启动任务前的确认：分支起点、依赖是否只能规划、Agent/模型/强度/权限模式。
 * 从草稿创建的任务和任务看板里的待启动任务共用这一层，启动失败只保留原任务，不会重复创建。
 */
export function TaskLaunchDialog({
  taskId,
  onClose,
  onStarted
}: {
  taskId: string
  onClose: () => void
  onStarted?: () => void
}) {
  const rpc = useCore((state) => state.rpc)
  const tasks = useCore((state) => state.tasks)
  const task = tasks.find((each) => each.id === taskId) ?? null
  // The draft's readiness is already on screen; reuse it instead of probing every CLI again.
  const readinessSnapshot = readAgentCliSnapshot(rpc)
  const readiness = useAgentCliStatus(rpc, readinessSnapshot ?? undefined)
  const { providers, loaded: providersLoaded } = useModelProviders()
  const [chatSettings, setChatSettings] = useState<ChatSettings | null>(null)
  const [agent, setAgent] = useState<AgentKind>(task?.agent ?? 'claude')
  const [model, setModel] = useState(task?.launch.model ?? '')
  const [effort, setEffort] = useState(task?.launch.effort ?? '')
  const [provider, setProvider] = useState<string | null>(task?.launch.modelProvider ?? null)
  const [mode, setMode] = useState<ChatPermissionMode>(task?.launch.permissionMode ?? 'plan')
  const [options, setOptions] = useState<RepoStartOptions[]>([])
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [optionsRevision, setOptionsRevision] = useState(0)
  const [fetching, setFetching] = useState<string | null>(null)
  const [starts, setStarts] = useState<Record<string, string | null>>(() =>
    Object.fromEntries((task?.repos ?? []).map((repo) => [repo.path, repo.startRef]))
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const models = useAgentModels(agent, { rpc, modelProvider: provider })
  const selectedModel = resolveChatModel(models.models, model)
  // Name the model the picker actually shows, and drop an effort that model no longer takes.
  const startModel = selectedModel?.id ?? null
  const startEffort = effectiveEffort(selectedModel, effort) || null
  const permission = resolveLaunchPermission({
    agent,
    globalDefault: chatSettings?.defaultPermissionMode,
    model: selectedModel,
    backend: backendChoice(chatSettings, agent),
    onProvider: provider !== null,
    catalogLoading: models.loading
  })
  const dependencies = useMemo(
    () => (task?.dependsOn ?? []).flatMap((id) => tasks.find((each) => each.id === id) ?? []),
    [task?.dependsOn, tasks]
  )
  const persistMode = permission.offered.includes(mode) ? mode : permission.mode
  const startMode = startModeFor(mode, dependencies)
  const planOnly = startMode.planOnly
  const effectiveMode = startMode.mode as ChatPermissionMode
  const launchSupported = rpc?.features.includes('task-launch-options') ?? false
  const startSupported = rpc?.features.includes('task-start') ?? false
  const gitFetchSupported = rpc?.features.includes('git-management') ?? false
  const providersSupported = rpc?.features.includes('model-providers') ?? false

  // The task may arrive after the dialog was asked to open; seed the choices once it does.
  useEffect(() => {
    if (!task) return
    setAgent(task.agent ?? readyAgentKinds(readiness.statuses)[0] ?? 'claude')
    setModel(task.launch.model ?? '')
    setEffort(task.launch.effort ?? '')
    setProvider(task.launch.modelProvider ?? null)
    setMode(task.launch.permissionMode ?? 'plan')
    setStarts(Object.fromEntries(task.repos.map((repo) => [repo.path, repo.startRef])))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id])

  useEffect(() => {
    if (!rpc) return
    let live = true
    void rpc.call('system.chatSettings', {}).then(
      (settings) => {
        if (live) setChatSettings(settings)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [rpc])

  useEffect(() => {
    if (!permission.offered.includes(mode)) setMode(permission.mode)
  }, [mode, permission.offered, permission.mode])

  useEffect(() => {
    if (!providersLoaded || !provider || servingProvidersOf(providers, agent).some((each) => each.id === provider)) return
    setProvider(null)
    setModel('')
    setEffort('')
  }, [agent, model, provider, providers, providersLoaded])

  const readyAgents = readyAgentKinds(readiness.statuses)
  useEffect(() => {
    if (task?.agent) return
    if (readyAgents.includes(agent)) return
    const first = readyAgents[0]
    if (first) setAgent(first)
  }, [agent, readiness.statuses, readyAgents, task?.agent])

  const loadStartOptions = useCallback(async () => {
    if (!rpc || !task || !startSupported) return
    setOptionsLoading(true)
    try {
      setOptions(await rpc.call('tasks.startOptions', { id: task.id }))
    } catch {
      // start still works with the default refs; the rows say so.
    } finally {
      setOptionsLoading(false)
    }
  }, [rpc, task?.id, startSupported])

  useEffect(() => {
    void loadStartOptions()
  }, [loadStartOptions, task?.repos, optionsRevision])

  const fetchRemote = async (repoPath: string) => {
    if (!rpc || fetching) return
    setFetching(repoPath)
    setError(null)
    try {
      await rpc.call('git.execute', {
        kind: 'project',
        project: repoPath,
        action: { kind: 'fetch' }
      })
      setOptionsRevision((value) => value + 1)
    } catch (reason) {
      setError(`拉取远端失败：${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setFetching(null)
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // 启动中也不让 Esc 落到看板/聊天，避免把正在创建的任务对话框后面的界面关掉。
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onClose()
    }
    // Bubble phase: an open Agent/Provider picker gets to close itself first.
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  if (!task) return null
  if (!rpc) return null

  const start = async () => {
    if (busy) return
    if (task.status !== 'pending') {
      setError('这个任务已经启动，请在会话或任务看板里继续。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (startSupported) {
        const changed = startRefUpdates(task.repos, starts)
        if (changed.length) {
          await rpc.call('tasks.update', { id: task.id, starts: changed })
        }
      }
      if (launchSupported) {
        await rpc.call('tasks.update', {
          id: task.id,
          agent,
          launch: {
            // 依赖未完成时本次只能规划，但不把用户想用的执行模式覆盖成 plan。
            permissionMode: persistMode,
            model: startModel,
            effort: startEffort,
            ...(providersSupported ? { modelProvider: provider } : {})
          }
        })
      } else if (task.agent !== agent) {
        await rpc.call('tasks.update', { id: task.id, agent })
      }
      const started = await rpc.call('tasks.start', {
        id: task.id,
        allowBypass: effectiveMode === 'bypass',
        ...(launchSupported
          ? {
              permissionMode: effectiveMode,
              model: startModel,
              effort: startEffort,
              ...(providersSupported ? { modelProvider: provider } : {})
            }
          : {})
      })
      useCore.setState((state) => ({
        tasks: [started, ...state.tasks.filter((each) => each.id !== started.id)]
      }))
      if (started.conversationId) {
        // 任务已经启动成功；之后只是打开会话，导航失败不能再显示成“启动失败”。
        try {
          const conversation = await rpc.call('conversations.get', { id: started.conversationId })
          useCore.setState((state) => ({
            conversations: [
              conversation,
              ...state.conversations.filter((each) => each.id !== conversation.id)
            ]
          }))
          useShell.getState().openChat(started.conversationId)
          await useCore.getState().select(started.conversationId)
        } catch (navigationError) {
          useShell
            .getState()
            .notify(
              `任务已启动，但无法打开会话：${navigationError instanceof Error ? navigationError.message : String(navigationError)}`
            )
        }
      }
      onStarted?.()
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const modeLabel = (value: ChatPermissionMode) =>
    agentDescriptor(agent).modes[value]?.label ?? value
  const offeredProviders = servingProvidersOf(providers, agent)
  const startLabel =
    effectiveMode === 'plan'
      ? '开始规划'
      : agentDescriptor(agent).modes[effectiveMode]?.label
        ? `开始（${modeLabel(effectiveMode)}）`
        : '开始任务'

  return createPortal(
    <div
      className="task-launch-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div className="task-launch-dialog" role="dialog" aria-modal="true" aria-label="启动任务">
        <header className="task-launch-head">
          <div>
            <span className="section-label">启动任务</span>
            <h2>{task.title}</h2>
          </div>
          <button type="button" className="icon-btn tiny" aria-label="关闭" disabled={busy} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="task-launch-body">
          <div className="task-launch-row">
            <span className="task-launch-label">Agent / 模型</span>
            <AgentPicker
              value={{ agent, model, effort }}
              rpc={rpc}
              modelProvider={provider}
              readiness={readiness}
              catalog={models}
              onSetup={() => window.dispatchEvent(new Event('assay:open-settings'))}
              disabled={busy || !launchSupported}
              onChange={(next) => {
                if (next.agent !== agent) {
                  setAgent(next.agent)
                  setProvider(null)
                }
                setModel(next.model)
                setEffort(next.effort)
              }}
            />
          </div>
          {providersSupported && launchSupported && offeredProviders.length ? (
            <label className="task-launch-row">
              <span className="task-launch-label">Provider</span>
              <select
                value={provider ?? ''}
                disabled={busy || !providersLoaded}
                onChange={(event) => {
                  setProvider(event.target.value || null)
                  setModel('')
                  setEffort('')
                }}
              >
                <option value="">本机账号</option>
                {offeredProviders.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name} · {each.defaultModel}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {launchSupported ? (
            <label className="task-launch-row">
              <span className="task-launch-label">权限模式</span>
              <select
                value={effectiveMode}
                disabled={busy}
                onChange={(event) => setMode(event.target.value as ChatPermissionMode)}
              >
                {permission.offered.map((value) => (
                  <option key={value} value={value} disabled={planOnly && value !== 'plan'}>
                    {modeLabel(value)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {planOnly ? (
            <p className="task-launch-note">还有未完成的依赖，这次只能先规划，等依赖完成后再执行。</p>
          ) : null}
          {startSupported ? (
            <div className="task-launch-starts">
              <span className="task-launch-label">分支起点</span>
              {task.repos.map((repo) => {
                const option = options.find((each) => each.path === repo.path)
                if (repo.reference) {
                  return (
                    <div className="task-launch-start" key={repo.path}>
                      <span className="mono">{repo.path}</span>
                      <span className="muted">只读参考项目</span>
                    </div>
                  )
                }
                if (repo.branch || repo.start) {
                  return (
                    <div className="task-launch-start" key={repo.path}>
                      <span className="mono">{repo.path}</span>
                      <span className="muted">
                        {repo.start ? `${repo.start.ref} · ${repo.start.commit.slice(0, 7)}` : repo.branch}（已创建）
                      </span>
                    </div>
                  )
                }
                if (!option) {
                  return (
                    <div className="task-launch-start" key={repo.path}>
                      <span className="mono">{repo.path}</span>
                      <span className="muted">
                        {optionsLoading ? '正在读取分支…' : '按默认起点启动'}
                      </span>
                    </div>
                  )
                }
                if (!option.git) {
                  return (
                    <div className="task-launch-start" key={repo.path}>
                      <span className="mono">{repo.path}</span>
                      <span className="muted">不是 git 仓库，将原地运行</span>
                    </div>
                  )
                }
                return (
                  <div className="task-launch-start" key={repo.path}>
                    <span className="mono">{repo.path}</span>
                    <select
                      value={starts[repo.path] ?? ''}
                      disabled={busy}
                      aria-label={`${repo.path} 的分支起点`}
                      onChange={(event) =>
                        setStarts((current) => ({
                          ...current,
                          [repo.path]: event.target.value || null
                        }))
                      }
                    >
                      <option value="">
                        默认：{option.fallback ? option.fallback : 'HEAD'}
                        {option.stacked ? '（来自依赖分支）' : ''}
                      </option>
                      {option.current && option.current !== option.fallback ? (
                        <option value={START_HEAD}>当前分支：{option.current}</option>
                      ) : null}
                      {option.refs.map((ref) => (
                        <option key={ref} value={ref}>
                          {ref}
                        </option>
                      ))}
                    </select>
                    {gitFetchSupported ? (
                      <button
                        type="button"
                        className="btn small ghost"
                        disabled={busy || fetching !== null}
                        title="拉取远端后刷新分支列表"
                        onClick={() => void fetchRemote(repo.path)}
                      >
                        {fetching === repo.path ? '拉取中…' : '拉取远端'}
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}
          {!readyAgents.includes(agent) ? (
            <p className="task-launch-note">当前 Agent 未就绪，请先在设置中安装或登录。</p>
          ) : null}
          {error ? <div className="task-launch-error">{error}</div> : null}
        </div>
        <footer className="task-launch-foot">
          <span className="task-launch-note">启动后会创建或复用工作树；之后可在右栏查看改动和验收。</span>
          <button
            type="button"
            className="btn small ghost"
            disabled={busy}
            onClick={() => {
              useShell.getState().notify('任务未启动，可在任务看板稍后启动')
              onClose()
            }}
          >
            稍后启动
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={
              busy ||
              !readyAgents.includes(agent) ||
              task.status !== 'pending' ||
              models.loading ||
              (startSupported && optionsLoading)
            }
            onClick={() => void start()}
          >
            {busy ? '正在启动…' : startLabel}
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}
