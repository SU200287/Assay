import { useEffect, useState } from 'react'
import type { Conversation, ConversationSearchHit } from '@antumi/protocol'
import { projects } from '../app/demo'
import { groupConversations, pickProjectFolder, useCore } from '../core/core'
import { useShell } from '../app/store'
import { Icon } from '../ui/Icon'

function shortProjectName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

// A turn under way, or the process still starting, means deleting stops a live agent.
function isConversationRunning(conversation: Conversation): boolean {
  return Boolean(conversation.starting) || conversation.chat?.turn === 'running' || conversation.chat?.turn === 'awaiting'
}

export function Sidebar() {
  const activeChatId = useShell((state) => state.activeChatId)
  const draft = useShell((state) => state.draft)
  const openChat = useShell((state) => state.openChat)
  const openDraft = useShell((state) => state.openDraft)
  const notify = useShell((state) => state.notify)
  const setDraftProject = useShell((state) => state.setDraftProject)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<ConversationSearchHit[]>([])
  const [menuId, setMenuId] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const coreStatus = useCore((state) => state.status)
  const coreConversations = useCore((state) => state.conversations)
  const tasks = useCore((state) => state.tasks)
  const rpc = useCore((state) => state.rpc)
  const coreActiveId = useCore((state) => state.activeId)
  const selectCore = useCore((state) => state.select)
  const rememberProject = useCore((state) => state.rememberProject)
  const recentProjects = useCore((state) => state.recentProjects)
  const renameConversation = useCore((state) => state.renameConversation)
  const deleteConversation = useCore((state) => state.deleteConversation)
  const real = coreStatus === 'connected'
  // Connected: only real projects. Also show remembered folders that have no conversation yet.
  const realProjects = groupConversations(coreConversations, tasks)
  for (const path of recentProjects) {
    if (!realProjects.some((project) => project.id === path)) {
      realProjects.push({
        id: path,
        name: shortProjectName(path),
        color: 'var(--text-3)',
        chats: []
      })
    }
  }
  const source = real ? realProjects : projects
  const shownActiveId = real ? coreActiveId : activeChatId
  const conversationById = new Map(coreConversations.map((conversation) => [conversation.id, conversation]))

  // Message bodies are searched in core, debounced; the local title/project match still applies.
  useEffect(() => {
    const text = query.trim()
    if (!real || !rpc || text.length < 2) {
      setHits([])
      return
    }
    let disposed = false
    const timer = setTimeout(() => {
      void rpc
        .call('conversations.search', { query: text, includeTasks: true })
        .then((found) => {
          if (!disposed) setHits(found)
        })
        .catch(() => {
          if (!disposed) setHits([])
        })
    }, 250)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [query, real, rpc])

  // The menu closes on a click elsewhere or Escape, including one on another chat's button.
  useEffect(() => {
    if (!menuId) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-chat-menu]')) return
      setMenuId(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuId(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuId])

  const addProject = async () => {
    if (picking) return
    setPicking(true)
    try {
      const path = await pickProjectFolder()
      // Cancelling is not an error: nothing changes and nothing is said.
      if (!path) return
      rememberProject(path)
      if (draft) setDraftProject(path)
      notify(`已添加项目：${shortProjectName(path)}`)
    } catch (error) {
      notify(`选择项目失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPicking(false)
    }
  }

  const renameChat = async (chat: { id: string; title: string }) => {
    setMenuId(null)
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    const title = window.prompt('重命名聊天', conversation.title)?.trim()
    if (!title || title === conversation.title) return
    if (title.length > 200) {
      notify('标题不能超过 200 个字符')
      return
    }
    try {
      await renameConversation(chat.id, title)
      notify('已重命名')
    } catch (error) {
      notify(`重命名失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const removeChat = async (chat: { id: string; title: string }) => {
    setMenuId(null)
    const conversation = conversationById.get(chat.id)
    if (!conversation) return
    const stopping = isConversationRunning(conversation) ? '正在运行的 Agent 会被停止。' : ''
    const message = conversation.taskId
      ? `删除任务「${conversation.title}」？任务记录会一并删除，现有 worktree 会保留。${stopping}`
      : `删除聊天「${conversation.title}」？聊天记录和项目记录会一并删除。${stopping}`
    if (!window.confirm(message)) return

    const index = coreConversations.findIndex((each) => each.id === chat.id)
    try {
      await deleteConversation(chat.id)
      if (coreActiveId !== chat.id) return
      // Keep the user near where the deleted one was; with none left the draft is the only place.
      const remaining = useCore.getState().conversations
      const next = remaining[index < 0 ? 0 : Math.min(index, remaining.length - 1)] ?? remaining[0]
      if (next) {
        openChat(next.id)
        await selectCore(next.id)
      } else {
        openDraft()
      }
    } catch (error) {
      notify(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const needle = query.trim().toLowerCase()
  const hitById = new Map(hits.map((hit) => [hit.conversationId, hit.snippet]))
  const shown = source
    .map((project) => ({
      ...project,
      chats: needle
        ? project.chats.filter(
            (chat) =>
              chat.title.toLowerCase().includes(needle) ||
              project.name.toLowerCase().includes(needle) ||
              hitById.has(chat.id)
          )
        : project.chats
    }))
    .filter((project) => !needle || project.chats.length > 0)

  return (
    <aside className="sidebar" aria-label="项目与聊天">
      <div className="side-brand">
        <div className="mark" title="Assay">
          <Icon name="layout" size={14} />
        </div>
        <span className="brand-name">Assay</span>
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
              onClick={() => void addProject()}
              disabled={picking}
            >
              <Icon name="plus" size={13} />
            </button>
          </div>
        </div>

        {shown.map((project) => (
          <section key={project.id} className="project">
            <div className="project-row">
              <span className="p-color" style={{ background: project.color }} aria-hidden="true" />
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
                onClick={() => {
                  setDraftProject(project.id)
                  openDraft()
                }}
              >
                <Icon name="plus" size={12} />
              </button>
            </div>
            <div className="chat-list">
              {project.chats.map((chat) => (
                <div key={chat.id} className="chat-row">
                  <button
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
                      {hitById.get(chat.id) ? <span className="chat-snippet">{hitById.get(chat.id)}</span> : null}
                    </span>
                  </button>
                  {real ? (
                    <div className="chat-menu-wrap" data-chat-menu>
                      <button
                        type="button"
                        className="chat-more"
                        title="聊天操作"
                        aria-label={`聊天操作：${chat.title}`}
                        aria-haspopup="menu"
                        aria-expanded={menuId === chat.id}
                        onClick={() => setMenuId(menuId === chat.id ? null : chat.id)}
                      >
                        <Icon name="dots" size={14} />
                      </button>
                      {menuId === chat.id ? (
                        <div className="chat-menu" role="menu">
                          <button type="button" role="menuitem" onClick={() => void renameChat(chat)}>
                            重命名
                          </button>
                          <button type="button" role="menuitem" className="danger" onClick={() => void removeChat(chat)}>
                            删除
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        ))}
        {real && shown.length === 0 ? (
          <div className="side-empty">还没有项目。点 + 添加文件夹。</div>
        ) : null}
      </div>

      <div className="side-foot">
        <button
          type="button"
          className="icon-btn tiny side-settings"
          title="设置"
          aria-label="设置"
          onClick={() => window.dispatchEvent(new Event('assay:open-settings'))}
        >
          <Icon name="gear" size={14} />
        </button>
        <span className={`state-dot ${coreStatus === 'connected' ? 'ok' : ''}`} aria-hidden="true" />
        {coreStatus === 'connected' ? `已连接 core · ${coreConversations.length} 个聊天` : '示例数据 · 未连接 core'}
      </div>
    </aside>
  )
}
