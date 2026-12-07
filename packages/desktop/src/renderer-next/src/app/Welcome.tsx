import { useState } from 'react'
import { pickProjectFolder, useCore } from '../core/core'
import { useShell } from './store'
import { Icon } from '../ui/Icon'
import './welcome.css'

function nameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

export function Welcome() {
  const recent = useCore((state) => state.recentProjects)
  const rememberProject = useCore((state) => state.rememberProject)
  const openDraft = useShell((state) => state.openDraft)
  const setDraftProject = useShell((state) => state.setDraftProject)
  const notify = useShell((state) => state.notify)
  const [picking, setPicking] = useState(false)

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
      <div className="welcome-inner">
        <div className="welcome-mark">
          <Icon name="layout" size={18} />
        </div>
        <h1>从一个真实项目开始</h1>
        <p className="welcome-lede">
          Agent 在共享的浏览器和终端里工作；每一轮改动、截图和检查都留在会话里，做完再由你验收。
        </p>

        <div className="welcome-actions">
          <button type="button" className="btn primary" disabled={picking} onClick={() => void openProject()}>
            {picking ? '正在选择…' : '打开项目'}
          </button>
          <button type="button" className="btn" onClick={openDraft}>
            新聊天
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => window.dispatchEvent(new Event('assay:open-settings'))}
          >
            设置 Agent
          </button>
        </div>

        <div className="welcome-features">
          <div className="welcome-feature">
            <Icon name="globe" size={15} />
            <strong>共享浏览器</strong>
            <span>Agent 打开项目、点击验证，你看到的是同一个页面。</span>
          </div>
          <div className="welcome-feature">
            <Icon name="terminal" size={15} />
            <strong>真实终端</strong>
            <span>开发服务器在可见终端里运行，日志和端口都不用猜。</span>
          </div>
          <div className="welcome-feature">
            <Icon name="check" size={15} />
            <strong>过程可验收</strong>
            <span>工具调用、截图和检查留在会话里，接受或退回都有据可查。</span>
          </div>
        </div>

        {recent.length ? (
          <section className="welcome-recent">
            <div className="section-label">最近项目</div>
            <div className="welcome-projects">
              {recent.slice(0, 6).map((path) => (
                <button type="button" className="welcome-project" key={path} title={path} onClick={() => startIn(path)}>
                  <Icon name="folder" size={13} />
                  <span>{nameOf(path)}</span>
                  <small>{path}</small>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <div className="note">还没有项目。选择一个本地文件夹，Agent 会在里面工作。</div>
        )}

        <div className="welcome-hint">随时用 Ctrl/Cmd+, 检查 Agent 是否已安装；未安装的可一键启动安装。</div>
      </div>
    </div>
  )
}
