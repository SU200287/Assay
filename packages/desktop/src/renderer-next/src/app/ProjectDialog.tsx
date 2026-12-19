import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectBranches, ProjectChoice, ProjectGroupInfo, ProjectGroupRepo, RpcConnection } from '@antumi/protocol'
import { pickProjectFolder, useCore } from '../core/core'
import {
  MAX_PROJECT_NAME,
  projectDisplayKey,
  projectFolderName,
  randomProjectColor,
  useProjectDisplay
} from '../core/project-display'
import { withinTimeLimit } from '../core/timeout'
import { Icon } from '../ui/Icon'
import {
  getProjectDialogs,
  isKnownProjectPath,
  settleProjectDialog,
  subscribeProjectDialogs,
  type ProjectDialogResult,
  type QueuedProjectDialog
} from './project-dialog'
import './project-dialog.css'

// 检测项目类型和仓库成员都需要读盘；慢盘或半开连接不能把弹窗按钮永远锁住。
const INSPECT_BUDGET_MS = 4_000
// 大仓库的分支读取要跑 git status 和分支枚举，比目录探测慢得多。
const BRANCH_BUDGET_MS = 10_000

async function describeFolder(rpc: RpcConnection, path: string): Promise<ProjectChoice | null> {
  try {
    const work = (async () => {
      const cached = rpc.features.includes('project-suggestions')
        ? (await rpc.call('projects.suggestions', {})).choices.find(
            (choice) => projectDisplayKey(choice.path) === projectDisplayKey(path)
          )
        : undefined
      if (cached) return cached
      const described = await rpc.call('projects.describe', { paths: [path] })
      return described[0] ?? null
    })()
    return await withinTimeLimit(work, INSPECT_BUDGET_MS, '项目信息读取超时')
  } catch {
    return null
  }
}

function storedName(path: string): string {
  return useProjectDisplay.getState().names[projectDisplayKey(path)] ?? projectFolderName(path)
}

// 分支下拉框展示短分支名，完整 ref 留给 core 和会话创建使用。
function shortRef(ref: string): string {
  return ref.replace(/^refs\/(?:heads|remotes)\//, '')
}

function singleRepoText(repo: ProjectGroupRepo | undefined): string {
  const parts = ['包含 1 个 Git 仓库']
  if (repo?.branch) parts.push(repo.branch)
  if (repo && repo.changes > 0) parts.push(`${repo.changes} 处未提交改动`)
  return parts.join(' · ')
}

function ProjectDialog({
  request,
  onSettled
}: {
  request: QueuedProjectDialog
  onSettled: (result: ProjectDialogResult | null) => void
}) {
  const baseId = useId()
  const titleId = `${baseId}-title`
  const [folder, setFolder] = useState(request.path)
  const [name, setName] = useState(() => storedName(request.path))
  const [choice, setChoice] = useState<ProjectChoice | null>(null)
  const [pickedBranch, setPickedBranch] = useState<string | null>(null)
  const [branches, setBranches] = useState<ProjectBranches | null>(null)
  const [branchState, setBranchState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [group, setGroup] = useState<ProjectGroupInfo | null>(null)
  const [groupState, setGroupState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [groupExpanded, setGroupExpanded] = useState(false)
  const [resolving, setResolving] = useState(true)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [worktreeFrom, setWorktreeFrom] = useState<string | null>(null)
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle')
  const [error, setError] = useState<string | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  // 用户手动改过名称后，换文件夹时保留手填值；否则跟随新文件夹的已有别名。
  const nameEdited = useRef(false)
  const inspectToken = useRef(0)

  const recentProjects = useCore((state) => state.recentProjects)
  const conversations = useCore((state) => state.conversations)
  const tasks = useCore((state) => state.tasks)
  const branchSupported = useCore((state) => state.rpc?.features.includes('conversation-start-branch') ?? false)
  const existing = useMemo(
    () => isKnownProjectPath(folder, recentProjects, conversations, tasks),
    [folder, recentProjects, conversations, tasks]
  )

  // 读取文件夹类型并解析工作树；同一轮只认最后一次选择，用户连续更换目录时丢弃旧结果。
  const applyPickedPath = useCallback(async (pickedPath: string) => {
    const token = ++inspectToken.current
    setFolder(pickedPath)
    setWorktreeFrom(null)
    setChoice(null)
    setPickedBranch(null)
    setBranches(null)
    setBranchState('idle')
    setGroup(null)
    setGroupState('idle')
    setGroupExpanded(false)
    setError(null)
    setResolving(true)
    const fillName = (path: string) => {
      if (!nameEdited.current) setName(storedName(path))
    }
    fillName(pickedPath)

    const rpc = useCore.getState().rpc
    // 分支读取和文件夹探测并行：根目录仓库的分支不需要等项目类型识别完才开始问 core。
    const loadBranches = (path: string) => {
      if (!rpc) return
      setBranchState('loading')
      void withinTimeLimit(rpc.call('projects.branches', { path }), BRANCH_BUDGET_MS, 'Git 信息读取超时')
        .then((info) => {
          if (token !== inspectToken.current) return
          setBranches(info)
          setBranchState('ready')
        })
        .catch(() => {
          if (token === inspectToken.current) setBranchState('error')
        })
    }
    loadBranches(pickedPath)
    let effective = pickedPath
    let described: ProjectChoice | null = null
    if (rpc?.features.includes('project-choices')) {
      described = await describeFolder(rpc, pickedPath)
      if (token !== inspectToken.current) return
      // 工作树属于源仓库：添加到项目列表和后续新建会话都应落在源项目上。
      if (
        described?.worktree &&
        described.source &&
        projectDisplayKey(described.source) !== projectDisplayKey(pickedPath)
      ) {
        effective = described.source
        setWorktreeFrom(pickedPath)
        setFolder(effective)
        described = null
        fillName(effective)
        // 分支要问源仓库，而不是刚选的工作树目录。
        setBranches(null)
        loadBranches(effective)
      }
    }
    if (token !== inspectToken.current) return
    setChoice(described)
    setResolving(false)

    if (!rpc?.features.includes('project-groups')) return
    setGroupState('loading')
    try {
      const info = await withinTimeLimit(
        rpc.call('projectGroups.describe', { path: effective }),
        INSPECT_BUDGET_MS,
        '仓库扫描超时'
      )
      if (token !== inspectToken.current) return
      setGroup(info)
      setGroupState('done')
    } catch {
      if (token !== inspectToken.current) return
      setGroupState('error')
    }
  }, [])

  useEffect(() => {
    void applyPickedPath(request.path)
    const input = nameInput.current
    if (input) {
      input.focus()
      input.select()
    }
    return () => {
      // 卸载后迟到的项目检测结果直接丢弃。
      inspectToken.current += 1
    }
  }, [applyPickedPath, request.path])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (pickingFolder) return
      event.preventDefault()
      event.stopPropagation()
      onSettled(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onSettled, pickingFolder])

  useEffect(() => {
    if (copied === 'idle') return
    const timer = window.setTimeout(() => setCopied('idle'), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  const changeFolder = async () => {
    if (pickingFolder) return
    setPickingFolder(true)
    setError(null)
    try {
      const picked = await pickProjectFolder(folder)
      if (picked) await applyPickedPath(picked)
    } catch (reason) {
      setError(`选择文件夹失败：${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setPickingFolder(false)
    }
  }

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(folder)
      setCopied('ok')
    } catch {
      setCopied('fail')
    }
  }

  const trimmedName = name.trim()
  const folderName = projectFolderName(folder)
  const alias = trimmedName && trimmedName !== folderName ? trimmedName.slice(0, MAX_PROJECT_NAME) : null
  const canSubmit = Boolean(trimmedName) && !resolving && !pickingFolder
  const primaryLabel = existing
    ? request.allowStartChat
      ? '保存并新建聊天'
      : '保存修改'
    : request.allowStartChat
      ? '添加并新建聊天'
      : '添加项目'

  const currentBranch = branches?.git ? branches.branch : null
  const currentRef = currentBranch ? `refs/heads/${currentBranch}` : null
  const localRefs = branches?.git ? branches.refs.filter((ref) => ref.startsWith('refs/heads/')) : []
  const branchBlocked = (branches?.git ? branches.changes : 0) > 0
  const branchSelectable = Boolean(request.allowBranchSelection) && branchSupported && Boolean(branches?.git)
  const selectedRef = pickedBranch ?? currentRef ?? ''
  const chosenBranch =
    branchSelectable && selectedRef && selectedRef !== currentRef && !branchBlocked ? selectedRef : null

  const submit = () => {
    if (!canSubmit) return
    const display = useProjectDisplay.getState()
    // 颜色不再让用户选：沿用已有颜色，没有就随机分配一个，并尽量避开其他项目用过的颜色。
    const color = display.colors[projectDisplayKey(folder)] ?? randomProjectColor(recentProjects, display.colors)
    // 固定状态不在弹窗里改，保留侧栏菜单里原来的设置。
    const persisted = display.update(folder, { name: alias, color })
    onSettled({
      path: folder,
      name: alias,
      color,
      branch: chosenBranch,
      startChat: Boolean(request.allowStartChat),
      existing,
      persisted
    })
  }

  const renderGitLine = () => {
    if (!branches?.git) {
      return (
        <div className="project-dialog-git">
          <Icon name="branch" size={15} />
          <span>{choice?.branch ? `Git 工作树 · ${choice.branch}` : 'Git 仓库'}</span>
          {branchState === 'loading' ? (
            <span className="project-dialog-git-meta">正在读取分支…</span>
          ) : branchState === 'error' ? (
            <span className="project-dialog-git-meta">无法读取分支</span>
          ) : null}
        </div>
      )
    }
    // 分离 HEAD 或远端分支未出现在本地引用里时，把当前引用补进选项，避免下拉框显示空白。
    const branchRefs = currentRef && !localRefs.includes(currentRef) ? [currentRef, ...localRefs] : localRefs
    return (
      <div className="project-dialog-git">
        <Icon name="branch" size={15} />
        <span>Git 仓库</span>
        {branchSelectable ? (
          <select
            className="project-dialog-branch"
            value={selectedRef}
            disabled={branchBlocked}
            aria-label="选择分支"
            title={branchBlocked ? '当前有未提交改动，提交或暂存后才能切换分支' : '选择新会话使用的分支'}
            onChange={(event) => {
              const next = event.target.value
              setPickedBranch(next && next !== currentRef ? next : null)
            }}
          >
            {currentRef ? null : (
              <option value="" disabled>
                分离 HEAD
              </option>
            )}
            {branchRefs.map((ref) => {
              const holder = branches.elsewhere[ref]
              const heldByOther = Boolean(holder) && ref !== currentRef
              return (
                <option key={ref} value={ref} disabled={heldByOther || (branchBlocked && ref !== currentRef)}>
                  {shortRef(ref)}
                  {ref === currentRef ? '（当前）' : heldByOther ? ' · 已在其他工作树检出' : ''}
                </option>
              )
            })}
          </select>
        ) : currentBranch ? (
          <span className="project-dialog-git-branch mono">{currentBranch}</span>
        ) : null}
        {branches.changes > 0 ? (
          <span className="project-dialog-git-meta">
            {branches.changes} 处未提交改动{branchBlocked && branchSelectable ? '，暂不能切换分支' : ''}
          </span>
        ) : null}
      </div>
    )
  }

  return createPortal(
    <div
      className="project-dialog-backdrop popup-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pickingFolder) onSettled(null)
      }}
    >
      <div
        className="project-dialog popup-surface"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <form
          className="project-dialog-form"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <header className="project-dialog-head">
            <div>
              <span className="section-label">{existing ? '已在项目中' : '新项目'}</span>
              <h2 id={titleId}>{existing ? '项目设置' : '添加项目'}</h2>
            </div>
            <button
              type="button"
              className="icon-btn tiny"
              aria-label="关闭"
              disabled={pickingFolder}
              onClick={() => onSettled(null)}
            >
              ×
            </button>
          </header>

          <div className="project-dialog-body">
            <label className="project-dialog-field">
              <span className="project-dialog-label">项目名称</span>
              <input
                ref={nameInput}
                className="project-dialog-name"
                value={name}
                maxLength={MAX_PROJECT_NAME}
                placeholder="项目名称"
                aria-invalid={!trimmedName || undefined}
                onChange={(event) => {
                  nameEdited.current = true
                  setName(event.target.value)
                }}
                onKeyDown={(event) => {
                  // 中文输入法选词时的回车不提交表单。
                  if (event.nativeEvent.isComposing && event.key === 'Enter') event.preventDefault()
                }}
              />
              {trimmedName ? (
                <span className="project-dialog-hint">只改界面显示的名称，不改磁盘文件夹，也不影响 Git。</span>
              ) : (
                <span className="project-dialog-error" role="alert">
                  名称不能为空
                </span>
              )}
            </label>

            <div className="project-dialog-field">
              <span className="project-dialog-label">文件夹</span>
              <div className="project-dialog-folder">
                <Icon name="folder" size={13} className="project-dialog-folder-icon" />
                <span className="project-dialog-path mono" title={folder}>
                  {folder}
                </span>
                <button type="button" className="btn ghost small" onClick={() => void copyPath()}>
                  {copied === 'ok' ? '已复制' : copied === 'fail' ? '复制失败' : '复制'}
                </button>
                <button
                  type="button"
                  className="btn ghost small"
                  disabled={pickingFolder}
                  onClick={() => void changeFolder()}
                >
                  {pickingFolder ? '选择中…' : '更换…'}
                </button>
              </div>
              {worktreeFrom ? (
                <p className="project-dialog-note">
                  所选文件夹是工作树，已切换为源项目：<span className="mono">{folder}</span>
                </p>
              ) : null}
              {existing ? (
                <p className="project-dialog-note">该项目已在列表中，保存会更新名称、颜色和固定状态。</p>
              ) : null}
              {resolving ? <div className="project-dialog-meta">正在检测 Git 信息…</div> : null}
              {groupState === 'loading' ? <div className="project-dialog-meta">正在检测仓库…</div> : null}
              {groupState === 'done' && group ? (
                group.group ? (
                  <div className="project-dialog-group">
                    <button
                      type="button"
                      className="project-dialog-group-toggle"
                      aria-expanded={groupExpanded}
                      onClick={() => setGroupExpanded((open) => !open)}
                    >
                      <Icon name="branch" size={14} />
                      <span>
                        项目组 · 检测到 {group.repos.length}
                        {group.truncated ? '+' : ''} 个仓库
                      </span>
                      <Icon name="chevron" size={11} className={groupExpanded ? 'open' : ''} />
                    </button>
                    {groupExpanded ? (
                      <ul className="project-dialog-repos">
                        {group.repos.map((repo) => (
                          <li key={repo.path}>
                            <span className="mono" title={repo.path}>
                              {repo.relative || repo.name}
                            </span>
                            <span className="project-dialog-repo-meta">
                              {[
                                repo.branch ?? (repo.detached ? 'detached' : ''),
                                repo.changes ? `${repo.changes} 处改动` : ''
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {group.truncated || group.timedOut ? (
                      <span className="project-dialog-hint">仅显示扫描到的部分仓库。</span>
                    ) : null}
                  </div>
                ) : group.rootIsRepo || (branches?.git && group.repos.length === 0) ? (
                  renderGitLine()
                ) : group.repos.length === 1 ? (
                  <div className="project-dialog-git">
                    <Icon name="branch" size={15} />
                    <span>{singleRepoText(group.repos[0])}</span>
                  </div>
                ) : (
                  <div className="project-dialog-meta">普通文件夹</div>
                )
              ) : null}
              {!resolving && groupState !== 'done' && (branches?.git || choice?.branch) ? renderGitLine() : null}
            </div>

            {error ? (
              <p className="project-dialog-error" role="alert">
                {error}
              </p>
            ) : null}
          </div>

          <footer className="project-dialog-foot">
            <button type="button" className="btn ghost" disabled={pickingFolder} onClick={() => onSettled(null)}>
              取消
            </button>
            <button type="submit" className="btn primary" disabled={!canSubmit}>
              {resolving ? '正在读取项目…' : primaryLabel}
            </button>
          </footer>
        </form>
      </div>
    </div>,
    document.body
  )
}

/** 主入口挂载一次；只显示队列中的第一个弹窗，关闭后自动接上下一个。 */
export function ProjectDialogHost() {
  const queue = useSyncExternalStore(subscribeProjectDialogs, getProjectDialogs)
  const request = queue[0]
  if (!request) return null

  const settle = (result: ProjectDialogResult | null) => {
    const last = getProjectDialogs().length <= 1
    settleProjectDialog(request.id, result)
    if (!last) return
    const trigger = request.trigger
    window.requestAnimationFrame(() => {
      if (getProjectDialogs().length > 0) return
      if (trigger && trigger.isConnected && trigger !== document.body) trigger.focus()
    })
  }

  return <ProjectDialog key={request.id} request={request} onSettled={settle} />
}
