import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  AGENT_KINDS,
  agentDescriptor,
  CHAT_PERMISSION_MODES,
  type AgentKind,
  type ChatModel,
  type ChatPermissionMode
} from '@antumi/protocol'
import { thread } from './demo'
import { useShell } from './store'
import { Icon } from '../ui/Icon'
import { Sidebar } from '../sidebar/Sidebar'
import { Thread } from '../conversation/Thread'
import { RealThread } from '../conversation/RealThread'
import { RealDock } from '../dock/RealDock'
import { useCore, pickProjectFolder } from '../core/core'
import { Dock } from '../dock/Dock'
import { Welcome } from './Welcome'
import { StatusBar } from './StatusBar'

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

function shortProjectName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function Draft() {
  const openChat = useShell((state) => state.openChat)
  const notify = useShell((state) => state.notify)
  const coreStatus = useCore((state) => state.status)
  const recentProjects = useCore((state) => state.recentProjects)
  const create = useCore((state) => state.create)
  const createTask = useCore((state) => state.createTask)
  const rememberProject = useCore((state) => state.rememberProject)
  const rpc = useCore((state) => state.rpc)
  const live = coreStatus === 'connected'
  const choices = live
    ? recentProjects.map((path) => ({ id: path, name: shortProjectName(path), sub: path }))
    : [
        { id: '报表服务', name: '报表服务', sub: '横店东磁' },
        { id: 'Workbench', name: 'Workbench', sub: '本机' },
        { id: '无项目', name: '无项目', sub: '草稿' }
      ]
  const project = useShell((state) => state.draftProject)
  const setProject = useShell((state) => state.setDraftProject)
  const [text, setText] = useState('')
  const [mode, setMode] = useState<'chat' | 'task'>('chat')
  const [agent, setAgent] = useState<AgentKind>('claude')
  const [model, setModel] = useState('')
  const [permissionMode, setPermissionMode] = useState<ChatPermissionMode>('ask')
  const [models, setModels] = useState<ChatModel[]>([])
  const [creating, setCreating] = useState(false)
  const [picking, setPicking] = useState(false)

  useEffect(() => {
    setModel('')
    const descriptor = agentDescriptor(agent)
    setPermissionMode(descriptor.defaultStartMode ?? descriptor.startModes[0] ?? 'ask')
    if (!rpc) {
      setModels([])
      return
    }
    let disposed = false
    void rpc
      .call('conversations.chatCatalog', { agent })
      .then((catalog) => {
        if (!disposed) setModels(catalog?.models ?? [])
      })
      .catch(() => {
        if (!disposed) setModels([])
      })
    return () => {
      disposed = true
    }
  }, [rpc, agent])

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
      rememberProject(path)
      setProject(path)
      notify(`已添加项目：${shortProjectName(path)}`)
    } catch (error) {
      notify(`选择项目失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPicking(false)
    }
  }

  const send = async () => {
    const body = text.trim()
    if (!body) {
      notify('先写点什么再发送')
      return
    }
    if (!live) {
      notify(`已创建聊天（示例）：${project}`)
      openChat('export')
      return
    }
    if (!project) {
      notify('先选择一个项目；还没有最近项目时，请先在旧界面打开一次')
      return
    }
    setCreating(true)
    try {
      const id =
        mode === 'task'
          ? await createTask([project], body, { agent, model: model || undefined, permissionMode })
          : await create([project], body, { agent, model: model || undefined, permissionMode })
      openChat(id)
    } catch (error) {
      notify(`创建失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="draft">
      <div className="draft-inner">
        <div className="draft-kicker">新聊天</div>
        <h2 className="draft-title">今天要做什么？</h2>
        <p className="draft-sub">{mode === 'task' ? '任务会创建隔离分支，跑完后在右栏验收；聊天直接在当前项目继续。' : '选一个项目，发送后才会创建聊天；需要隔离和验收时，切到任务。'}</p>
        <div className="draft-mode" role="group" aria-label="聊天还是任务">
          <button type="button" aria-pressed={mode === 'chat'} onClick={() => setMode('chat')}>
            聊天
          </button>
          <button type="button" aria-pressed={mode === 'task'} onClick={() => setMode('task')}>
            任务 · 隔离分支
          </button>
        </div>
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
          <div className="note">core 里还没有最近项目。点「+ 项目」选择一个文件夹，或在旧界面打开一次项目。</div>
        ) : null}
        <div className="draft-composer">
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            aria-label="新聊天内容"
            placeholder="描述任务，或 @ 一个 Agent"
          />
          <div className="composer-bar">
            <button type="button" className="tool-btn" onClick={() => notify('提及 Agent 在下一步接入')}>
              @ 提及
            </button>
            <button type="button" className="tool-btn" onClick={() => notify('斜杠命令在下一步接入')}>
              / 命令
            </button>
            <span className="grow" />
            <label className="select-chip agent-select">
              <select
                value={agent}
                onChange={(event) => setAgent(AGENT_KINDS.find((kind) => kind === event.target.value) ?? agent)}
                aria-label="选择 Agent"
              >
                {AGENT_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {agentDescriptor(kind).label}
                  </option>
                ))}
              </select>
              <Icon name="chevron" size={10} />
            </label>
            <label className="select-chip agent-select">
              <select value={model} onChange={(event) => setModel(event.target.value)} aria-label="选择模型">
                <option value="">默认模型</option>
                {models.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.label}
                  </option>
                ))}
              </select>
              <Icon name="chevron" size={10} />
            </label>
            <label className="select-chip agent-select">
              <select
                value={permissionMode}
                onChange={(event) => setPermissionMode(CHAT_PERMISSION_MODES.find((mode) => mode === event.target.value) ?? permissionMode)}
                aria-label="选择权限模式"
              >
                {CHAT_PERMISSION_MODES.filter((mode) => agentDescriptor(agent).modes[mode]).map((mode) => (
                  <option key={mode} value={mode}>
                    {agentDescriptor(agent).modes[mode]?.label ?? mode}
                  </option>
                ))}
              </select>
              <Icon name="chevron" size={10} />
            </label>
            <button type="button" className="send" aria-label="发送" onClick={() => void send()} disabled={creating}>
              <Icon name="send" size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function App() {
  const view = useShell((state) => state.view)
  const draft = useShell((state) => state.draft)
  const theme = useShell((state) => state.theme)
  const toast = useShell((state) => state.toast)
  const clearToast = useShell((state) => state.clearToast)
  const notify = useShell((state) => state.notify)
  const [dockHidden, setDockHidden] = useState(false)
  const [headMenu, setHeadMenu] = useState(false)
  const [dockWidth, setDockWidth] = useState(600)
  const coreStatus = useCore((state) => state.status)
  const coreConversations = useCore((state) => state.conversations)
  const coreActiveId = useCore((state) => state.activeId)
  const handoff = useCore((state) => state.handoff)
  const selectCore = useCore((state) => state.select)
  const active = coreStatus === 'connected' ? coreConversations.find((each) => each.id === coreActiveId) : undefined
  const live = Boolean(active)
  const empty = coreStatus === 'connected' && !active && !draft
  const title = active?.title ?? thread.title
  const agent = active ? agentDescriptor(active.agent).label : thread.agent
  const stateText = active
    ? active.starting
      ? '运行中'
      : active.lastTurn?.state === 'failed'
        ? '需要处理'
        : active.lastTurn
          ? '已完成'
          : '空闲'
    : thread.status
  const statusOk = active ? active.lastTurn?.state === 'completed' : true
  const projectName = active
    ? ((active.projectGroupPath ?? active.projectPaths[0] ?? active.workspacePath).split(/[\\/]/).filter(Boolean).at(-1) ?? '项目')
    : '报表服务'

  useEffect(() => {
    void useCore.getState().connect()
  }, [])

  const fitDock = (value: number) => {
    const sidebar = window.innerWidth <= 1180 ? 220 : 272
    const max = Math.max(420, Math.min(900, window.innerWidth - sidebar - 320))
    return Math.min(max, Math.max(420, value))
  }

  useEffect(() => {
    const saved = Number(localStorage.getItem('assay.dockWidth'))
    if (Number.isFinite(saved) && saved >= 420) setDockWidth(fitDock(saved))
  }, [])

  useEffect(() => {
    const width = fitDock(dockWidth)
    if (width !== dockWidth) {
      setDockWidth(width)
      return
    }
    document.documentElement.style.setProperty('--dock-width', width + 'px')
    localStorage.setItem('assay.dockWidth', String(width))
  }, [dockWidth])

  useEffect(() => {
    const onResize = () => setDockWidth((current) => fitDock(current))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = dockWidth
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const move = (next: PointerEvent) => setDockWidth(fitDock(startWidth + startX - next.clientX))
    const stop = () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop, { once: true })
  }

  const renameActive = async () => {
    if (!active) return
    setHeadMenu(false)
    const title = window.prompt('重命名聊天', active.title)?.trim()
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
    if (!window.confirm(`删除「${active.title}」？聊天记录会删除；正在运行的 Agent 会被停止。`)) return
    try {
      await useCore.getState().deleteConversation(active.id)
      const next = useCore.getState().conversations[0]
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
  }, [theme])

  // Cmd/Ctrl+N opens the new-chat draft, unless a field is taking the keystroke itself.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== 'n') return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      event.preventDefault()
      useShell.getState().openDraft()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(clearToast, 2600)
    return () => clearTimeout(timer)
  }, [toast, clearToast])

  const className = ['frame', live ? 'live-core' : '', draft ? 'drafting' : '', dockHidden ? 'dock-hidden' : '']
    .filter(Boolean)
    .join(' ')

  return (
    <div className={className} data-view={empty ? 'thread' : live ? 'dock' : view}>
      <Sidebar />
      <main className="main" aria-label="聊天">
        {empty ? (
          <Welcome />
        ) : !draft ? (
          <>
            <header className="thread-head">
              <span className="crumb">{projectName} /</span>
              <h1>{title}</h1>
              {live ? null : (
                <span className="chip accent">
                  <Icon name="branch" size={11} />
                  <span className="mono">{thread.branch}</span>
                </span>
              )}
              <span className="chip">{agent}</span>
              <span className={`chip${statusOk ? ' ok' : ''}`}>
                <Icon name={statusOk ? 'check' : 'dots'} size={11} />
                {stateText}
              </span>
              <div className="head-right">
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
                <button
                  type="button"
                  className="icon-btn"
                  title="切换右栏"
                  aria-label="切换右栏"
                  onClick={() => setDockHidden((hidden) => !hidden)}
                >
                  <Icon name="layout" size={15} />
                </button>
              </div>
            </header>
            {live ? null : <ChapterBar />}
            {live ? <RealThread /> : <Thread />}
          </>
        ) : (
          <Draft />
        )}
      </main>
      {!draft && !empty ? live ? <RealDock /> : <Dock /> : null}
      {!draft && !empty && !dockHidden ? (
        <div className="dock-resizer" role="separator" aria-orientation="vertical" aria-label="调整右栏宽度" onPointerDown={startResize} />
      ) : null}
      <StatusBar />
      {handoff && handoff.handoff.state !== 'done' ? (
        <div className="handoff-callout" role="status">
          <strong>需要你填写</strong>
          <span>{handoff.handoff.message ?? handoff.handoff.target?.description ?? '请在浏览器里完成这一步'}</span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              if (handoff.conversationId) void selectCore(handoff.conversationId)
            }}
          >
            打开
          </button>
        </div>
      ) : null}
      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </div>
  )
}
