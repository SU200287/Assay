import { lazy, Suspense, useState } from 'react'
import { pickProjectFolder, useCore } from '../core/core'
import { startNewChat } from './start-new-chat'
import { openProjectDialog, projectDialogNote } from './project-dialog'
import {
  projectDisplayKey,
  projectDisplayName,
  projectFolderName,
  useProjectDisplay
} from '../core/project-display'
import { useShell } from './store'
import { Icon } from '../ui/Icon'
import { AgentMark } from '../ui/AgentMark'
import { openSettingsAt } from './settings-deeplink'
import { useOnboardingState } from './onboarding-store'
import './welcome.css'

const OnboardingChecklist = lazy(() => import('./OnboardingChecklist').then((module) => ({ default: module.OnboardingChecklist })))

export function Welcome() {
  const status = useCore((state) => state.status)
  const recent = useCore((state) => state.recentProjects)
  const conversations = useCore((state) => state.conversations)
  const rememberProject = useCore((state) => state.rememberProject)
  const select = useCore((state) => state.select)
  const openChat = useShell((state) => state.openChat)
  const notify = useShell((state) => state.notify)
  const onboardingActive = useOnboardingState().status === 'active'
  const projectNames = useProjectDisplay((state) => state.names)
  const projectDisplay = (path: string) => projectNames[projectDisplayKey(path)] ?? projectFolderName(path)
  const [picking, setPicking] = useState(false)

  const running = conversations.filter((conversation) => conversation.starting || conversation.chat?.turn === 'running').length
  const waiting = conversations.filter((conversation) => conversation.chat?.turn === 'awaiting').length
  const recentChats = conversations.slice(0, 5)
  const openConversation = (id: string) => {
    openChat(id)
    void select(id)
  }
  const chatState = (conversation: (typeof conversations)[number]): string => {
    if (conversation.starting || conversation.chat?.turn === 'running') return '执行中'
    if (conversation.chat?.turn === 'awaiting') return '等你回答'
    if (conversation.lastTurn?.state === 'failed') return '本轮失败'
    if (conversation.lastTurn?.state === 'interrupted') return '已停止'
    if (conversation.lastTurn?.state === 'completed') return '已完成'
    return '空闲'
  }

  const startIn = async (path: string) => {
    if (picking) return
    setPicking(true)
    try {
      await startNewChat(path)
    } catch (error) {
      notify(`新建会话失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPicking(false)
    }
  }

  const openProject = async () => {
    if (picking) return
    setPicking(true)
    try {
      const path = await pickProjectFolder()
      if (!path) return
      const result = await openProjectDialog({ path, allowStartChat: true, allowBranchSelection: true })
      if (!result) return
      rememberProject(result.path)
      if (result.startChat) await startNewChat(result.path, { branch: result.branch })
      notify(`${result.existing ? '已更新项目' : '已添加项目'}：${projectDisplayName(result.path)}${projectDialogNote(result)}`)
    } catch (error) {
      notify(`添加项目或新建会话失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPicking(false)
    }
  }

  return (
    <div className="welcome">
      <div className="welcome-shell">
        <section className="welcome-main">
          <div className="welcome-eyebrow">
            <span className="welcome-mark">
              <Icon name="layout" size={14} />
            </span>
            Assay
          </div>
          <h1>
            从一次能被验收的
            <br />
            改动开始
          </h1>
          <p className="welcome-lede">
            让 Agent 在真实项目、共享浏览器和终端里把活做完；截图、检查与每一轮改动都留在会话里，最后由你决定接受还是退回。
          </p>

          <div className="welcome-actions">
            <button type="button" className="btn primary welcome-primary" disabled={picking} onClick={() => void openProject()}>
              <Icon name="plus" size={13} />
              {picking ? '正在选择…' : '打开本地项目'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                // A new session opens the conversation page; with no project yet, choose one first.
                const first = recent[0]
                if (status === 'connected' && first) void startIn(first)
                else void openProject()
              }}
              disabled={picking}
            >
              新聊天
            </button>
          </div>

          <div className="welcome-section">
            <div className="section-label">
              最近项目
              <button type="button" className="tool-btn" onClick={() => void openProject()}>
                + 添加
              </button>
            </div>
            {recent.length ? (
              <div className="welcome-projects">
                {recent.slice(0, 5).map((path) => (
                  <button type="button" className="welcome-project" key={path} title={path} onClick={() => void startIn(path)}>
                    <span className="welcome-project-icon">
                      <Icon name="folder" size={14} />
                    </span>
                    <span className="welcome-project-text">
                      <strong>{projectDisplay(path)}</strong>
                      <small>{path}</small>
                    </span>
                    <Icon name="chevron" size={12} className="welcome-project-go" />
                  </button>
                ))}
              </div>
            ) : (
              <div className="welcome-empty">
                <strong>还没有项目</strong>
                <span>选择一个本地文件夹，Agent 会在里面启动环境、打开页面并验证结果。</span>
                <button type="button" className="btn primary" onClick={() => void openProject()}>
                  选择文件夹
                </button>
              </div>
            )}
          </div>
        </section>

        <aside className="welcome-aside">
          <div className="welcome-card">
            <div className="welcome-card-head">
              <span>继续最近</span>
              <span className="welcome-live">
                {running ? `${running} 运行中` : waiting ? `${waiting} 等你` : `${conversations.length} 个会话`}
              </span>
            </div>
            {recentChats.length ? (
              <div className="welcome-recent">
                {recentChats.map((conversation) => (
                  <button
                    key={conversation.id}
                    type="button"
                    className="welcome-recent-row"
                    onClick={() => openConversation(conversation.id)}
                  >
                    <span className="agent-avatar" data-agent={conversation.agent} aria-hidden="true">
                      <AgentMark agent={conversation.agent} size={12} />
                    </span>
                    <span className="welcome-recent-text">
                      <strong>{conversation.title}</strong>
                      <small>
                        {projectDisplay(conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath)} · {chatState(conversation)}
                      </small>
                    </span>
                    <Icon name="chevron" size={11} className="welcome-project-go" />
                  </button>
                ))}
              </div>
            ) : (
              <div className="welcome-empty">
                <strong>还没有会话</strong>
                <span>打开一个项目，第一轮会出现在这里。</span>
              </div>
            )}
            <button
              type="button"
              className="btn ghost welcome-settings"
              onClick={() => openSettingsAt({ section: 'agent', anchor: 'settings-agent-cli' })}
            >
              <Icon name="gear" size={13} />
              检查 Agent 安装与登录
            </button>
          </div>

          <Suspense fallback={null}>
        <OnboardingChecklist />
      </Suspense>

          {!onboardingActive ? (
            <div className="welcome-card">
              <div className="welcome-card-head">
                <span>第一次使用</span>
              </div>
              <ol className="welcome-steps">
                <li>
                  <span>1</span>
                  <div>
                    <strong>打开项目</strong>
                    <small>选一个本地仓库，不需要先配置。</small>
                  </div>
                </li>
                <li>
                  <span>2</span>
                  <div>
                    <strong>让 Agent 自己验证</strong>
                    <small>它会在共享浏览器里打开页面、复现问题、截图确认。</small>
                  </div>
                </li>
                <li>
                  <span>3</span>
                  <div>
                    <strong>验收这一轮</strong>
                    <small>看过程证据，接受或退回，不用翻一长串日志。</small>
                  </div>
                </li>
              </ol>
            </div>
          ) : null}

          <div className="welcome-note">
            <kbd>Ctrl</kbd> + <kbd>,</kbd> 随时打开设置 · <kbd>Ctrl</kbd> + <kbd>N</kbd> 新建聊天
          </div>
        </aside>
      </div>
    </div>
  )
}
