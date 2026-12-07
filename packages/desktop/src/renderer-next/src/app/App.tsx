import { useEffect, useState } from 'react'
import { agentDescriptor } from '@antumi/protocol'
import { thread } from './demo'
import { useShell } from './store'
import { Icon } from '../ui/Icon'
import { Sidebar } from '../sidebar/Sidebar'
import { Thread } from '../conversation/Thread'
import { RealThread } from '../conversation/RealThread'
import { RealDock } from '../dock/RealDock'
import { useCore } from '../core/core'
import { Dock } from '../dock/Dock'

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

function Draft() {
  const openChat = useShell((state) => state.openChat)
  const notify = useShell((state) => state.notify)
  const [project, setProject] = useState('报表服务')
  const [text, setText] = useState('')

  const send = () => {
    if (!text.trim()) {
      notify('先写点什么再发送')
      return
    }
    notify(`已创建聊天（示例）：${project}`)
    openChat('export')
  }

  return (
    <div className="draft">
      <div className="draft-inner">
        <div className="draft-kicker">新聊天</div>
        <h2 className="draft-title">今天要做什么？</h2>
        <p className="draft-sub">选一个项目，或从草稿开始。发送后才会创建聊天；需要隔离和验收时，再一键转为任务。</p>
        <div className="draft-projects" role="group" aria-label="选择项目">
          {[
            { name: '报表服务', sub: '横店东磁' },
            { name: 'Workbench', sub: '本机' },
            { name: '无项目', sub: '草稿' }
          ].map((choice) => (
            <button
              key={choice.name}
              type="button"
              className="project-choice"
              aria-pressed={project === choice.name}
              onClick={() => setProject(choice.name)}
            >
              <span>{choice.name}</span>
              <small>{choice.sub}</small>
            </button>
          ))}
          <button type="button" className="project-choice add" onClick={() => notify('添加项目（下一步接入）')}>
            + 项目
          </button>
        </div>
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
            <button type="button" className="select-chip">
              Claude · deepseek-flash <Icon name="chevron" size={10} />
            </button>
            <button type="button" className="select-chip">
              按项目权限 <Icon name="chevron" size={10} />
            </button>
            <button type="button" className="send" aria-label="发送" onClick={send}>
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
  const coreStatus = useCore((state) => state.status)
  const coreConversations = useCore((state) => state.conversations)
  const coreActiveId = useCore((state) => state.activeId)
  const active = coreStatus === 'connected' ? coreConversations.find((each) => each.id === coreActiveId) : undefined
  const live = Boolean(active)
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

  useEffect(() => {
    const root = document.documentElement
    if (theme) root.dataset.theme = theme
    else delete root.dataset.theme
  }, [theme])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(clearToast, 2600)
    return () => clearTimeout(timer)
  }, [toast, clearToast])

  const className = ['frame', live ? 'live-core' : '', draft ? 'drafting' : '', dockHidden ? 'dock-hidden' : '']
    .filter(Boolean)
    .join(' ')

  return (
    <div className={className} data-view={live ? 'dock' : view}>
      <Sidebar />
      <main className="main" aria-label="聊天">
        {!draft ? (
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
                <button type="button" className="icon-btn" title="聊天操作" aria-label="聊天操作" onClick={() => notify('聊天操作（下一步接入）')}>
                  <Icon name="dots" size={15} />
                </button>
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
      {!draft ? live ? <RealDock /> : <Dock /> : null}
      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </div>
  )
}
