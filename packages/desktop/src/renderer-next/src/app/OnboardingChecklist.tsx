import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CHAT_PERMISSION_MODES,
  agentDescriptor,
  type AgentKind,
  type ChatPermissionMode,
  type Conversation,
  type ExternalSession
} from '@antumi/protocol'
import { pickProjectFolder, useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import { isAgentReady } from '../ui/agent-picker'
import { useAgentCliStatus } from '../ui/use-agent-picker'
import { readyAgentKinds } from './launch-defaults'
import { openProjectDialog, projectDialogNote } from './project-dialog'
import { projectDisplayName } from '../core/project-display'
import { PERMISSION_LABEL } from './permission-mode'
import {
  ONBOARDING_STEPS,
  advanceOnboarding,
  goToOnboardingStep,
  isOnboardingStepComplete,
  markPermissionsSeen,
  markThemeChosen,
  onboardingProgress,
  previousOnboardingStep,
  skipOnboarding,
  type OnboardingFacts
} from './onboarding'
import {
  ensureFirstRunOnboarding,
  setOnboardingState,
  updateOnboardingState,
  useOnboardingState
} from './onboarding-store'
import { openSettingsAt } from './settings-deeplink'
import { useShell, type Theme } from './store'
import './onboarding.css'

const THEME_OPTIONS: readonly { value: Theme; label: string }[] = [
  { value: null, label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
]

const sessionKey = (session: ExternalSession): string => `${session.agent}:${session.sessionId}`
const sessionSelectable = (session: ExternalSession): boolean =>
  session.problem === null && session.status !== 'imported'

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function projectPathOf(session: ExternalSession): string {
  return session.projectGroupPath ?? session.cwd
}

function StepStatus({ done, current }: { done: boolean; current: boolean }) {
  if (done) {
    return (
      <span className="onboarding-step-mark done" aria-label="已完成">
        <Icon name="check" size={11} />
      </span>
    )
  }
  return <span className={`onboarding-step-mark${current ? ' current' : ''}`} aria-hidden="true" />
}

export function OnboardingChecklist({
  variant = 'inline',
  onClose
}: {
  variant?: 'inline' | 'dialog'
  onClose?: () => void
}) {
  const state = useOnboardingState()
  const status = useCore((core) => core.status)
  const rpc = useCore((core) => core.rpc)
  const conversations = useCore((core) => core.conversations)
  const tasks = useCore((core) => core.tasks)
  const recentProjects = useCore((core) => core.recentProjects)
  const rememberProject = useCore((core) => core.rememberProject)
  const notify = useShell((shell) => shell.notify)
  const theme = useShell((shell) => shell.theme)
  const setTheme = useShell((shell) => shell.setTheme)
  const readiness = useAgentCliStatus()

  const [picking, setPicking] = useState(false)
  const [installing, setInstalling] = useState<AgentKind | null>(null)
  const [agentNote, setAgentNote] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [sessions, setSessions] = useState<ExternalSession[] | null>(null)
  const [warnings, setWarnings] = useState<readonly { agent: AgentKind; message: string }[]>([])
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [scanning, setScanning] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importNote, setImportNote] = useState<string | null>(null)
  const [permission, setPermission] = useState<ChatPermissionMode | null>(null)
  const [permissionLoaded, setPermissionLoaded] = useState(false)
  const [permissionError, setPermissionError] = useState<string | null>(null)
  const [permissionBusy, setPermissionBusy] = useState(false)

  const hasWork = recentProjects.length > 0 || conversations.length > 0 || tasks.length > 0
  const readyAgents = readyAgentKinds(readiness.statuses)
  const agentReady = readyAgents.length > 0
  const missingAgents = readiness.statuses.filter((entry) => !isAgentReady(entry))
  const installableAgents = missingAgents.filter((entry) => entry.availability === 'missing')

  const facts: OnboardingFacts = {
    agentReady,
    agentLoading: readiness.loading,
    agentError: readiness.error,
    projectCount: recentProjects.length + conversations.length,
    themeChosen: state.themeChosen,
    permissionsSeen: state.permissionsSeen || permissionLoaded
  }
  const progress = onboardingProgress(state, facts)
  const step = state.step
  const stepComplete = isOnboardingStepComplete(step, state, facts)

  // 首次运行只在这里自动出现：Welcome 已是空状态，用户仍可使用页面上的其他入口。
  useEffect(() => {
    ensureFirstRunOnboarding(status === 'connected', hasWork)
  }, [status, hasWork])

  const loadPermissions = useCallback(async () => {
    if (!rpc) {
      setPermissionError('core 未连接')
      return
    }
    setPermissionBusy(true)
    setPermissionError(null)
    try {
      const settings = await rpc.call('system.chatSettings', {})
      setPermission(settings.defaultPermissionMode ?? null)
      setPermissionLoaded(true)
      updateOnboardingState((latest) =>
        latest.status === 'active' ? markPermissionsSeen(latest) : latest
      )
    } catch (reason) {
      setPermissionError(errorText(reason))
    } finally {
      setPermissionBusy(false)
    }
  }, [rpc])

  // 进入权限步骤才读取；失败时保留可操作的重试按钮。已看过也重新读一次，显示当前真实值。
  useEffect(() => {
    if (state.status !== 'active' || step !== 'permissions') return
    if (permissionLoaded) return
    void loadPermissions()
  }, [state.status, step, permissionLoaded, loadPermissions])

  const advance = (snapshot = state, snapshotFacts = facts) => {
    const result = advanceOnboarding(snapshot, snapshotFacts)
    if (result.state !== snapshot) setOnboardingState(result.state)
    if (result.blocked) notify('这一步还没有完成，请先处理上面的操作')
  }

  const openAgentSettings = (anchor?: string) => {
    // 对话框里点设置时先收起引导，避免两层遮罩叠在一起；Welcome 内联时没有 onClose。
    onClose?.()
    openSettingsAt({ section: 'agent', ...(anchor ? { anchor } : {}) })
  }

  const installAgent = async (agent: AgentKind) => {
    if (!rpc || installing) return
    setInstalling(agent)
    setAgentNote(`正在启动 ${agentDescriptor(agent).label} 的安装…`)
    try {
      await rpc.call('system.installAgentCli', { agent })
      setAgentNote(`已在终端启动 ${agentDescriptor(agent).label} 的安装；完成后点“重新检查”`)
      notify(`已在终端启动 ${agentDescriptor(agent).label} 的安装`)
    } catch (reason) {
      setAgentNote(`启动安装失败：${errorText(reason)}`)
    } finally {
      setInstalling(null)
    }
  }

  const addProject = async () => {
    if (picking) return
    setPicking(true)
    try {
      const path = await pickProjectFolder()
      if (!path) return
      const result = await openProjectDialog({ path })
      if (!result) return
      rememberProject(result.path)
      notify(`已添加项目：${projectDisplayName(result.path)}${projectDialogNote(result)}`)
    } catch (reason) {
      notify(`选择项目失败：${errorText(reason)}`)
    } finally {
      setPicking(false)
    }
  }

  const loadSessions = async (): Promise<void> => {
    if (!rpc) {
      setImportNote('core 未连接')
      return
    }
    if (!rpc.features.includes('session-import')) {
      setImportNote('当前 core 不支持导入 Agent 历史会话，请先选择本地项目。')
      return
    }
    setScanning(true)
    setImportNote(null)
    try {
      const found = await rpc.call('sessionImports.list', {})
      setSessions(found.sessions)
      setWarnings(found.warnings ?? [])
      setSelected(new Set(found.sessions.filter(sessionSelectable).map(sessionKey)))
    } catch (reason) {
      setImportNote(`读取历史会话失败：${errorText(reason)}`)
    } finally {
      setScanning(false)
    }
  }

  const openImport = () => {
    setImportOpen(true)
    if (sessions === null && !scanning) void loadSessions()
  }

  const toggleSession = (key: string, next: boolean) => {
    setSelected((current) => {
      const selectedNext = new Set(current)
      if (next) selectedNext.add(key)
      else selectedNext.delete(key)
      return selectedNext
    })
  }

  const importSelected = async () => {
    if (!rpc || importing || !sessions) return
    const picked = sessions.filter((session) => selected.has(sessionKey(session)) && sessionSelectable(session))
    if (picked.length === 0) {
      setImportNote('先选择要导入的会话')
      return
    }
    setImporting(true)
    setImportNote(null)
    const imported: Conversation[] = []
    let failure: string | null = null
    try {
      // core 单次最多 100 个会话；分批导入，失败时保留已完成的批次。
      for (let offset = 0; offset < picked.length; offset += 100) {
        const batch = picked.slice(offset, offset + 100)
        const result = await rpc.call('sessionImports.import', {
          sessions: batch.map(({ agent, sessionId }) => ({ agent, sessionId }))
        })
        imported.push(...result.conversations)
      }
    } catch (reason) {
      failure = errorText(reason)
    } finally {
      if (imported.length > 0) {
        const ids = new Set(imported.map((conversation) => conversation.id))
        useCore.setState((current) => ({
          conversations: [
            ...imported,
            ...current.conversations.filter((conversation) => !ids.has(conversation.id))
          ],
          recentProjects: [
            ...new Set([
              ...picked.map(projectPathOf).filter(Boolean),
              ...current.recentProjects
            ])
          ]
        }))
        notify(`已导入 ${imported.length} 个会话`)
        setSelected(new Set())
        // 刷新列表会把已导入项标成“已导入”；结果提示在刷新后写入，避免被清空。
        await loadSessions()
        setImportNote(
          failure
            ? `已导入 ${imported.length} 个会话，另有部分失败：${failure}`
            : `已导入 ${imported.length} 个会话；可以继续，也可以再选一些。`
        )
      } else if (failure) {
        setImportNote(`导入失败：${failure}`)
      }
      setImporting(false)
    }
  }

  const chooseTheme = (next: Theme) => {
    setTheme(next)
    setOnboardingState(markThemeChosen(state))
  }

  const choosePermission = async (value: string) => {
    if (!rpc || permissionBusy) return
    const mode = CHAT_PERMISSION_MODES.find((each) => each === value) ?? null
    setPermissionBusy(true)
    setPermissionError(null)
    try {
      const updated = await rpc.call('system.setChatSettings', { defaultPermissionMode: mode })
      setPermission(updated.defaultPermissionMode ?? null)
      setPermissionLoaded(true)
      updateOnboardingState((latest) =>
        latest.status === 'active' ? markPermissionsSeen(latest) : latest
      )
      notify('已更新新会话的默认权限')
    } catch (reason) {
      setPermissionError(`保存默认权限失败：${errorText(reason)}`)
    } finally {
      setPermissionBusy(false)
    }
  }

  const skip = () => {
    setOnboardingState(skipOnboarding(state))
    onClose?.()
  }

  const primaryLabel = (() => {
    if (progress.doneCount === progress.total) return '完成引导'
    if (step === 'agent') return agentReady ? '继续' : '安装或登录 Agent'
    if (step === 'project') return facts.projectCount > 0 ? '继续' : picking ? '正在选择…' : '选择项目文件夹'
    if (step === 'theme') return state.themeChosen ? '继续' : '使用当前外观并继续'
    if (permissionLoaded || state.permissionsSeen) return '继续'
    return permissionBusy ? '正在读取…' : '重新读取权限设置'
  })()

  const onPrimary = () => {
    if (step === 'agent') {
      if (!agentReady) {
        openAgentSettings('settings-agent-cli')
        return
      }
      advance()
      return
    }
    if (step === 'project') {
      if (facts.projectCount === 0) {
        void addProject()
        return
      }
      advance()
      return
    }
    if (step === 'theme') {
      if (!state.themeChosen) {
        const next = markThemeChosen(state)
        setOnboardingState(next)
        advance(next, { ...facts, themeChosen: true })
        return
      }
      advance()
      return
    }
    if (!permissionLoaded && !state.permissionsSeen) {
      void loadPermissions()
      return
    }
    advance()
  }

  const activeStep = useMemo(
    () => ONBOARDING_STEPS.find((entry) => entry.id === step) ?? ONBOARDING_STEPS[0],
    [step]
  )

  // 已经完成或跳过的引导不再占位；对话框由 OnboardingDialog 统一收起。
  if (state.status !== 'active') return null

  return (
    <section
      className={`onboarding-checklist${variant === 'dialog' ? ' in-dialog' : ''}`}
      aria-label="首次使用导引"
    >
      <header className="onboarding-head">
        <div>
          <span className="onboarding-eyebrow">首次使用</span>
          <h2>四步开始工作</h2>
        </div>
        <span className="onboarding-count" aria-label={`已完成 ${progress.doneCount} 个步骤，共 ${progress.total} 个`}>
          {progress.doneCount} / {progress.total}
        </span>
      </header>

      <ol className="onboarding-steps">
        {ONBOARDING_STEPS.map((entry) => {
          const done = progress.completed[entry.id]
          const current = entry.id === step
          return (
            <li key={entry.id} className={`onboarding-step${current ? ' current' : ''}${done ? ' done' : ''}`}>
              <button
                type="button"
                className="onboarding-step-button"
                aria-current={current ? 'step' : undefined}
                onClick={() => setOnboardingState(goToOnboardingStep(state, entry.id))}
              >
                <StepStatus done={done} current={current} />
                <span className="onboarding-step-text">
                  <strong>{entry.title}</strong>
                  <small>{entry.description}</small>
                </span>
              </button>
              {current ? <div className="onboarding-step-body">{renderStep()}</div> : null}
            </li>
          )
        })}
      </ol>

      <footer className="onboarding-actions">
        <button type="button" className="btn ghost small" onClick={skip}>
          跳过引导
        </button>
        {progress.index > 0 ? (
          <button
            type="button"
            className="btn ghost small"
            onClick={() => setOnboardingState(previousOnboardingStep(state))}
          >
            上一步
          </button>
        ) : null}
        <span className="onboarding-grow" />
        <button
          type="button"
          className="btn primary small"
          disabled={picking || installing !== null || importing || permissionBusy}
          onClick={onPrimary}
        >
          {primaryLabel}
        </button>
      </footer>
      <span className="sr-visually-hidden" role="status" aria-live="polite">
        当前步骤：{activeStep?.title ?? ''}{stepComplete ? '，已完成' : '，未完成'}
      </span>
    </section>
  )

  function renderStep() {
    if (step === 'agent') {
      return (
        <>
          <p className="onboarding-note">
            {agentReady
              ? `可用：${readyAgents.map((agent) => agentDescriptor(agent).label).join('、')}`
              : readiness.loading
                ? '正在检查本机 Agent…'
                : readiness.error
                  ? `检查失败：${readiness.error}`
                  : '还没有检测到能启动的 Agent。'}
          </p>
          {agentNote ? <p className="onboarding-note" role="status">{agentNote}</p> : null}
          <div className="onboarding-inline-actions">
            <button type="button" className="btn ghost small" disabled={readiness.loading} onClick={readiness.refresh}>
              {readiness.loading ? '检查中…' : '重新检查'}
            </button>
            <button type="button" className="btn ghost small" onClick={() => openAgentSettings()}>
              打开 Agent 设置
            </button>
            {agentReady ? (
              <button type="button" className="btn ghost small" onClick={() => openAgentSettings('settings-accounts')}>
                登录 / 切换账号
              </button>
            ) : null}
          </div>
          {installableAgents.length ? (
            <div className="onboarding-agent-list">
              {installableAgents.map((entry) => (
                <div className="onboarding-agent-row" key={entry.agent}>
                  <span>{agentDescriptor(entry.agent).label}</span>
                  <button
                    type="button"
                    className="btn ghost small"
                    disabled={installing !== null}
                    onClick={() => void installAgent(entry.agent)}
                  >
                    {installing === entry.agent ? '启动中…' : '安装'}
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )
    }

    if (step === 'project') {
      return (
        <>
          <p className="onboarding-note">
            {facts.projectCount > 0
              ? `已添加 ${recentProjects.length} 个项目${conversations.length ? ` · ${conversations.length} 个会话` : ''}`
              : '还没有项目。选择本地文件夹，或导入 Agent 之前跑过的会话。'}
          </p>
          <div className="onboarding-inline-actions">
            <button type="button" className="btn ghost small" disabled={picking} onClick={() => void addProject()}>
              {picking ? '正在选择…' : '选择项目文件夹'}
            </button>
            <button type="button" className="btn ghost small" onClick={openImport}>
              {importOpen ? '刷新历史会话' : '从 Agent 历史导入'}
            </button>
          </div>
          {importOpen ? (
            <div className="onboarding-import">
              {warnings.map((warning, index) => (
                <p className="onboarding-note" role="status" key={`${warning.agent}:${index}`}>
                  {agentDescriptor(warning.agent).label}：{warning.message}
                </p>
              ))}
              {importNote ? <p className="onboarding-note" role="status">{importNote}</p> : null}
              {scanning ? <p className="onboarding-note">正在查找历史会话…</p> : null}
              {sessions && sessions.length > 0 ? (
                <ul className="onboarding-session-list">
                  {sessions.map((session) => {
                    const key = sessionKey(session)
                    const selectable = sessionSelectable(session)
                    return (
                      <li key={key} className="onboarding-session-row">
                        <input
                          type="checkbox"
                          checked={selected.has(key) && selectable}
                          disabled={!selectable || importing}
                          aria-label={`选择 ${session.title}`}
                          onChange={(event) => toggleSession(key, event.target.checked)}
                        />
                        <span className="onboarding-session-text">
                          <strong>{session.title}</strong>
                          <small>
                            {agentDescriptor(session.agent).label} · {session.cwd}
                            {session.status === 'imported' ? ' · 已导入' : session.status === 'updated' ? ' · 有更新' : ''}
                          </small>
                        </span>
                      </li>
                    )
                  })}
                </ul>
              ) : sessions && sessions.length === 0 ? (
                <p className="onboarding-note">没有找到可导入的会话。</p>
              ) : null}
              <div className="onboarding-inline-actions">
                <button
                  type="button"
                  className="btn small"
                  disabled={scanning || importing || selected.size === 0}
                  onClick={() => void importSelected()}
                >
                  {importing ? '导入中…' : `导入所选（${selected.size}）`}
                </button>
                <button type="button" className="btn ghost small" disabled={scanning || importing} onClick={() => void loadSessions()}>
                  {scanning ? '扫描中…' : '重新扫描'}
                </button>
              </div>
            </div>
          ) : null}
        </>
      )
    }

    if (step === 'theme') {
      return (
        <>
          <p className="onboarding-note">当前选择会立即生效，之后可在设置 → 外观中修改。</p>
          <div className="onboarding-theme-options" role="group" aria-label="主题">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.label}
                type="button"
                className="onboarding-theme-option"
                aria-pressed={theme === option.value}
                onClick={() => chooseTheme(option.value)}
              >
                <Icon name="image" size={13} />
                <span>{option.label}</span>
                {theme === option.value ? <span className="onboarding-current">当前</span> : null}
              </button>
            ))}
          </div>
          {!state.themeChosen ? (
            <p className="onboarding-note">选择任意一项，或直接使用当前外观继续。</p>
          ) : null}
        </>
      )
    }

    return (
      <>
        {permissionError ? (
          <p className="onboarding-note error" role="alert">
            {permissionError}
          </p>
        ) : null}
        {permissionBusy && !permissionLoaded ? <p className="onboarding-note">正在读取默认权限…</p> : null}
        <label className="onboarding-field">
          <span>新会话默认权限</span>
          <select
            value={permission ?? ''}
            disabled={permissionBusy || (!permissionLoaded && Boolean(permissionError))}
            onChange={(event) => void choosePermission(event.target.value)}
          >
            <option value="">跟随 Agent 默认</option>
            {CHAT_PERMISSION_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {PERMISSION_LABEL[mode]}
              </option>
            ))}
          </select>
        </label>
        <p className="onboarding-note">
          这只决定之后新建的普通会话；输入框输入 <code>/plan</code> 只让这一条消息使用规划模式。
        </p>
      </>
    )
  }
}

export function OnboardingDialog({ onClose }: { onClose: () => void }) {
  const state = useOnboardingState()
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])
  // 完成或跳过后收起对话框，让 App 的打开状态与引导状态保持一致。
  useEffect(() => {
    if (state.status !== 'active') onClose()
  }, [state.status, onClose])
  if (state.status !== 'active') return null
  return (
    <div className="onboarding-dialog-overlay" role="presentation" onClick={onClose}>
      <div
        className="onboarding-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="首次使用引导"
        onClick={(event) => event.stopPropagation()}
      >
        <button type="button" className="icon-btn onboarding-dialog-close" aria-label="关闭引导" onClick={onClose}>
          ×
        </button>
        <OnboardingChecklist variant="dialog" onClose={onClose} />
      </div>
    </div>
  )
}
