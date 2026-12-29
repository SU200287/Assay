import { useEffect, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ChatImage, ChatItem, TaskCheck } from '@antumi/protocol'
import { useShell } from '../app/store'
import { useCore } from '../core/core'
import { openBrowserTab } from '../dock/browser-focus'
import { AttachmentImage } from '../ui/AttachmentImage'
import { Icon } from '../ui/Icon'
import {
  checkStatusLabel,
  durationLabel,
  turnDurationLabel,
  turnUsageLabel,
  type TurnFileChange
} from './turn-delivery'
import { changedFileAbsolutePath, openChangedFile } from './changed-file-open'
import { CHANGE_LABEL, CHANGE_LETTER } from './change-kind'
import './conversation-changes.css'

// Agent 偶尔仍上报 Windows 反斜杠路径；两种分隔符都要拆，否则整条路径会被当成文件名。
function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

// 与 Orca 的行式展示一致：文件名在前，相对目录靠右让出空间，行数始终完整可见。
function parent(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 1 ? parts.slice(0, -1).join('/') + '/' : ''
}

// 扩展名只从文件名取；没有扩展名时显示 FILE，避免把目录里的点误当成后缀。
function fileType(path: string): string {
  const name = basename(path)
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : 'FILE'
}

function isAbsolutePath(path: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\|[\\/])/.test(path)
}

function parentDirectory(path: string): string | null {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index > 0 ? path.slice(0, index) : null
}

// 右键菜单所需的目标文件与是否可打开；坐标是视口坐标，菜单挂到 body 避免被卡片 overflow 裁剪。
type ChangeContextMenu = {
  x: number
  y: number
  file: TurnFileChange
  openable: boolean
  workspace: string
}

// 每一轮的文件、浏览器证据和检查结果各自挂在该轮末尾（同 Orca 的 turn diff rollup）。
// 工作区的整体改动属于 Git 页，这里保持“这一轮交付了什么”的视角，不重复右栏。
export function ConversationChanges({
  turn,
  files,
  evidence,
  projectPath,
  latest = true
}: {
  turn: Extract<ChatItem, { kind: 'turn' }>
  files: readonly TurnFileChange[]
  evidence: readonly ChatImage[]
  projectPath: string
  /** 任务检查是任务当前的全局结果，只挂在最新一轮，避免历史回合重复显示。 */
  latest?: boolean
}) {
  const rpc = useCore((state) => state.rpc)
  const taskId = useCore((state) => {
    const conversation = state.conversations.find((each) => each.id === state.activeId)
    return conversation?.taskId ?? null
  })
  // 任务会话的 diff 必须按任务仓库读取；任务列表还没到时先留空，不能退回 worktree 路径。
  const task = useCore((state) => {
    const conversation = state.conversations.find((each) => each.id === state.activeId)
    return conversation?.taskId ? (state.tasks.find((each) => each.id === conversation.taskId) ?? null) : null
  })
  // 检查结果连同任务 id 一起保存，切换会话时不会把上一个任务的检查短暂显示出来。
  const [checkState, setCheckState] = useState<{ taskId: string; checks: TaskCheck[] } | null>(null)
  // 文件多时先给一眼能看完的几行，需要时再展开全部；收起后仍保留总数和 +/−。
  const [filesExpanded, setFilesExpanded] = useState(false)
  const [contextMenu, setContextMenu] = useState<ChangeContextMenu | null>(null)
  const notify = useShell((state) => state.notify)

  // 菜单打开期间监听 Esc、点击外部与滚动，任一发生即关闭，行为与右栏文件树菜单一致。
  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 捕获阶段先吃掉 Esc：只关菜单，不要同时触发聊天停止。
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    const onPointer = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.conversation-change-menu')) return
      close()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('scroll', close, true)
    }
  }, [contextMenu])

  // 任务检查由右栏触发，聊天里不会多出消息；回合结束、工具新增或切换会话时重新读取。
  useEffect(() => {
    if (!rpc || !taskId || !latest) {
      setCheckState(null)
      return
    }
    let cancelled = false
    void rpc
      .call('tasks.checks', { id: taskId })
      .then((next) => {
        if (!cancelled) setCheckState({ taskId, checks: next })
      })
      .catch(() => {
        if (!cancelled) setCheckState(null)
      })
    return () => {
      cancelled = true
    }
  }, [rpc, taskId, latest, turn.id, turn.state, files.length, evidence.length])

  // 这一回合既没改文件也没有浏览器证据时，整张卡片不出现。
  if (!files.length && !evidence.length) return null

  const latestCheck =
    latest && checkState && checkState.taskId === taskId ? (checkState.checks[0] ?? null) : null
  const additions = files.reduce((total, file) => total + file.additions, 0)
  const deletions = files.reduce((total, file) => total + file.deletions, 0)
  const shownFiles = filesExpanded ? files : files.slice(0, 5)
  const shownEvidence = evidence.slice(0, 3)
  const turnMeta = [turnDurationLabel(turn), turnUsageLabel(turn)]
    .filter((part): part is string => part !== null)
    .join(' · ')

  // 只打开已经匹配到仓库的文件；任务仓库还没读到时宁可不打开，也不把 worktree 当仓库传给 core。
  const openDiffFile = (file: { path: string; project: string | null }) => {
    if (!file.project) return
    window.dispatchEvent(
      new CustomEvent('assay:open-diff', { detail: { project: file.project, file: file.path } })
    )
  }

  const firstOpenable = files.find((file) => file.project) ?? null
  const openDiff = () => {
    if (firstOpenable) openDiffFile(firstOpenable)
  }

  const openGit = () => {
    window.dispatchEvent(new CustomEvent('assay:open-dock', { detail: { tab: 'git' } }))
  }

  const openCheck = () => {
    window.dispatchEvent(new CustomEvent('assay:open-delivery', { detail: { view: 'check' } }))
  }

  const openBrowser = () => {
    openBrowserTab()
  }

  // 右键菜单贴着指针显示，但不要跑出窗口右边或下边。
  const openFileMenu = (x: number, y: number, file: TurnFileChange, openable: boolean, workspace: string) => {
    setContextMenu({
      x: Math.max(8, Math.min(x, window.innerWidth - 210)),
      y: Math.max(8, Math.min(y, window.innerHeight - 260)),
      file,
      openable,
      workspace
    })
  }

  // 键盘 ContextMenu 键或 Shift+F10 在文件行下方打开同一菜单。
  const onRowKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    file: TurnFileChange,
    openable: boolean,
    workspace: string
  ) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    const box = event.currentTarget.getBoundingClientRect()
    openFileMenu(box.left + 12, box.bottom, file, openable, workspace)
  }

  const copyPath = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify('路径已复制')
    } catch {
      notify('复制路径失败')
    }
  }

  // 桌面能力可能不存在（如浏览器预览）；失败时给出原因而不是静默吞掉。
  const desktopAction = async (action: (() => Promise<unknown>) | undefined, label: string) => {
    if (!action) {
      notify(`${label}在当前环境不可用`)
      return
    }
    try {
      await action()
    } catch (error) {
      notify(`${label}失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <>
      <section className="conversation-changes" aria-label="本轮交付">
        <div className="conversation-changes-head">
          <span className="conversation-changes-title">本轮交付</span>
          {files.length ? (
            <span>{files.length} 个已更改的文件</span>
          ) : (
            <span>{evidence.length} 张浏览器截图</span>
          )}
          {additions > 0 ? <span className="add">+{additions}</span> : null}
          {deletions > 0 ? <span className="del">−{deletions}</span> : null}
          {turnMeta ? <span className="conversation-changes-turn mono">{turnMeta}</span> : null}
        </div>
        {files.length ? (
          <div className="conversation-changes-list">
            {shownFiles.map((file) => {
              // 相对路径按文件所属仓库的实际 worktree/检出根解析，多仓库任务才不会落到主 worktree。
              const workspace = file.root ?? projectPath
              // 删掉的文件没有当前内容可打开；相对路径在缺少工作区根时也无法定位。
              const openable =
                file.change !== 'delete' && changedFileAbsolutePath(file.path, workspace) !== null
              return (
                <button
                  type="button"
                  className="conversation-change-row"
                  data-change={file.change}
                  key={file.path}
                  title={
                    openable
                      ? `${file.path}（打开文件） · ${CHANGE_LABEL[file.change]}`
                      : file.change === 'delete'
                        ? `${file.path}（本轮已删除） · ${CHANGE_LABEL[file.change]}`
                        : `${file.path}（无法定位工作区） · ${CHANGE_LABEL[file.change]}`
                  }
                  aria-disabled={!openable}
                  onClick={() => {
                    if (openable) openChangedFile(file.path, workspace)
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    openFileMenu(event.clientX, event.clientY, file, openable, workspace)
                  }}
                  onKeyDown={(event) => onRowKeyDown(event, file, openable, workspace)}
                >
                  <Icon name="file" size={11} />
                  <span
                    className="conversation-change-kind"
                    title={CHANGE_LABEL[file.change]}
                    aria-label={CHANGE_LABEL[file.change]}
                  >
                    {CHANGE_LETTER[file.change]}
                  </span>
                  <span className="conversation-change-name">{basename(file.displayPath)}</span>
                  <span className="conversation-change-path">{parent(file.displayPath)}</span>
                  <span className="conversation-change-meta mono">
                    {file.additions > 0 ? <span className="add">+{file.additions}</span> : null}
                    {file.deletions > 0 ? <span className="del">−{file.deletions}</span> : null}
                    <span className="conversation-change-type">· {fileType(file.displayPath)}</span>
                  </span>
                </button>
              )
            })}
  
          </div>
        ) : null}
        {files.length > 5 ? (
          <button
            type="button"
            className="conversation-changes-more"
            onClick={() => setFilesExpanded((current) => !current)}
          >
            {filesExpanded ? '收起' : `展开全部 ${files.length} 个文件`}
          </button>
        ) : null}
        {evidence.length ? (
          <div className="conversation-evidence">
            <div className="conversation-evidence-head">
              <Icon name="globe" size={11} />
              <span>浏览器证据</span>
              <span className="conversation-evidence-count">{evidence.length}</span>
            </div>
            <div className="conversation-evidence-shots">
              {shownEvidence.map((image) => (
                <AttachmentImage
                  key={image.id}
                  id={image.id}
                  alt="本轮浏览器截图"
                  className="conversation-evidence-shot"
                />
              ))}
              {evidence.length > shownEvidence.length ? (
                <span className="conversation-evidence-more">+{evidence.length - shownEvidence.length}</span>
              ) : null}
            </div>
          </div>
        ) : null}
        {latestCheck ? (
          <div className="conversation-check" data-status={latestCheck.status}>
            <span className="conversation-check-status">{checkStatusLabel(latestCheck.status)}</span>
            <span className="conversation-check-command mono" title={latestCheck.command}>
              {latestCheck.command}
            </span>
            <span className="conversation-check-duration mono">{durationLabel(latestCheck.durationMs)}</span>
          </div>
        ) : null}
        <div className="conversation-changes-actions">
          {files.length ? (
            <button
              type="button"
              className="conversation-changes-action is-primary"
              onClick={openDiff}
              disabled={!firstOpenable}
              title={firstOpenable ? '在 Git 中查看本轮第一个文件' : '任务仓库未就绪，暂时无法打开 diff'}
            >
              查看 Diff
            </button>
          ) : null}
          <button type="button" className="conversation-changes-action" onClick={openGit}>
            Git
          </button>
          {latest && (latestCheck || taskId) ? (
            <button type="button" className="conversation-changes-action" onClick={openCheck}>
              检查
            </button>
          ) : null}
          {evidence.length ? (
            <button type="button" className="conversation-changes-action" onClick={openBrowser}>
              浏览器
            </button>
          ) : null}
        </div>
      </section>
      {contextMenu
        ? (() => {
            const menu = contextMenu
            const absolute = changedFileAbsolutePath(menu.file.path, menu.workspace)
            // 已删除文件无法定位文件本身，显示它所在的文件夹；连文件夹也定位不到时不给入口。
            const revealTarget = menu.openable ? absolute : absolute ? parentDirectory(absolute) : null
            const relative =
              menu.file.displayPath && !isAbsolutePath(menu.file.displayPath) ? menu.file.displayPath : null
            const reveal = window.antumi?.revealFile
            const open = window.antumi?.openFile
            // 卡片自身 overflow: hidden，菜单挂到 body 才能按视口坐标完整显示。
            return createPortal(
              <div
                className="conversation-change-menu"
                role="menu"
                aria-label={basename(menu.file.displayPath)}
                style={{ left: menu.x, top: menu.y }}
              >
                {menu.openable ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      openChangedFile(menu.file.path, menu.workspace)
                    }}
                  >
                    打开文件
                  </button>
                ) : null}
                {menu.file.project ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      openDiffFile(menu.file)
                    }}
                  >
                    查看 Diff
                  </button>
                ) : null}
                {menu.openable || menu.file.project ? (
                  <span className="conversation-change-menu-separator" role="separator" />
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  autoFocus
                  onClick={() => {
                    setContextMenu(null)
                    void copyPath(absolute ?? menu.file.path)
                  }}
                >
                  复制绝对路径
                </button>
                {relative ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      void copyPath(relative)
                    }}
                  >
                    复制相对路径
                  </button>
                ) : null}
                {reveal && revealTarget ? (
                  <>
                    <span className="conversation-change-menu-separator" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextMenu(null)
                        void desktopAction(() => reveal([revealTarget]), '在文件管理器中显示')
                      }}
                    >
                      在文件管理器中显示
                    </button>
                  </>
                ) : null}
                {menu.openable && absolute && open ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      void desktopAction(() => open(absolute), '用系统默认应用打开')
                    }}
                  >
                    用系统默认应用打开
                  </button>
                ) : null}
              </div>,
              document.body
            )
          })()
        : null}
    </>
  )
}
