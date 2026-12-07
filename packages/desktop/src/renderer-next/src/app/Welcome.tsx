import { useState } from 'react'
import { AGENT_KINDS } from '@antumi/protocol'
import { pickProjectFolder, useCore } from '../core/core'
import { useShell } from './store'
import { Icon } from '../ui/Icon'
import './welcome.css'

function nameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

export function Welcome() {
  const status = useCore((state) => state.status)
  const recent = useCore((state) => state.recentProjects)
  const conversations = useCore((state) => state.conversations)
  const rememberProject = useCore((state) => state.rememberProject)
  const openDraft = useShell((state) => state.openDraft)
  const setDraftProject = useShell((state) => state.setDraftProject)
  const notify = useShell((state) => state.notify)
  const [picking, setPicking] = useState(false)

  const running = conversations.filter((conversation) => conversation.starting || conversation.chat?.turn === 'running').length
  const waiting = conversations.filter((conversation) => conversation.chat?.turn === 'awaiting').length

  const openProject = async () => {
    if (picking) return
    setPicking(true)
    try {
      const path = await pickProjectFolder()
      if (!path) return
      rememberProject(path)
      setDraftProject(path)
      openDraft()
    } catch (error) {
      notify(`选择项目失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPicking(false)
    }
  }

  const startIn = (path: string) => {
    setDraftProject(path)
    openDraft()
  }

  return (
    <div className="welcome">
      <div className="welcome-shell">
        <section className="welcome-main">
          <div className="welcome-eyebrow">
            <span className="welcome-mark">
              <Icon name="layout" size={14} />
            </span>
            Assay Workbench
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
            <button type="button" className="btn" onClick={openDraft}>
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
                  <button type="button" className="welcome-project" key={path} title={path} onClick={() => startIn(path)}>
                    <span className="welcome-project-icon">
                      <Icon name="folder" size={14} />
                    </span>
                    <span className="welcome-project-text">
                      <strong>{nameOf(path)}</strong>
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
              <span>工作台</span>
              <span className={`state-dot ${status === 'connected' ? 'ok' : status === 'error' ? 'bad' : ''}`} aria-hidden="true" />
            </div>
            <div className="welcome-facts">
              <div>
                <b>{status === 'connected' ? '已连接' : status === 'connecting' ? '连接中' : status === 'error' ? '连接失败' : '未连接'}</b>
                <span>core</span>
              </div>
              <div>
                <b>{AGENT_KINDS.length}</b>
                <span>可选 Agent</span>
              </div>
              <div>
                <b>{running}</b>
                <span>运行中</span>
              </div>
              <div>
                <b className={waiting ? 'welcome-wait' : undefined}>{waiting}</b>
                <span>等你处理</span>
              </div>
            </div>
            <button
              type="button"
              className="btn ghost welcome-settings"
              onClick={() => window.dispatchEvent(new Event('assay:open-settings'))}
            >
              <Icon name="gear" size={13} />
              检查 Agent 安装与登录
            </button>
          </div>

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

          <div className="welcome-note">
            <kbd>Ctrl</kbd> + <kbd>,</kbd> 随时打开设置 · <kbd>Ctrl</kbd> + <kbd>N</kbd> 新建聊天
          </div>
        </aside>
      </div>
    </div>
  )
}
