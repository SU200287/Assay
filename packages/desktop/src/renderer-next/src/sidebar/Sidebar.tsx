import { useState } from 'react'
import { projects } from '../app/demo'
import { groupConversations, useCore } from '../core/core'
import { useShell } from '../app/store'
import { Icon } from '../ui/Icon'

export function Sidebar() {
  const activeChatId = useShell((state) => state.activeChatId)
  const draft = useShell((state) => state.draft)
  const openChat = useShell((state) => state.openChat)
  const openDraft = useShell((state) => state.openDraft)
  const notify = useShell((state) => state.notify)
  const [query, setQuery] = useState('')
  const coreStatus = useCore((state) => state.status)
  const coreConversations = useCore((state) => state.conversations)
  const coreActiveId = useCore((state) => state.activeId)
  const selectCore = useCore((state) => state.select)
  const real = coreStatus === 'connected' && coreConversations.length > 0
  const source = real ? groupConversations(coreConversations) : projects
  const shownActiveId = real ? coreActiveId : activeChatId

  const needle = query.trim().toLowerCase()
  const shown = source
    .map((project) => ({
      ...project,
      chats: needle
        ? project.chats.filter(
            (chat) => chat.title.toLowerCase().includes(needle) || project.name.toLowerCase().includes(needle)
          )
        : project.chats
    }))
    .filter((project) => !needle || project.chats.length > 0)

  return (
    <aside className="sidebar" aria-label="项目与聊天">
      <div className="side-brand">
        <div className="mark" title="Workbench">
          <Icon name="layout" size={14} />
        </div>
        <span className="brand-name">Workbench</span>
        <button type="button" className="icon-btn" title="设置" aria-label="设置" onClick={() => notify('设置页在下一步接入')}>
          <Icon name="gear" size={15} />
        </button>
      </div>

      <div className="side-actions">
        <button type="button" className="new-chat" onClick={openDraft}>
          <Icon name="plus" size={14} />
          新聊天 <kbd>Ctrl N</kbd>
        </button>
        <label className="search">
          <Icon name="search" size={14} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索聊天、项目、代码"
            aria-label="搜索"
          />
        </label>
      </div>

      <div className="side-scroll">
        <div className="projects-head">
          <span className="section-label">项目</span>
          <div className="project-tools">
            <button
              type="button"
              className="icon-btn tiny"
              title="分组与排序"
              aria-label="分组与排序"
              onClick={() => notify('分组与排序在下一步接入')}
            >
              <Icon name="chevron" size={13} />
            </button>
            <button
              type="button"
              className="icon-btn tiny"
              title="添加项目"
              aria-label="添加项目"
              onClick={() => notify('打开文件夹选择器（下一步接入）')}
            >
              <Icon name="plus" size={13} />
            </button>
          </div>
        </div>

        {shown.map((project) => (
          <section key={project.id} className="project">
            <div className="project-row">
              <Icon name="folder" size={13} className="p-ico" />
              <span className="p-name" style={{ color: 'var(--text-2)' }}>
                {project.name}
              </span>
              <span className="p-count">{project.chats.length}</span>
              <button
                type="button"
                className="p-add"
                title="在此项目新建聊天"
                aria-label={`在${project.name}新建聊天`}
                onClick={() => notify(`在「${project.name}」新建聊天（下一步接入）`)}
              >
                <Icon name="plus" size={12} />
              </button>
            </div>
            <div className="chat-list">
              {project.chats.map((chat) => (
                <button
                  key={chat.id}
                  type="button"
                  className="chat-item"
                  aria-current={!draft && chat.id === shownActiveId}
                  onClick={() => {
                    openChat(chat.id)
                    if (real) void selectCore(chat.id)
                  }}
                >
                  <span className={`state-dot ${chat.state === 'idle' ? '' : chat.state}`} aria-hidden="true" />
                  <span className="chat-text">
                    <span className="chat-title">{chat.title}</span>
                    <span className="chat-meta">
                      {chat.agent}
                      {chat.branch ? <span className="mono"> · {chat.branch}</span> : null} · {chat.meta}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>

      <div className="side-foot">
        <span className={`state-dot ${coreStatus === 'connected' ? 'ok' : ''}`} aria-hidden="true" />
        {coreStatus === 'connected' ? `已连接 core · ${coreConversations.length} 个聊天` : '示例数据 · 未连接 core'}
      </div>
    </aside>
  )
}
