import { useEffect, useState } from 'react'
import type { ChatImage, ChatItem, TaskCheck } from '@antumi/protocol'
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

  return (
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
                key={file.path}
                title={
                  openable
                    ? `${file.path}（打开文件）`
                    : file.change === 'delete'
                      ? `${file.path}（本轮已删除）`
                      : `${file.path}（无法定位工作区）`
                }
                disabled={!openable}
                onClick={() => openChangedFile(file.path, workspace)}
              >
                <Icon name="file" size={11} />
                <span className="conversation-change-name">{basename(file.displayPath)}</span>
                <span className="conversation-change-path">{parent(file.displayPath)}</span>
                <span className="conversation-change-meta mono">
                  {file.additions > 0 ? <span className="add">+{file.additions}</span> : null}
                  {file.deletions > 0 ? <span className="del">−{file.deletions}</span> : null}
                  <span>· {fileType(file.displayPath)}</span>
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
  )
}
