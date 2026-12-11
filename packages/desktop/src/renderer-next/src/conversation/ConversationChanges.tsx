import { useEffect, useMemo, useState } from 'react'
import type { ChatItem, TaskCheck } from '@antumi/protocol'
import { useCore } from '../core/core'
import { AttachmentImage } from '../ui/AttachmentImage'
import { Icon } from '../ui/Icon'
import {
  checkStatusLabel,
  durationLabel,
  latestTurn,
  turnBrowserEvidence,
  turnDurationLabel,
  turnFileChanges,
  turnUsageLabel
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

// 只汇总最新一回合的文件、浏览器证据和检查结果。工作区的整体改动属于 Git 页，
// 这里保持“这一轮交付了什么”的视角，不重复右栏。
export function ConversationChanges({
  items,
  projectPath
}: {
  items: readonly ChatItem[]
  projectPath: string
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

  const turn = useMemo(() => latestTurn(items), [items])
  // 用户已经发出下一条消息时，上一轮的交付已经是历史，不能继续挂在最新消息下面。
  // 等新回合结束，latestTurn 换成它自己的文件清单。
  const superseded = useMemo(() => {
    if (!turn) return false
    let reached = false
    for (const item of items) {
      if (item === turn) reached = true
      else if (reached && item.kind === 'user') return true
    }
    return false
  }, [items, turn])
  const taskRepos = useMemo(() => (taskId ? (task?.repos ?? []) : null), [taskId, task?.repos])
  const files = useMemo(
    () => (turn ? turnFileChanges(items, turn, projectPath, taskRepos) : []),
    [items, turn, projectPath, taskRepos]
  )
  const evidence = useMemo(() => (turn ? turnBrowserEvidence(items, turn) : []), [items, turn])

  // 任务检查由右栏触发，聊天里不会多出消息；回合结束、工具新增或切换会话时重新读取。
  useEffect(() => {
    if (!rpc || !taskId) {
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
  }, [rpc, taskId, items.length, turn?.id, turn?.state])

  // 没有回合，或这一回合既没改文件也没有浏览器证据时，整张卡片不出现。
  if (!turn || superseded || (!files.length && !evidence.length)) return null

  const latestCheck = checkState && checkState.taskId === taskId ? (checkState.checks[0] ?? null) : null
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
    window.dispatchEvent(new CustomEvent('assay:open-dock', { detail: { tab: 'browser' } }))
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
            // 删掉的文件没有当前内容可打开；相对路径在缺少工作区根时也无法定位。
            const openable =
              file.change !== 'delete' && changedFileAbsolutePath(file.path, projectPath) !== null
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
                onClick={() => openChangedFile(file.path, projectPath)}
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
        {latestCheck || taskId ? (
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
